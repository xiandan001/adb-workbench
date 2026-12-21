'use strict';
const {packageFilter}=require('./trace-insights-core.cjs');

// Unwind only the heaviest groups. A sample count is a weight, not a
// duration. A signed allocation delta is not proof of retained objects.
function stackSql({packageName},heap) {
  const observations=heap?`
    SELECT a.ts,a.callsite_id,p.upid,p.pid,p.name AS process,NULL AS tid,NULL AS thread,
      a.heap_name AS type,a.size AS bytes,a.count AS n
    FROM heap_profile_allocation a JOIN process p USING(upid)
    WHERE a.callsite_id IS NOT NULL AND ${packageFilter(packageName)}`:`
    SELECT a.ts,a.callsite_id,p.upid,p.pid,p.name AS process,t.tid,t.name AS thread,
      a.type,0 AS bytes,1 AS n
    FROM (SELECT ts,utid,callsite_id,'perf' AS type FROM perf_sample
      UNION ALL SELECT ts,utid,callsite_id,'cpu' FROM cpu_profile_stack_sample) a
    JOIN thread t USING(utid) JOIN process p USING(upid)
    WHERE a.callsite_id IS NOT NULL AND ${packageFilter(packageName)}`;
  return `WITH RECURSIVE observations AS (${observations}), groups AS (
    SELECT callsite_id AS id,upid,pid,process,tid,thread,type,
      min(ts)/1e6 AS startMs,max(ts)/1e6 AS endMs,
      sum(max(n,0)) AS samples,sum(max(bytes,0)) AS allocatedBytes,sum(bytes) AS netBytes,
      ${heap?'sum(max(bytes,0))':'count(*)'} AS weight
    FROM observations GROUP BY upid,tid,type,callsite_id
  ), heavy AS MATERIALIZED (
    SELECT *,sum(weight) OVER () AS totalWeight,sum(netBytes) OVER () AS totalNetBytes,
      count(*) OVER () AS groupCount
    FROM groups ORDER BY weight DESC,id LIMIT 200
  ), path(root,frame,parent,level) AS (
    SELECT DISTINCT h.id,c.frame_id,c.parent_id,1 FROM heavy h JOIN stack_profile_callsite c ON h.id=c.id
    UNION ALL
    SELECT p.root,c.frame_id,c.parent_id,p.level+1 FROM path p JOIN stack_profile_callsite c ON p.parent=c.id
    WHERE p.level<64
  ), stacks AS (
    SELECT path.root,group_concat(substr(coalesce(nullif(f.deobfuscated_name,''),nullif(f.name,''),
      nullif(m.name,'' )||'+'||printf('0x%x',f.rel_pc),'[unknown]'),1,120),char(31) ORDER BY path.level DESC) AS stack,
      max(path.level=64 AND path.parent IS NOT NULL) AS truncated
    FROM path JOIN stack_profile_frame f ON f.id=path.frame LEFT JOIN stack_profile_mapping m ON f.mapping=m.id
    GROUP BY path.root
  )
  SELECT h.*,s.stack,s.truncated FROM heavy h LEFT JOIN stacks s ON h.id=s.root ORDER BY h.weight DESC`;
}

function methodsSql({packageName}) {
  return `WITH timed AS (
    SELECT s.id,s.ts,s.dur,s.thread_dur,s.name AS label,p.upid,p.pid,p.name AS process,t.tid,t.name AS thread
    FROM slice s JOIN thread_track k ON k.id=s.track_id JOIN thread t USING(utid) JOIN process p USING(upid)
    WHERE s.dur>0 AND s.name IS NOT NULL AND ${packageFilter(packageName)}
  )
  SELECT id,upid,pid,process,tid,thread,label,ts/1e6 AS startMs,max(dur)/1e6 AS durationMs,
    sum(dur)/1e6 AS totalMs,sum(CASE WHEN thread_dur>=0 THEN thread_dur END)/1e6 AS cpuMs,
    count(*) AS count
  FROM timed GROUP BY upid,tid,label ORDER BY totalMs DESC LIMIT 120`;
}

function memorySql({packageName}) {
  return `WITH data AS (
    SELECT c.track_id AS id,p.upid,p.pid,p.name AS process,t.name AS label,c.ts,
      CASE WHEN t.name IN ('Heap size (KB)','Native Heap (KB)') THEN c.value*1024 ELSE c.value END AS bytes
    FROM counter c JOIN process_counter_track t ON c.track_id=t.id JOIN process p USING(upid)
    WHERE t.name IN ('mem.rss','mem.rss.anon','mem.swap','Heap size (KB)','Native Heap (KB)',
       'Native Heap size','Native heap size (bytes)','GPU Memory') AND ${packageFilter(packageName)}
  ), measured AS (
    SELECT *,first_value(bytes) OVER w AS firstBytes,last_value(bytes) OVER w AS lastBytes
    FROM data WINDOW w AS (PARTITION BY id ORDER BY ts ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
  )
  SELECT id,upid,pid,process,label,min(ts)/1e6 AS startMs,max(ts)/1e6 AS endMs,
    count(*) AS samples,firstBytes,lastBytes,max(bytes) AS peakBytes,
    CASE WHEN count(*)>=2 THEN lastBytes-firstBytes END AS growthBytes
  FROM measured GROUP BY id ORDER BY growthBytes DESC,peakBytes DESC LIMIT 240`;
}

function objectsSql({packageName}) {
  return `SELECT o.type_id AS id,o.upid,p.pid,p.name AS process,coalesce(c.deobfuscated_name,c.name) AS label,
    o.graph_sample_ts/1e6 AS startMs,count(*) AS objects,sum(o.self_size) AS javaBytes,
    sum(o.native_size) AS nativeBytes,sum(o.reachable) AS reachable
  FROM heap_graph_object o JOIN heap_graph_class c ON o.type_id=c.id JOIN process p ON p.upid=o.upid
  WHERE ${packageFilter(packageName)}
  GROUP BY o.upid,o.graph_sample_ts,o.type_id ORDER BY javaBytes DESC LIMIT 80`;
}

module.exports={cpuSql:target=>stackSql(target,false),heapSql:target=>stackSql(target,true),methodsSql,memorySql,objectsSql};
