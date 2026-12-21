const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {analyzeTrace}=require('../electron/lib/trace-insights.cjs');
const {framesSql}=require('../electron/lib/trace-insights-core.cjs');
const {inputSql}=require('../electron/lib/trace-insights-android.cjs');
const {sample}=require('./helpers/perfetto-sample.cjs');
const {connect}=require('../electron/lib/trace-processor-rpc.cjs');
const executable=path.resolve('build/perfetto/trace_processor_shell.exe');
const native=process.platform==='win32'&&fs.existsSync(executable);
const section=(report,id)=>report.sections.find(s=>s.id===id);
const info={startMs:100,endMs:9000,processes:1,matches:1,slices:3};
const event={id:1,upid:15,pid:20,tid:20,startMs:120,durationMs:130,isMain:1};
function run(overrides,options){
  return analyzeTrace(async sql=>{
    for(const [pattern,result] of overrides)if(sql.includes(pattern)){
      if(result instanceof Error)throw result;
      return result;
    }
    return sql.includes('AS processes')?[info]:[];
  },options);
}

test('quality: loss and incomplete data stay distinct from zero anomalies',async()=>{
  const report=await run([['AS processes',[{...info,matches:0,lostEvents:13,parseErrors:1}]],
    ['android.binder;',Error('sql')]],{packageName:'com.fixture'});
  assert.equal(report.quality.lostEvents,13);
  for(const issue of ['dataLoss','parseError','missingFrames','missingSched','targetMissing','queryError'])
    assert.ok(report.quality.issues.includes(issue));
  assert.equal(section(report,'binder').status,'error');
  assert.equal(section(report,'locks').status,'missing');
  assert.deepEqual(report.findings,[]);
  assert.equal((await run([['AS processes',[{startMs:0,endMs:0}]]])).quality.status,'empty');
});

test('target is validated before interpolation, and cancellation stops subsequent work',async()=>{
  await assert.rejects(analyzeTrace(assert.fail,{packageName:"bad'; SELECT 1;"}),/invalid/);
  const controller=new AbortController();
  let calls=0;
  await assert.rejects(analyzeTrace(async()=>{
    calls++;controller.abort();return [info];
  },{signal:controller.signal}),{name:'AbortError'});
  assert.equal(calls,1);
  await assert.rejects(run([['android.binder;',Error('unavailable')]]),/unavailable/);
});

test('ANR uses an explicit record, excludes unrelated processes, merges only synchronous waits',async()=>{
  const txn={...event,synchronous:1,serverStartMs:142,serverMs:80,serverProcess:'svc',replyId:11};
  const monitor={...event,ownerTid:5,ownerThread:'holder',ownerMethod:'hold',replyId:11,childId:4};
  const report=await run([
    ['android.anrs;',[{...event,id:'anr',startMs:320,durationMs:0,timeoutMs:300}]],
    ['android.binder;',[txn,{...txn,id:2,startMs:170},{...txn,id:3,synchronous:0},
      {...txn,id:5,upid:22,serverProcess:'unrelated'}]],
    ['android.monitor_contention;',[monitor,{...monitor,id:4,tid:5,ownerTid:8,childId:1}]]
  ]);
  const [anr]=report.findings;
  assert.equal(anr.kind,'anr');
  assert.ok(anr.evidence.some(row=>row.relation==='overlap'));
  assert.ok(!anr.evidence.some(row=>row.id===5));
  const binder=report.findings.find(row=>row.kind==='binder'&&row.count===2);
  assert.equal(binder.metrics.totalMs,260);
  assert.equal(binder.evidence[1].relation,'server');
  const lock=report.findings.find(row=>row.kind==='locks'&&row.tid===20);
  assert.ok(lock.evidence.some(row=>row.relation==='owner'&&row.tid===5));
  assert.ok(lock.evidence.some(row=>row.relation==='chain'&&row.id===4));
  assert.ok(lock.evidence.length<=7);
});

test('stack weights and bytes are not durations; input speculation and GC pause stay separate',async()=>{
  const stack={...event,stack:'main\x1fWorker.run',weight:40,totalWeight:45};
  const report=await run([
    ['FROM cpu_profile_stack_sample',[stack]],
    ['FROM heap_profile_allocation a',[{...stack,totalNetBytes:-88}]],
    ['android.input;',[{...event,action:'SCROLL',speculative:1,endToEndMs:150}]],
    ['WITH named AS',[{...event,type:'pause'},{...event,type:'whiteboard'},{...event,type:'boot'}]],
    ['android.garbage_collection;',[{...event,totalReclaimedMb:3}]]
  ]);
  assert.deepEqual(section(report,'cpuSamples').rows[0].stack,['main','Worker.run']);
  assert.equal(section(report,'heap').metrics.netBytes,-88);
  assert.equal(section(report,'gc').metrics.reclaimedMb,3);
  assert.equal(report.findings.find(r=>r.kind==='input').confidence,'correlated');
  assert.deepEqual(section(report,'scenes').rows.map(r=>r.type),['whiteboard','boot','scroll']);
  assert.ok(report.findings.every(row=>row.kind!=='anr'));
});

