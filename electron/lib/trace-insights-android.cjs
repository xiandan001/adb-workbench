'use strict';
const {packageFilter}=require('./trace-insights-core.cjs');

function binderSql({packageName}) {
  return `INCLUDE PERFETTO MODULE android.binder;
    SELECT binder_txn_id AS id,client_ts/1e6 AS startMs,client_dur/1e6 AS durationMs,
      client_upid AS upid,client_pid AS pid,client_tid AS tid,client_process AS process,
      client_thread AS thread,is_main_thread AS isMain,is_sync AS synchronous,
      coalesce(aidl_name,method_name,interface,server_process,'Binder') AS label,
      binder_reply_id AS replyId,server_pid AS serverPid,server_tid AS serverTid,
      server_process AS serverProcess,server_thread AS serverThread,
      server_ts/1e6 AS serverStartMs,server_dur/1e6 AS serverMs,
      (server_ts-client_ts)/1e6 AS queueMs,
      count(*) OVER () AS count,sum(is_sync) OVER () AS syncCount,
      sum(is_main_thread) OVER () AS mainCount,sum(server_dur) OVER ()/1e6 AS totalServerMs
    FROM android_binder_txns WHERE client_dur>=0 AND ${packageFilter(packageName,'client_process')}
    ORDER BY is_main_thread DESC,is_sync DESC,client_dur DESC,binder_txn_id LIMIT 300`;
}

function locksSql({packageName}) {
  return `INCLUDE PERFETTO MODULE android.monitor_contention;
    SELECT DISTINCT id,parent_id AS parentId,child_id AS childId,ts/1e6 AS startMs,dur/1e6 AS durationMs,
      upid,pid,process_name AS process,blocked_thread_tid AS tid,blocked_thread_name AS thread,
      is_blocked_thread_main AS isMain,coalesce(lock_name,short_blocked_method,blocked_method,'Monitor') AS label,
      coalesce(blocking_thread_tid,blocking_tid) AS ownerTid,blocking_thread_name AS ownerThread,
      blocking_method AS ownerMethod,blocked_method AS blockedMethod,blocking_src AS ownerSource,
      binder_reply_id AS replyId,waiter_count AS waiters
    FROM android_monitor_contention_chain WHERE dur>=0 AND ${packageFilter(packageName,'process_name')}
    ORDER BY isMain DESC,durationMs DESC,id LIMIT 300`;
}

function startupSql({packageName}) {
  return `INCLUDE PERFETTO MODULE android.startup.startups;
    INCLUDE PERFETTO MODULE android.startup.time_to_display;
    SELECT a.startup_id AS id,a.ts/1e6 AS startMs,a.dur/1e6 AS durationMs,
      a.package AS process,a.package AS label,s.pid,s.upid,coalesce(s.startup_type,a.startup_type) AS type,
      s.bind_application_dur/1e6 AS bindMs,s.activity_start_dur/1e6 AS activityStartMs,
      s.activity_resume_dur/1e6 AS resumeMs,d.time_to_initial_display/1e6 AS ttidMs,
      d.time_to_full_display/1e6 AS ttfdMs,d.ttid_frame_id AS firstFrameId,d.ttfd_frame_id AS fullFrameId
    FROM android_startups a LEFT JOIN android_startup_processes s USING(startup_id)
    LEFT JOIN android_startup_time_to_display d ON d.startup_id=a.startup_id AND (s.upid IS NULL OR d.upid=s.upid)
    WHERE a.dur>=0 AND ${packageFilter(packageName,'a.package')} ORDER BY a.dur DESC LIMIT 80`;
}

function anrSql({packageName}) {
  return `INCLUDE PERFETTO MODULE android.anrs;
    SELECT error_id AS id,ts/1e6 AS startMs,upid,pid,process_name AS process,
      coalesce(subject,component,anr_type,'ANR') AS label,anr_type AS type,anr_dur_ms AS timeoutMs,
      default_anr_dur_ms AS defaultTimeoutMs
    FROM android_anrs WHERE ${packageFilter(packageName,'process_name')} ORDER BY ts LIMIT 64`;
}

function gcSql({packageName}) {
  return `INCLUDE PERFETTO MODULE android.garbage_collection;
    SELECT gc_id AS id,gc_ts/1e6 AS startMs,gc_dur/1e6 AS durationMs,
      upid,pid,process_name AS process,tid,thread_name AS thread,gc_type AS label,
      gc_running_dur/1e6 AS runningMs,gc_runnable_dur/1e6 AS runnableMs,
      reclaimed_mb AS reclaimedMb,min_heap_mb AS minHeapMb,max_heap_mb AS maxHeapMb,
      count(*) OVER () AS count,sum(reclaimed_mb) OVER () AS totalReclaimedMb
    FROM android_garbage_collection_events WHERE gc_dur>=0 AND ${packageFilter(packageName,'process_name')}
    ORDER BY gc_dur DESC LIMIT 150`;
}

function inputSql({packageName}) {
  const scope='dispatch_ts IS NOT NULL AND '+packageFilter(packageName,'process_name');
  // Aggregate in the processor before limiting detail rows. Missing durations
  // do not contribute to percentiles, peaks or valid sample counts.
  return `INCLUDE PERFETTO MODULE android.input;
    WITH totals AS (
      SELECT count(*) AS count,
        count(CASE WHEN total_latency_dur>=0 THEN 1 END) AS ackCount,
        percentile(CASE WHEN total_latency_dur>=0 THEN total_latency_dur END,50)/1e6 AS ackP50Ms,
        percentile(CASE WHEN total_latency_dur>=0 THEN total_latency_dur END,95)/1e6 AS ackP95Ms,
        max(CASE WHEN total_latency_dur>=0 THEN total_latency_dur END)/1e6 AS ackMaxMs,
        max(CASE WHEN handling_latency_dur>=0 THEN handling_latency_dur END)/1e6 AS handlingMaxMs,
        count(CASE WHEN end_to_end_latency_dur>=0 THEN 1 END) AS displayCount,
        count(CASE WHEN end_to_end_latency_dur>=0 AND is_speculative_frame=1 THEN 1 END) AS estimatedCount,
        max(CASE WHEN end_to_end_latency_dur>=0 THEN end_to_end_latency_dur END)/1e6 AS displayMaxMs
      FROM android_input_events WHERE ${scope}
    ), details AS (
    SELECT coalesce(input_event_id,event_seq) AS id,upid,pid,process_name AS process,tid,thread_name AS thread,
      event_type AS type,event_action AS action,coalesce(event_type,'Input')||' '||coalesce(event_action,'') AS label,
      dispatch_ts/1e6 AS startMs,CASE WHEN total_latency_dur>=0 THEN total_latency_dur/1e6 END AS durationMs,read_time/1e6 AS readMs,
      dispatch_latency_dur/1e6 AS dispatchMs,handling_latency_dur/1e6 AS handlingMs,ack_latency_dur/1e6 AS ackMs,
      CASE WHEN end_to_end_latency_dur>=0 THEN end_to_end_latency_dur/1e6 END AS endToEndMs,
      frame_id AS frameId,is_speculative_frame AS speculative,event_time/1e6 AS eventMs,frame_event_time/1e6 AS frameMs
    FROM android_input_events WHERE ${scope}
    ORDER BY coalesce(endToEndMs,durationMs) DESC,dispatch_ts LIMIT 240
    ) SELECT details.*,totals.* FROM details CROSS JOIN totals`;
}

module.exports={binderSql,locksSql,startupSql,anrSql,gcSql,inputSql};
