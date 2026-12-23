'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { inspectTaskRun } = require('../electron/lib/task-preflight.cjs');
const checkpoint = require('../electron/lib/task-stress-checkpoint.cjs');

const loop = (id, count, retries=0) => ({id,mode:'count',count,retries,intervalMs:0,onError:'stop'});
const serial = { id:'serial',type:'rs232Query',rs232CommandId:'lango-005',label:'Serial read' };
const ip = { id:'ip',type:'ipControlQuery',ipCommandId:'lango-005',label:'IP read' };

async function runTask(t, script, respond) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'awb-loop-check-'));
  const target={mode:'tcp-client',host:'127.0.0.1',port:1234,sessionId:'test-ip',status:'connected',protocolOnly:true};
  const preflight = await inspectTaskRun({script,serialSessionId:'test-serial'}, {
    getIpTarget:()=>target, getSerialConnection:()=>({status:'connected',sessionId:'test-serial',path:'TEST'}),
  });
  assert.equal(preflight.ok,true,JSON.stringify(preflight.issues));
  const budgets=new Map([...preflight.rs232Commands,...(preflight.ipCommands||[])].map(row=>[row.stepId,row.attempts]));
  const worker=new Worker(require.resolve('../electron/lib/task-center-worker.cjs'), {workerData:{
    adbPath:path.join(root,'no-adb.exe'), defaultArtifactBaseDir:root,checkpointRoot:root
  }});
  t.after(async()=>{await worker.terminate();await fs.rm(root,{recursive:true,force:true,maxRetries:4});});
  const calls=[];
  const done=new Promise((resolve,reject)=>{
    worker.on('error',reject);
    worker.on('message',m=>{
      if(m.type==='workerError') reject(Error(m.error));
      if(m.type==='done') resolve(m.task);
      if(m.type!=='bridge:request') return;
      const id=m.payload.stepId;
      const type=script.steps.find(step=>step.id===id)?.type;
      if(!budgets.has(id)||type!==m.action||budgets.get(id)===0) return reject(Error('Unexpected command: '+m.action+' '+id));
      if(budgets.get(id)!==null)budgets.set(id,budgets.get(id)-1);
      calls.push(id);
      const status=respond?.(id,calls.length)||'pass';
      worker.postMessage({type:'bridge:response',id:m.id,ok:true,result:{
        ok:status==='pass',status,error:status!=='pass'?status:'',stopRun:status==='timeout',
        output:status+'\\nTX: FE08\\nRX: FE09', transactions:[{commandId:'lango-005',tx:'FE08',rx:'FE09',status}]
      }});
    });
  });
  worker.postMessage({action:'run',task:{
    id:'task-123-abc',scriptName:'Offline protocol',status:'queued',createdAt:new Date().toISOString(),
    artifactBaseDir:root,script,continueOnError:true,concurrency:1,completedSteps:0,failedSteps:0,totalSteps:0,logs:[],
    serialTarget:{path:'TEST',serialOnly:true},ipTarget:target,deviceRuns:[{deviceId:'TEST',status:'queued',steps:[],stressRounds:[]}]
  }});
  const result=await done;
  const manifest=JSON.parse(await fs.readFile(result.runResultPath,'utf8'));
  assert.equal(manifest.id,result.id);
  return {root, result, calls, manifest};
}

test('real replay worker: a nested retry repeats the TCP read only, then resumes the RS232 loop', {timeout:15000},async t=>{
  const outer=loop('outer',2), inner=loop('inner',2,1);
  const script={mode:'replay',steps:[{...serial,loops:[outer]},{...ip,loops:[outer,inner]}]};
  const {result,calls,manifest}=await runTask(t,script,(_,n)=>n===2?'fail':'pass');
  assert.deepEqual(calls,['serial','ip','ip','ip','serial','ip','ip']);
  assert.equal(result.status,'success');
  assert.equal(result.completedSteps,6);
  const run=manifest.deviceRuns[0];
  assert.equal(run.steps[1].attempt,2);
  assert.equal(run.loopFailures[0].recovered,true);
  assert.deepEqual(run.loopFailures[0].path.map(x=>x.round),[1,1]);
  assert.equal(manifest.protocolReview.transactions.length,7);
  assert.deepEqual(manifest.protocolReview.transactions.map(tx=>[tx.loopRounds,tx.attempt]),[
    [[1],1],[[1,1],1],[[1,1],2],[[1,2],1],[[2],1],[[2,1],1],[[2,2],1],
  ]);
});

