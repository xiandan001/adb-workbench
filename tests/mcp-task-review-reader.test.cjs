const test = require('node:test');
const assert = require('node:assert/strict');
const {createRunReader} = require('../electron/lib/mcp-task-review.cjs');

function fixture() {
  let now=0, latest=1;
  const records=[0,1].map(i=>({id:'task-100-'+i, mode:'stress',status:'failed',targets:[{targetIndex:0,label:'fixture-'+i}],
    summary:{totalRounds:2,failedRounds:1},failures:[{targetIndex:0,round:1,stepId:'read',status:'failed'}],
    transactions:[{targetIndex:0,round:1,stepId:'read',status:'fail',role:'command',medium:'rs232',commandId:'lango-005',
      expected:'0..2',actual:'127',tx:'FE03',rx:'FE7F'}]}));
  const current=new Set(records);
  const reader=createRunReader(id=>{
    const r=id===undefined?records[latest]:records.find(x=>x.id===id);
    return current.has(r) ? {...r,isCurrent:()=>current.has(r)} : null;
  },()=>now);
  return {reader,records,current,select:i=>{latest=i;},expire:()=>{now+=900001;}};
}
test('review without pairing defaults to latest, supports specified saved runs and stable pinned evidence',()=>{
  const f=fixture(),ask=f.reader.call;
  const latest=ask('test_run_review',{}), chosen=ask('test_run_review',{taskId:f.records[0].id});
  assert.equal(latest.runId,f.records[1].id);assert.equal(chosen.runId,f.records[0].id);
  f.select(0);assert.equal(ask('test_run_review',{}).reviewRef,chosen.reviewRef);
  const t=latest.failures[0].transactionRefs[0], detail=ask('protocol_transaction_review',{reviewRef:latest.reviewRef,transactionRef:t});
  assert.equal(detail.rx,'FE7F');assert.equal(detail.expected,'0..2');
  assert.equal(ask('evidence_context',{reviewRef:latest.reviewRef,evidenceRef:detail.evidenceRef}).records.at(-1).kind,'rx');
  assert.equal(ask('protocol_transaction_review',{reviewRef:chosen.reviewRef,transactionRef:t}).code,'REVIEW_REFERENCE_NOT_FOUND');
  assert.equal(ask('test_run_review',{reviewRef:latest.reviewRef,taskId:chosen.runId}).code,'REVIEW_RUN_MISMATCH');
  f.current.delete(f.records[1]);
  assert.equal(ask('test_run_review',{reviewRef:latest.reviewRef}).code,'REVIEW_REFERENCE_EXPIRED');
  f.expire();assert.equal(ask('test_run_review',{reviewRef:chosen.reviewRef}).code,'REVIEW_REFERENCE_EXPIRED');
});
test('only bounded saved-record selectors are accepted; invalid input never reaches the data loader',()=>{
  let calls=0; const reader=createRunReader(()=>{calls++;throw Error('private local error');});
  for(const args of [[],null,{taskId:'../elsewhere'},{path:'C:/private'},{offset:1},{limit:51},{limit:1.5},{run:true}]) {
    assert.deepEqual(reader.call('test_run_review',args),{ok:false,code:'REVIEW_INVALID_ARGUMENT'});
  }
  assert.deepEqual(reader.call('evidence_context',{evidenceRef:'bogus'}),{ok:false,code:'REVIEW_INVALID_ARGUMENT'});
  assert.equal(calls,0);assert.deepEqual(reader.call('test_run_review',{}),{ok:false,code:'REVIEW_DATA_UNAVAILABLE'});
});
