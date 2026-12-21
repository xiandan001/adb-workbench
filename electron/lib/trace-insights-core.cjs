'use strict';

// Values interpolated here have already passed the strict package-name and rate checks.
function packageFilter(name,column='p.name') {
  return name?`(${column}='${name}' OR ${column} GLOB '${name}:*')`:'1';
}

function qualitySql({packageName}) {
  return `SELECT trace_start()/1e6 AS startMs,trace_end()/1e6 AS endMs,
    (SELECT count(*) FROM process WHERE pid>0) AS processes,
    (SELECT count(*) FROM process p WHERE pid>0 AND ${packageFilter(packageName)}) AS matches,
    (SELECT count(*) FROM sched) AS switches,
    (SELECT count(*) FROM thread_state WHERE waker_utid IS NOT NULL) AS wakeups,
    (SELECT count(*) FROM actual_frame_timeline_slice) AS frames,
    (SELECT count(*) FROM slice) AS slices,
    (SELECT count(*) FROM slice WHERE dur=-1) AS unclosed,
    (SELECT count(*) FROM counter) AS counters,
    (SELECT count(*) FROM perf_sample) AS perfSamples,
    (SELECT count(*) FROM heap_profile_allocation) AS allocations,
    (SELECT count(*) FROM cpu_counter_track WHERE name='cpufreq') AS frequencyTracks,
    (SELECT count(*) FROM stats WHERE severity='data_loss' AND value>0) AS lossCounters,
    (SELECT count(*) FROM stats WHERE severity='error' AND value>0) AS parseErrors,
    (SELECT coalesce(sum(value),0) FROM stats WHERE name IN ('ftrace_cpu_overrun_delta',
      'ftrace_cpu_dropped_events_delta','ftrace_cpu_commit_overrun_delta') AND value>0) AS lostEvents`;
}

const lossesSql=`SELECT name AS label,idx AS cpu,value,severity FROM stats
  WHERE severity IN ('data_loss','error') AND value>0
  ORDER BY severity,value DESC LIMIT 32`;

// Expected frame length is an app deadline, not a panel refresh rate. Use a
// measured refresh counter separately and never infer Hz from a slow frame.
function framesSql({packageName,refreshHz}) {
  return `WITH rates AS MATERIALIZED (
    SELECT c.ts,CASE WHEN lower(t.name) GLOB '*vsync*period*' THEN 1e9/c.value ELSE c.value END AS hz
    FROM counter c JOIN counter_track t ON t.id=c.track_id
    WHERE (lower(t.name) IN ('refresh rate','refresh_rate','refreshrate','display refresh rate',
      'vsync-period','vsync_period','vsync period') OR lower(t.name) GLOB 'vsyncperiod for primarydisplay*')
      AND c.value>0
  ), expected AS (
    SELECT upid,surface_frame_token,CASE WHEN surface_frame_token IS NULL THEN display_frame_token END AS display,
      min(ts+dur) AS deadline,min(dur) AS budget
    FROM expected_frame_timeline_slice WHERE dur>0 GROUP BY upid,surface_frame_token,display
  ), actual AS (
    SELECT a.id,a.ts,a.dur,a.upid,p.pid,p.name AS process,a.layer_name AS layer,
      a.surface_frame_token AS frameId,a.display_frame_token AS displayId,a.present_type AS presentType,
      a.jank_type AS jankType,a.on_time_finish AS onTime,a.gpu_composition AS gpuComposition,
      e.deadline,e.budget,(SELECT hz FROM rates r WHERE r.ts<=a.ts AND hz BETWEEN 1 AND 1000
        ORDER BY r.ts DESC LIMIT 1) AS measured
    FROM actual_frame_timeline_slice a JOIN process p ON a.upid=p.upid
    LEFT JOIN expected e ON e.upid=a.upid AND e.surface_frame_token IS a.surface_frame_token
      AND (a.surface_frame_token IS NOT NULL OR e.display IS a.display_frame_token)
    WHERE a.dur>=0 AND ${packageFilter(packageName)}
  ), calculated AS (
    SELECT *,coalesce(measured,${refreshHz||'NULL'}) AS refreshHz,
      coalesce(budget/1e6,1000.0/coalesce(measured,${refreshHz||'NULL'})) AS budgetMs,
      CASE WHEN deadline IS NOT NULL THEN 'expected' WHEN measured IS NOT NULL THEN 'counter'
        WHEN ${refreshHz||0}>0 THEN 'device' ELSE 'unknown' END AS budgetSource
    FROM actual
  ), classified AS (
    SELECT *,CASE WHEN presentType GLOB '*Dropped*' OR jankType GLOB '*Dropped*' THEN 'drop'
      WHEN jankType NOT IN ('None','Unknown','Unspecified','') THEN 'jank'
      WHEN presentType GLOB '*Late*' THEN 'late'
      WHEN presentType IN ('On-time Present','Early Present') THEN NULL
      WHEN (deadline IS NOT NULL AND ts+dur>deadline)
        OR (deadline IS NULL AND dur/1e6>budgetMs) THEN 'overBudget' ELSE NULL END AS problem
    FROM calculated
  )
  SELECT id,upid,pid,process,frameId,displayId,ts/1e6 AS startMs,dur/1e6 AS durationMs,
    layer,presentType,jankType,onTime,gpuComposition,refreshHz,budgetMs,budgetSource,problem,
    coalesce((ts+dur-deadline)/1e6,dur/1e6-budgetMs) AS overrunMs,
    count(*) OVER () AS frameCount,count(problem) OVER () AS affected,
    sum(CASE WHEN problem='drop' THEN 1 ELSE 0 END) OVER () AS drops,count(budgetMs) OVER () AS knownBudgets,
    min(refreshHz) OVER () AS minHz,max(refreshHz) OVER () AS maxHz
  FROM classified ORDER BY problem IS NOT NULL DESC,overrunMs DESC,dur DESC,id LIMIT 400`;
}

