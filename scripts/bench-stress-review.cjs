'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const cp = require('../electron/lib/task-stress-checkpoint.cjs');
const { createRunComparisonIdentity } = require('../electron/lib/task-run-manifest.cjs');
const protocol = require('../electron/lib/task-protocol-review.cjs');
const { exportStress } = require('../electron/lib/task-stress-export.cjs');
const { compare } = require('../electron/lib/task-stress-review.cjs');

function fixture(root,variant=0,count=240,failures) {
  const limit=failures ?? (variant ? 24 : 180);
  const run={deviceId:'fixture',completedRounds:0,failedRounds:0,comparisonIdentity:{roSerialno:'a'.repeat(64)}};
  const script={mode:'stress',id:'acceptance',name:'Fixture',steps:[
    {id:'volume',label:'=1+2',type:'rs232Query'},{id:'power',label:'Power • A&B',type:'ipControlQuery'}],
    loop:{count,intervalMs:1000},acceptance:{failurePolicy:'min-rate',minSuccessRate:99}};
  const date=i=>new Date(Date.UTC(2026,11,11,variant,0,i)).toISOString();
  const task={id:'task-'+(800+variant)+'-abc',scriptName:script.name,mode:'stress',deviceRuns:[run],script,createdAt:date(0),
    startedAt:date(0),endedAt:date(count),status:'failed',...createRunComparisonIdentity(script,{rerunSnapshot:{inputs:[]},
      verifiedStation:{stationId:'fixture',revision:1,source:'board-label',asset:'a'.repeat(64),verifiedAt:date(0),
        policy:'b'.repeat(64),protocol:'tcl',ruleVersion:1,firmware:'Acceptance A',ipMode:'tcp-client',
        serial:{baudRate:9600,dataBits:8,stopBits:1,parity:'none',flowControl:'none'}}})};
  cp.save(root,task);
  for(let index=1;index<=count;index++) {
    const fail=index<=limit, timeout=fail && index%2===0, mismatch=fail && !timeout;
    const status=fail?'failed':'success';
    if (fail) run.failedRounds++; else run.completedRounds++;
    const steps=script.steps.map((s,i)=>({...s,index:i,roundIndex:index,startedAt:date(index-1),endedAt:date(index),
      status:(i?timeout:mismatch)?'failed':'success'}));
    if (timeout) steps[1].error='TIMEOUT';
    steps[0].rs232Cases=[{index:1,status:mismatch?'fail':'pass',actionStatus:'acknowledged',readStatus:'pass',format:'byte',expected:'20',actual:mismatch?'17':'20'}];
    protocol.retain(task,run,steps[0],{transactions:[
      {commandId:'write',status:'acknowledged',requestedHex:'AA14',tx:'AA14',ack:'AB01',elapsedMs:3,caseIndex:1,role:'action'},
      {commandId:'read',status:'pass',caseStatus:mismatch?'fail':'pass',caseIndex:1,role:'readback',requestedHex:'AA02',tx:'AA02',rx:mismatch?'AB11':'AB14',expected:'20',actual:mismatch?'17':'20',elapsedMs:variant?20:60}]});
    protocol.retain(task,run,steps[1],{transactions:[{commandId:'status',protocol:'xbhcmd',tx:'FE01',expected:'FE02',rx:timeout?null:'FE02',
      status:timeout?'unverified':'pass',transactionStatus:timeout?'timeout':'success',elapsedMs:timeout?5000:variant?80:120}]});
    cp.recordRound(root,task,run,{index,steps,startedAt:date(index-1),endedAt:date(index),status,warnings:[]});
  }
  cp.save(root,task); cp.acknowledge(root,task.id,false);
  task.stressSummary=cp.summary(task);
  return task;
}
async function run() {
  const baseline=path.resolve(process.argv[2]),root=fs.mkdtempSync(path.resolve('.superpowers','stress-review-'));
  const a=fixture(root),b=fixture(root,1);
  const hash=createHash('sha256');
  for (const record of [a,b]) hash.update(fs.readFileSync(path.join(root,record.id,cp.JOURNAL)));
  const oldCp=require(path.join(baseline,'electron/lib/task-stress-checkpoint.cjs'));
  const legacy=await import(pathToFileURL(path.join(baseline,'electron/lib/task-run-comparison.mjs')));
  const old=oldCp.summary(a);
  assert.equal(old.totalRounds,240); assert.equal(old.failedRounds,180);
  assert.equal(old.failures.length,120); assert.equal(legacy.compareTaskRuns(a,b).comparable,false);
  const file=path.join(root,'stress.xlsx'), start=performance.now();
  const value=await exportStress(root,a,file),exportMs=performance.now()-start;
  const comparison=await compare(root,a,b);
  assert.equal(value.rows,240); assert.equal(value.complete,true);
  assert.ok(comparison.comparable); assert.equal(comparison.delta.rate,65);
  console.log(JSON.stringify({root,sha256:hash.digest('hex'),legacy:{shown:old.failures.length,failures:old.failedRounds,comparable:false},
    exportMs:Math.round(exportMs),compareMs:Math.round(performance.now()-start-exportMs),...comparison}));
}
if(require.main===module) run().catch(err=>{console.error(err); process.exitCode=1;});
module.exports={fixture};
