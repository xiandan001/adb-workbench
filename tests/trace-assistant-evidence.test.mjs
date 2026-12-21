import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {checkSql} from '../electron/lib/trace-processor-query.cjs';
import {queryEvidence,traceEvidenceText,evidenceScope,traceQuestions} from '../src/shared/traceAssistantEvidence.js';

function fixture(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec("CREATE TABLE process(upid,pid,name); INSERT INTO process VALUES(1,101,'com.private.app'),(2,202,'other.app');"+
    "CREATE TABLE thread(utid,tid,upid,name); INSERT INTO thread VALUES(10,101,1,'ui'),(20,202,2,'other');"+
    "CREATE TABLE thread_state(id,ts,dur,utid,state,io_wait,waker_utid); INSERT INTO thread_state VALUES(2,15000000,2000000,10,'R+',0,12);"+
    "CREATE TABLE sched(id,ts,dur,utid,cpu); INSERT INTO sched VALUES(3,12000000,3000000,10,4);"+
    "CREATE TABLE thread_track(id,utid); INSERT INTO thread_track VALUES(1,10),(2,20);"+
    "CREATE TABLE slice(id,ts,dur,track_id,name); INSERT INTO slice VALUES(4,0,18000000,1,'Binder transaction private-key'),"+
    "(20,0,23000000,1,'monitor contention with owner Binder:1'),(21,0,22000000,1,'JIT compiling dispatchMessage'),"+
    "(22,0,22000000,1,'JIT compiling android.graphics.RenderNode'),"+
    "(5,0,18000000,2,'Binder transaction'),(6,20000000,3000000,1,'Binder wrong boundary'),(7,15000000,-1,1,'Binder unfinished');"+
    "CREATE TABLE process_counter_track(id,upid,name); INSERT INTO process_counter_track VALUES(3,1,'mem.rss');"+
    "CREATE TABLE counter(id,ts,track_id,value); INSERT INTO counter VALUES(8,13000000,3,500);"+
    "CREATE TABLE actual_frame_timeline_slice(id,ts,dur,upid,jank_type); INSERT INTO actual_frame_timeline_slice VALUES(9,0,30000000,1,'App Deadline Missed');"+
    "CREATE TABLE android_binder_txns(binder_txn_id,client_pid,client_tid,client_ts,client_dur,client_process,client_thread,aidl_name,interface,method_name,server_process,server_pid,server_tid,is_sync,server_dur);"+
    "INSERT INTO android_binder_txns VALUES(4,101,101,0,18000000,'com.private.app','ui','private-key',NULL,NULL,'private-service',102,103,1,12000000);"+
    "CREATE TABLE android_input_events(input_event_id,event_seq,pid,tid,process_name,thread_name,event_type,dispatch_ts,total_latency_dur,handling_latency_dur,end_to_end_latency_dur,is_speculative_frame);"+
    "INSERT INTO android_input_events VALUES('0xaf','0x0',101,101,'com.private.app','ui','Motion',12000000,3000000,2000000,55000000,0);");
  const requests=[];
  const api={perfTrace:async request=>{
    requests.push(request);
    return {ok:true,result:{rows:db.prepare(checkSql(request.sql)).all(),limited:false}};
  }};
  return {api,requests,db};
}
const report={id:'trace-a',targetPid:101};
const selection={startMs:10,endMs:20,pid:101,tid:101};

test('question queries the actual matching trace table, clips overlap and keeps private labels local',async t=>{
  const {api,requests}=fixture(t);
  const result=await queryEvidence(api,{report,selection,question:"Binder latency '); DROP TABLE slice; --"});
  assert.deepEqual(result.groups.map(row=>row.kind),['binder','states']);
  assert.equal(requests.length,2);
  assert.ok(requests.every(row=>row.action==='query'&&row.id==='trace-a'&&/^SELECT /.test(row.sql)&&!row.sql.includes('DROP')));
  assert.equal(result.groups[0].table,'android_binder_txns');
  assert.deepEqual(result.groups[0].rows.map(row=>row.numeric),[{id:4,pid:101,tid:101,startMs:10,endMs:18,durationMs:8,
    server_pid:102,server_tid:103,is_sync:1,full_server_ms:12}]);
  assert.equal(result.groups[1].rows[0].numeric.state,'R+');
  assert.equal(result.groups[0].rows[0].local.process,'com.private.app');
  assert.doesNotMatch(traceEvidenceText(result,{quality:{lostEvents:5}}),/private|password|SELECT/);
});

test('input timing distinguishes handling, dispatch interval and full display latency',async t=>{
  const {api}=fixture(t);
  const {groups}=await queryEvidence(api,{report,selection,question:'touch'});
  assert.equal(groups[0].table,'android_input_events');
  assert.deepEqual(groups[0].rows[0].numeric,{id:175,pid:101,tid:101,startMs:12,endMs:15,durationMs:3,
    speculative:0,full_handling_ms:2,full_end_to_end_ms:55});
});

test('missing lifecycle rows use only narrow explicit hints and never infer latency from JIT or lock-owner names',async t=>{
  const {api,db}=fixture(t);
  db.exec('DELETE FROM android_binder_txns; DELETE FROM android_input_events;');
  const result=await queryEvidence(api,{report,selection,question:'Binder'});
  assert.equal(result.groups[0].hintOnly,true);
  assert.deepEqual(result.groups[0].rows.map(row=>row.numeric.id),[4]);
  assert.match(traceEvidenceText(result),/slice-name hint only/);
  for(const question of ['touch','GPU']){
    const {groups}=await queryEvidence(api,{report,selection,question});
    assert.equal(groups[0].rows.length,0);
  }
});

test('all templates execute in a local SQL fixture; frame, memory and CPU use independent evidence',async t=>{
  const {api}=fixture(t);
  for(const question of ['GC','触摸','启动','锁','IO','GPU','overview'])await queryEvidence(api,{report,selection,question});
  for(const [question,key,value] of [['内存','sample',500],['掉帧','jank',true],['CPU','core',4]]){
    const result=await queryEvidence(api,{report,selection,question});
    assert.equal(result.groups[0].rows[0].numeric[key],value);
  }
  assert.equal(evidenceScope(report,null,'PID 202 的 CPU').pid,202);
  assert.equal(traceQuestions('继续',{},['input'])[0].kind,'input');
  assert.throws(()=>evidenceScope(report,{pid:'1; DELETE'},'test'),/RANGE/);
  assert.throws(()=>evidenceScope(report,{startMs:5,endMs:3},'test'),/RANGE/);
});

test('cancelled, changed and missing traces never produce evidence; empty and limited data are distinct',async()=>{
  const args={report,selection,question:'CPU'};
  const control=new AbortController();
  await assert.rejects(queryEvidence({perfTrace:async()=>{control.abort();}},{...args,signal:control.signal}),{name:'AbortError'});
  for(const code of ['missing','changed'])await assert.rejects(queryEvidence({perfTrace:async()=>({ok:false,code})},args),/STALE/);
  const result=await queryEvidence({perfTrace:async()=>({ok:true,result:{rows:[],limited:true}})},args);
  assert.equal(result.groups[0].limited,true);
  assert.equal(result.groups[0].available,true);
});