function coresSql({packageName}) {
  return `WITH cpus AS (
    SELECT s.cpu,sum(CASE WHEN s.utid!=0 THEN s.dur END)/1e6 AS runningMs,
      sum(CASE WHEN s.utid!=0 AND ${packageFilter(packageName)} THEN s.dur ELSE 0 END)/1e6 AS targetMs,
      min(s.ts)/1e6 AS startMs,max(s.ts+s.dur)/1e6 AS endMs,sum(s.dur)/1e6 AS coveredMs
    FROM sched s LEFT JOIN thread t USING(utid) LEFT JOIN process p USING(upid)
    WHERE s.dur>0 GROUP BY s.cpu
  ), freq AS (
    SELECT t.cpu,min(c.value) AS minKhz,max(c.value) AS maxKhz
    FROM cpu_counter_track t JOIN counter c ON t.id=c.track_id
    WHERE t.name='cpufreq' AND c.value>0 GROUP BY t.cpu
  )
  SELECT 'cpu' AS type,cpu AS id,cpu,'CPU '||cpu AS label,minKhz,maxKhz,runningMs,targetMs,
    100.0*runningMs/nullif(coveredMs,0) AS utilizationPct,startMs,endMs
  FROM cpus LEFT JOIN freq USING(cpu) ORDER BY cpu LIMIT 512`;
}

function threadSql({packageName}) {
  return `WITH states AS MATERIALIZED (
    SELECT s.id,s.utid,t.upid,p.pid,t.tid,p.name AS process,t.name AS thread,
      s.state,s.cpu,s.ts,s.dur,s.waker_utid,s.io_wait,s.blocked_function,
      t.is_main_thread AS isMain
    FROM thread_state s JOIN thread t USING(utid) JOIN process p USING(upid)
    WHERE s.dur>0 AND (t.is_main_thread OR t.name='RenderThread')
      AND p.pid>0 AND ${packageFilter(packageName)}
  ), summary AS (
    SELECT 'state' AS type,id,upid,pid,tid,process,thread,isMain,state,state AS label,
      ts/1e6 AS startMs,max(dur)/1e6 AS durationMs,sum(dur)/1e6 AS totalMs,count(*) AS count,
      NULL AS cpu,NULL AS ioWait,NULL AS blockedFunction,NULL AS wakerTid,
      NULL AS wakerThread,NULL AS wakerProcess,NULL AS wakerPid
    FROM states GROUP BY utid,state ORDER BY totalMs DESC LIMIT 1200
  ), delays AS (
    SELECT 'delay' AS type,s.id,s.upid,s.pid,s.tid,s.process,s.thread,s.isMain,s.state,
      coalesce(s.blocked_function,s.state) AS label,s.ts/1e6 AS startMs,s.dur/1e6 AS durationMs,
      NULL AS totalMs,1 AS count,s.cpu,s.io_wait AS ioWait,s.blocked_function AS blockedFunction,
      w.tid AS wakerTid,w.name AS wakerThread,wp.name AS wakerProcess,wp.pid AS wakerPid
    FROM states s LEFT JOIN thread w ON s.waker_utid=w.utid LEFT JOIN process wp ON wp.upid=w.upid
    WHERE s.state IN ('R','R+','D','DK') AND s.dur>=1000000
    ORDER BY s.isMain DESC,s.dur DESC LIMIT 300
  )
  SELECT * FROM summary UNION ALL SELECT * FROM delays`;
}

module.exports={packageFilter,qualitySql,lossesSql,framesSql,coresSql,threadSql};