test('input summary uses every scoped sample before capping details, never counts missing time as zero',{skip:!native},async t=>{
  const rpc=connect(executable);
  t.after(()=>rpc.close());
  await rpc.call(1,sample());
  await rpc.call(2);
  const inputs=async(n,missing=false)=>{
    const sql=inputSql({packageName:'com.qa'}).replace('WITH totals AS',`WITH RECURSIVE nums(i) AS
      (SELECT 1 UNION ALL SELECT i+1 FROM nums WHERE i<${n+1}), android_input_events AS (
       SELECT i AS input_event_id,i AS event_seq,1 AS upid,42 AS pid,42 AS tid,
        CASE WHEN i>${n} THEN 'com.other' ELSE 'com.qa' END AS process_name,'ui' AS thread_name,
        'Motion' AS event_type,'DOWN' AS event_action,i*1000000 AS dispatch_ts,
        CASE WHEN i=301 THEN -1 WHEN i=302 OR ${Number(missing)} THEN NULL ELSE i*1000000 END AS total_latency_dur,
        NULL AS read_time,NULL AS dispatch_latency_dur,1000000 AS handling_latency_dur,NULL AS ack_latency_dur,
        CASE WHEN i=1 THEN 7000000 WHEN i=299 THEN 11000000 END AS end_to_end_latency_dur,
        NULL AS frame_id,i=1 AS is_speculative_frame,NULL AS event_time,NULL AS frame_event_time FROM nums
      ), totals AS`);
    return (await rpc.call(3,sql)).rows;
  };
  const report=await run([['android.input;',await inputs(302)]]);
  const input=section(report,'input');
  assert.equal(input.rows.length,240);
  assert.ok(input.truncated);
  assert.equal(input.rows[0].ackP95Ms,undefined);
  assert.equal(input.rows.some(row=>row.endToEndMs!=null),false);
  assert.deepEqual(input.metrics,{count:302,ackCount:300,ackP50Ms:150.5,ackP95Ms:285.05,ackMaxMs:300,
    handlingMaxMs:1,displayCount:2,estimatedCount:1,displayMaxMs:11});
  const none=section(await run([['android.input;',await inputs(240,true)]]),'input');
  assert.equal(none.status,'ok');
  assert.equal(none.metrics.ackCount,0);
  assert.equal(none.metrics.ackP95Ms,undefined);
  assert.equal(none.metrics.ackMaxMs,undefined);
});

test('pinned TP executes every query on a real protobuf stream, reuses it and falls back to doFrame',{skip:!native},async t=>{
  const rpc=connect(executable);
  t.after(()=>rpc.close());
  await rpc.call(1,sample());
  await rpc.call(2);
  const query=async sql=>(await rpc.call(3,sql)).rows;
  const report=await analyzeTrace(query,{refreshHz:120});
  assert.ok(report.sections.every(s=>!s.failed));
  assert.equal(section(report,'scheduling').metrics.runnableMs,50);
  assert.equal(section(report,'scheduling').metrics.sleepMs,250);
  assert.equal(section(report,'memory').metrics.growthBytes,33554432);
  const frames=section(report,'frames');
  assert.equal(frames.status,'partial');
  assert.equal(frames.rows[0].budgetMs,1000/120);
  assert.equal(frames.rows[0].source,'slice');
  assert.equal((await analyzeTrace(query,{})).quality.issues.includes('missingFrames'),true);

  const sql=framesSql({}).replace('WITH rates',`WITH
    actual_frame_timeline_slice(id,ts,dur,upid,layer_name,surface_frame_token,display_frame_token,
      present_type,jank_type,on_time_finish,gpu_composition) AS (VALUES
      (1,1000000,12000000,1,'a',1,1,'Unspecified Present','None',1,0),
      (2,20000000,12000000,1,'a',2,2,'Unspecified Present','None',1,0),
      (3,40000000,22000000,1,'a',3,3,'On-time Present','None',1,0),
      (4,80000000,2000000,1,'a',4,4,'Late Present','App Deadline Missed',0,0)),
    counter(ts,value,track_id) AS (VALUES (0,60,9),(15000000,120,9)),
    counter_track(id,name) AS (VALUES (9,'Refresh Rate')),rates`);
  const rows=await query(sql);
  assert.equal(rows.length,4);
  assert.equal(rows.find(r=>r.id===1).problem,null);
  assert.equal(rows.find(r=>r.id===2).problem,'overBudget');
  assert.equal(rows.find(r=>r.id===3).problem,null);
  assert.equal(rows.find(r=>r.id===4).problem,'jank');
  assert.equal(rows[0].affected,2);
});
