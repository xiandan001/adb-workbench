const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('../electron/lib/task-stress-checkpoint.cjs');
const protocol = require('../electron/lib/task-protocol-review.cjs');
const { runEvidence } = require('../electron/lib/task-run-provenance.cjs');
const { createRunReader } = require('../electron/lib/mcp-task-review.cjs');
const { freezeRunReview } = require('../electron/lib/task-agent-review-projection.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'round-index-fixture-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const run = { deviceId:'RS232 TEST', status:'failed', completedRounds:0, failedRounds:0, steps:[] };
  const task = { id:'task-888-1a', mode:'stress', scriptName:'synthetic', status:'failed', deviceRuns:[run],
    script:{mode:'stress',steps:[{type:'rs232Query'}],loop:{count:205}} };
  cp.save(root,task);
  const row = (index,failed=true) => {
    const step={id:'read',type:'rs232Query',roundIndex:index,label:'volume readback',status:failed?'failed':'success',
      error:failed?'READBACK_MISMATCH':'',output:failed?'FAIL':'PASS'};
    const tx={targetIndex:0,commandId:'lango-043',expected:'20',actual:'19',status:'pass',caseIndex:1,
      caseStatus:failed?'fail':'pass',tx:'AA02',ack:'AB02',rx:'CC'+index.toString(16).padStart(4,'0')};
    protocol.retain(task,run,step,{transactions:[{...tx,role:'action',commandId:'lango-042',tx:'AA01'}, {...tx,role:'readback'}]});
    run[failed?'failedRounds':'completedRounds']++;
    cp.recordRound(root,task,run,{index,status:step.status,steps:[step],warnings:[]});
    task.stressSummary=cp.summary(task);
  };
  const review = record=>({...protocol.reviewRecord(record),archive:cp.openReview(root,record),isCurrent:()=>true});
  return {root,task,row,review};
}

test('indexed stress review pages beyond the bounded preview, links the same round and preserves confirmed handoff only', t=>{
  const {root,task,row,review}=fixture(t);
  for(let i=1;i<=205;i++) row(i,i>2);
  assert.equal(task.stressSummary.failureGroups[0].count,203);
  assert.equal(task.stressSummary.failureGroups[0].round,3);
  assert.equal(task.stressSummary.failureGroups[0].lastRound,205);
  assert.ok(task.protocolReview.transactions.length<=128);
  const origin=review(task), projected=freezeRunReview(origin);
  const desktop=projected.previewPage({round:205});
  assert.equal(desktop.transactions.length,2);
  assert.equal(projected.locate(desktop.transactions[1].evidenceRef).rx,'CC00CD');
  const mcp=createRunReader(()=>origin);
  const result=mcp.call('test_run_review',{limit:5});
  assert.equal(result.transactionCount,410);assert.equal(result.failureCount,203);
  const end=mcp.call('test_run_review',{reviewRef:result.reviewRef,offset:408,limit:4});
  assert.equal(end.transactions.length,2);assert.equal(end.nextOffset,null);
  const specific=mcp.call('test_run_review',{round:205,reviewRef:result.reviewRef});
  assert.equal(specific.failures[0].transactionRefs[1],desktop.transactions[1].transactionRef);
  assert.equal(mcp.call('evidence_context',{reviewRef:result.reviewRef,evidenceRef:desktop.transactions[1].evidenceRef}).rx,'CC00CD');
  assert.equal(mcp.call('test_run_review',{round:0}).ok,false);
  const safe = projected.forScopes(['protocol']).transaction(desktop.transactions[1].transactionRef);
  assert.equal(safe.rx,null);assert.equal(safe.expected,null);
  assert.equal(projected.locate('e-00000100'+'0'.repeat(16)),null);
  const body=runEvidence(task,origin.archive).text;
  for(const s of ['"totalRounds":205','"roundIndex":3','"occurrences":203','"roundIndex":205','"expected":"20"','"actual":"19"','"ACK":"AB02"','"RX":"CC00CD"']) assert.ok(body.includes(s),s);
  assert.ok(Buffer.byteLength(body)<=256*1024);
  cp.acknowledge(root,task.id,false);
  assert.equal(cp.openReview(root,task).transactionCount,410);
  cp.forgetReview(root,task.id);
  assert.equal(cp.openReview(root,task),null);
});

test('interrupted round restores journal index idempotently; tampering cannot produce a different verdict', t=>{
  const {root,task,row,review}=fixture(t);
  row(1);const dir=path.join(root,task.id), state=path.join(dir,'checkpoint.json');
  const earlier=fs.readFileSync(state);
  row(2);fs.writeFileSync(state,earlier);
  for(let i=0;i<2;i++) {
    const [saved]=cp.recover(root);
    assert.equal(saved.stressSummary.failureGroups[0].count,2);
    assert.equal(review(saved).archive.page({round:2}).transactions[1].rx,'CC0002');
  }
  const file=path.join(dir,cp.JOURNAL);
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replaceAll('CC0002','DD0002'));
  assert.throws(()=>cp.openReview(root,task).page({round:2}),/Modified/);
  assert.equal(cp.openReview(root,{...task,id:'../not-a-run'}),null);
});

test('early failure from an older summary survives a window containing only later successes',()=>{
  const steps=Array.from({length:600},(_,i)=>({status:'success',roundIndex:i+401,output:'PASS'}));
  const evidence=runEvidence({id:'task-100-ab',mode:'stress',status:'failed',deviceRuns:[{deviceId:'RS232 TEST',steps}],
    stressSummary:{totalRounds:1000,successRounds:999,failedRounds:1,failures:[{round:3,error:'OLD_UNIQUE_FAILURE'}]}});
  assert.match(evidence.text,/OLD_UNIQUE_FAILURE/);
  assert.match(evidence.text,/"roundIndex":3/);
  assert.equal((evidence.text.match(/"output":"PASS"/g)||[]).length,2);
});

test('recovery replays a whole durable batch, rebuilds lost index rows and ignores a partial write',t=>{
  const {root,task,row,review}=fixture(t);
  row(1);
  const dir=path.join(root,task.id), state=path.join(dir,'checkpoint.json');
  const snapshot=fs.readFileSync(state), index=path.join(dir,'stress-rounds.idx');
  for(let n=2;n<=32;n++) row(n,n%2===0);
  fs.writeFileSync(state,snapshot);
  fs.unlinkSync(index); // Even the committed prefix of this derived file was lost.
  fs.appendFileSync(path.join(dir,cp.JOURNAL),'{"index":33');
  for(let attempt=0;attempt<2;attempt++){
    const [saved]=cp.recover(root);
    assert.equal(saved.stressSummary.totalRounds,32);
    assert.equal(saved.stressSummary.failedRounds,17);
    assert.equal(saved.stressSummary.failureGroups[0].count,17);
    const archive = review(saved).archive;
    assert.equal(archive.transactionCount,64);
    assert.equal(archive.page({round:32}).transactions[1].rx,'CC0020');
    assert.equal(archive.page({round:33}).transactionCount,0);
  }
});