test('real stress worker: outer round number remains separate from inner protocol rounds; timeout stops both', {timeout:15000},async t=>{
  const rule=loop('group',2,1);
  const script={mode:'stress',loop:{count:3,intervalMs:0},acceptance:{minSuccessRate:100},
    steps:[{...ip,loops:[rule]},{...serial,loops:[rule]}]};
  const {result,calls,manifest,root}=await runTask(t,script,(_,n)=>n===6?'timeout':'pass');
  assert.deepEqual(calls,['ip','serial','ip','serial','ip','serial']);
  assert.equal(result.status,'failed');
  assert.equal(result.error,'timeout');
  const failure=manifest.deviceRuns[0].loopFailures.at(-1);
  assert.deepEqual([failure.outerRound,failure.path[0].round,failure.stepId],[2,1,'serial']);
  assert.equal(manifest.stressSummary.totalRounds,2);
  const [row]=await checkpoint.readRound(root,result,2);
  assert.equal(row.transactions.length,2);
  assert.equal(row.transactions.at(-1).status,'timeout');
  assert.deepEqual(row.transactions.map(tx=>tx.loopRounds),[[1],[1]]);
  assert(!manifest.stressSummary.evidence.issues.includes('sequence'));
});

test('stress journal preserves retries and only links a failure to the exact inner round and attempt', {timeout:15000},async t=>{
  const script={mode:'stress',loop:{count:1,intervalMs:0},acceptance:{minSuccessRate:100},
    steps:[{...ip,loops:[loop('group',2,1)]}]};
  const {result,calls,root}=await runTask(t,script,(_,n)=>n===2?'pass':'fail');
  assert.equal(calls.length,4);
  const [row]=await checkpoint.readRound(root,result,1);
  assert.deepEqual(row.transactions.map(tx=>[tx.loopRounds[0],tx.attempt]),[[1,1],[1,2],[2,1],[2,2]]);
  const archive=checkpoint.openReview(root,result);
  const page=archive.page({offset:0,limit:20});
  assert.deepEqual(page.failures.map(f=>f.linked.map(tx=>tx.ordinal)),[[3]]);
  assert.deepEqual(row.stepTotals,{completedSteps:1,failedSteps:1,cancelledSteps:0,unverifiedSteps:0});
});

test('more than 120 local iterations keep exact counts and flag partial previews across checkpoint recovery', {timeout:20000},async t=>{
  const script={mode:'stress',loop:{count:2,intervalMs:0},acceptance:{minSuccessRate:100},
    steps:[{...serial,loops:[loop('group',125)]}]};
  const {root,calls,result}=await runTask(t,script);
  assert.equal(result.status,'success');
  assert.equal(calls.length,250);
  assert.equal(result.completedSteps,250);
  const [row]=await checkpoint.readRound(root,result,2);
  assert.equal(row.preview,true);
  assert.equal(row.stepTotals.completedSteps,125);
  assert.equal(row.transactions.length,125);
  assert.equal(row.transactions.at(-1).loopRounds[0],125);
  assert.equal(result.stressSummary.evidence.issues.includes('partial'),true);
  const [recovered]=checkpoint.recover(root);
  assert.equal(recovered.completedSteps,250);
});

test('checkpoint counts extra performance samples once and replays aggregate counts from the unsaved tail', async t=>{
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'awb-loop-recover-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const run={deviceId:'TEST',completedRounds:0};
  const task={id:'task-101-abc',script:{mode:'stress',steps:[ip],loop:{count:2}},deviceRuns:[run]};
  checkpoint.save(root,task);
  const save = index => {
    run.completedRounds++;
    checkpoint.recordRound(root,task,run,{
      index,status:'success',warnings:[],
      steps:[{type:ip.type,id:ip.id,index:0,status:'success'},
        {type:'perfSnapshot',id:'perf-'+index,index:1,status:'success'}],
      loopCounters:{completedSteps:201,failedSteps:0,unverifiedSteps:0,cancelledSteps:0},
    });
  };
  save(1);
  const snapshot=path.join(root,task.id,'checkpoint.json');
  const earlier=await fs.readFile(snapshot);
  save(2);
  await fs.writeFile(snapshot,earlier);
  const [recovered]=checkpoint.recover(root);
  assert.equal(recovered.completedSteps,404);
  assert.equal(recovered.stressSummary.totalRounds,2);
});

test('a large single round caps retained transaction bytes and marks the truncation',async t=>{
  const review=require('../electron/lib/task-protocol-review.cjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'awb-loop-budget-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const run={deviceId:'TEST',completedRounds:1};
  const task={id:'task-102-abc',script:{mode:'stress',steps:[ip],loop:{count:1}},deviceRuns:[run]};
  const tx={commandId:ip.ipCommandId,tx:'FE08',rx:'AB'.repeat(512),status:'pass'};
  const step={...ip,status:'success',roundIndex:1,attempt:1};
  checkpoint.save(root,task);
  for(let round=1;round<=1800;round++){
    step.loopPath=[{round}];
    review.retain(task,run,step,{transactions:[tx]});
  }
  const row=checkpoint.recordRound(root,task,run,{
    index:1,status:'success',steps:[step],warnings:[],loopCounters:{completedSteps:1800}
  });
  assert.ok(row.transactions.length>0 && row.transactions.length<1800);
  assert.equal(row.transactionTruncation,true);
  assert.ok(Buffer.byteLength(JSON.stringify(row.transactions))<=2*1024*1024+1);
});
