'use strict';
const {packageFilter}=require('./trace-insights-core.cjs');

// Recognize named work, not intent inferred from the package or chosen preset.
// Retain both target and system composition evidence, without attributing all
// global display activity to the selected app.
function stagesSql({packageName}) {
  return `WITH named AS (
    SELECT s.id,s.ts,s.dur,p.upid,p.pid,p.name AS process,t.tid,t.name AS thread,s.name AS label,
      CASE WHEN lower(s.name) GLOB '*hwcpresent*' OR s.name GLOB '*ComposerClient::executeCommands*'
        OR s.name GLOB '*validateDisplay*' OR s.name GLOB '*presentDisplay*' THEN 'hwc'
      WHEN p.name GLOB '*surfaceflinger' AND (s.name GLOB '*ompos*' OR s.name GLOB '*commit*'
        OR s.name GLOB '*latchBuffer*' OR s.name GLOB '*present*') THEN 'surfaceFlinger'
      WHEN t.name='RenderThread' AND (s.name GLOB '*DrawFrame*' OR s.name GLOB '*eglSwapBuffers*'
        OR s.name GLOB '*syncFrameState*') THEN 'render'
      WHEN s.name GLOB '*doFrame*' OR s.name GLOB '*performTraversals*' THEN 'app'
      WHEN s.name GLOB '*SuspendAll*' OR s.name GLOB '*WaitForGcToComplete*'
        OR s.name GLOB '*GC Pause*' THEN 'pause'
      WHEN s.name GLOB '*bindApplication*' OR s.name GLOB '*activityStart*' OR s.name GLOB '*activityResume*'
        OR s.name GLOB '*Application.onCreate*' OR s.name GLOB '*installProvider*' OR s.name GLOB '*attachBaseContext*'
        OR s.name GLOB '*reportFullyDrawn*' OR s.name GLOB '*callApplicationOnCreate*' THEN 'initialization'
      WHEN lower(s.name) GLOB '*whiteboard*' OR lower(s.name) GLOB '*inkstroke*'
        OR lower(s.name) GLOB '*stylus*' OR instr(s.name,char(30333,26495))>0 THEN 'whiteboard'
      WHEN s.name GLOB '*BootPhase*' OR s.name GLOB '*StartServices*' OR s.name GLOB '*SystemServerInit*'
        OR s.name GLOB '*SystemReady*' OR s.name GLOB '*BootAnimation*' OR s.name GLOB '*boot_progress*'
        OR s.name GLOB '*Start*Service*' AND p.name='system_server' AND s.name GLOB '*Boot*' THEN 'boot'
      WHEN s.name GLOB '*Scroll*' OR s.name GLOB '*scroll*' OR s.name GLOB '*Fling*' THEN 'scroll'
      WHEN s.name GLOB '*performClick*' OR s.name GLOB '*onClick*' OR s.name GLOB '*onSingleTap*' THEN 'click'
      WHEN s.name GLOB '*startActivity*' OR s.name GLOB '*AppTransition*'
        OR s.name GLOB '*Navigation*' OR s.name GLOB '*Transition::play*' THEN 'navigation'
      WHEN s.name GLOB 'launching:*' OR s.name GLOB '*ActivityThreadMain*' THEN 'launch'
      WHEN lower(p.name) GLOB '*.systemui*' AND (lower(s.name) GLOB '*sidebar*'
        OR lower(s.name) GLOB '*floatingwindow*' OR s.name GLOB '*Shade*' OR s.name GLOB '*StatusBar*'
        OR s.name GLOB '*Keyguard*' OR s.name GLOB '*Panel*' OR s.name GLOB '*Notification*') THEN 'systemUi'
      END AS type
    FROM slice s JOIN thread_track k ON k.id=s.track_id JOIN thread t USING(utid) JOIN process p USING(upid)
    WHERE s.dur>=0 AND (${packageFilter(packageName)} OR p.name GLOB '*surfaceflinger'
      OR p.name GLOB '*composer*' OR lower(p.name) GLOB '*.systemui*' OR p.name='system_server')
  ), ranking AS (
    SELECT *,row_number() OVER (PARTITION BY type ORDER BY dur DESC,id) AS rank,
      count(*) OVER (PARTITION BY type) AS count
    FROM named WHERE type IS NOT NULL AND (${packageFilter(packageName,'process')}
      OR type IN ('surfaceFlinger','hwc','boot','systemUi'))
  )
  SELECT type,id,ts/1e6 AS startMs,dur/1e6 AS durationMs,upid,pid,process,tid,thread,label,count
  FROM ranking WHERE rank<=50 ORDER BY type,rank`;
}

function gpuSql({packageName}) {
  return `SELECT 'gpu' AS type,g.id,g.ts/1e6 AS startMs,g.dur/1e6 AS durationMs,g.upid,p.pid,p.name AS process,
    g.name AS label,g.frame_id AS frameId,g.submission_id AS submissionId,g.hw_queue_id AS queueId,
    g.render_pass_name AS renderPass,count(*) OVER () AS count
  FROM gpu_slice g LEFT JOIN process p ON p.upid=g.upid
  WHERE g.dur>0 AND (${packageFilter(packageName)} OR g.upid IS NULL)
  ORDER BY g.dur DESC LIMIT 100`;
}

// Report temperatures only for tracks with known units. Frequency changes
// alone cannot distinguish thermal throttling from demand-driven scaling.
const stabilitySql=`WITH tracked AS (
    SELECT c.track_id AS id,c.ts,c.value,t.name AS label,t.unit,k.cpu,
      CASE WHEN k.name='cpufreq' THEN 'frequency'
        WHEN lower(t.name) GLOB '*cooling*' OR lower(t.name) GLOB '*throttl*' THEN 'cooling'
        WHEN lower(t.name) GLOB '*temp*' OR lower(t.name) GLOB '*thermal*'
          OR t.type='thermal_temperature' THEN 'thermal' END AS type
    FROM counter c JOIN counter_track t ON t.id=c.track_id LEFT JOIN cpu_counter_track k ON k.id=c.track_id
    WHERE t.name='cpufreq' OR lower(t.name) GLOB '*cooling*' OR lower(t.name) GLOB '*throttl*'
      OR lower(t.name) GLOB '*temp*' OR lower(t.name) GLOB '*thermal*' OR t.type='thermal_temperature'
  ), buckets AS (
    SELECT *,cast((ts-trace_start())/max(1e9,(trace_end()-trace_start())/24.0) AS INT) AS bucket
    FROM tracked WHERE type IS NOT NULL
  )
  SELECT type,id,label,cpu,unit,min(ts)/1e6 AS startMs,max(ts)/1e6 AS endMs,
    count(*) AS samples,min(value) AS minimum,max(value) AS maximum,avg(value) AS sampleAverage,
    CASE WHEN lower(unit) IN ('°c','celsius','c') THEN max(value)
      WHEN lower(unit) IN ('mc','millicelsius','m°c') THEN max(value)/1000.0 END AS maxCelsius
  FROM buckets GROUP BY id,bucket ORDER BY type='frequency',bucket,id LIMIT 600`;

module.exports={stagesSql,gpuSql,stabilitySql};
