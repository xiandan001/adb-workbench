const test=require('node:test');
const assert=require('node:assert/strict');
const {connectors,report,junit}=require('../electron/lib/engineering-connectors.cjs');
const {dashboard,grantFor}=require('../electron/lib/lab-dashboard.cjs');
const {createStationLeases}=require('../electron/lib/station-leases.cjs');
test('E05 shared serial, manager reconnect, build notification and defect replay',async t=>{
  const grant={organization:'qa',role:'executor',project:'e05',stations:['A'],owner:'qa-1'};
  const desk=dashboard({grants:()=>grant});
  const plan={stationId:'A',stationRevision:1,targetGeneration:'A:1',resources:['port:COM_TEST_ONLY'],
    owner:'qa-1',reason:'QA',shared:true,organization:grant.organization,project:grant.project};
  const q=createStationLeases({inspectDraft:async()=>plan});
  q.setOnline(true,grant);
  const first=q.enqueue({...plan,taskId:'first'});
  const running=q.start(first.taskId,plan);
  assert.equal(running.status,'running');
  const waiting=q.enqueue({...plan,taskId:'second',owner:'qa-2'});
  assert.equal(waiting.status,'queued');
  assert.equal(waiting.blockedBy,plan.owner);
  q.setOnline(false);q.setOnline(true,grant);
  assert.equal(q.snapshot().jobs[0].status,'reconcile');
  assert.equal(q.snapshot().jobs[1].status,'pending-approval');
  q.approve('second');
  assert.equal(q.snapshot().jobs[1].status,'queued');
  assert.equal(q.reconcile(first.taskId,running.fence,'completed').ok,true);
  const rule={organization:grant.organization,project:'e05',scriptId:'test',revision:'a'.repeat(40),sha256:'b'.repeat(64),build:'123',enabled:true,
    stationId:'A',stationRevision:1,approvedBy:'qa-1'};
  const acl=()=>grantFor(grant,'A','executor');
  let created=0;
  const make=()=>connectors({queue:r=>q.queueDraft(r),authorized:acl,find:async()=>created?'TEST-1':null,submit:async()=>{created++;return 'TEST-1';}});
  const r1=await make().ingest(rule,rule);
  const r2=await make().ingest(rule,rule);
  assert.equal(r1.taskId,r2.taskId);
  assert.equal(r1.status,'pending-approval');

  const event={station:'A',id:'first',status:'failed',version:'123',counts:{failed:1},evidence:'eve'};
  await desk.receive('qa-1',event);await desk.receive('qa-1',event);
  assert.equal(desk.view('qa-2',{}).reports.length,1);
  const data=report({id:'first',comparisonContext:{asset:'simulated'},scriptHash:'fixture'},[
    {index:37,targetIndex:0,steps:[{id:'c',label:'step',status:'failed'}]}],rule);
  const issues=make();
  await issues.confirm(issues.draft(data,0));
  await issues.confirm(issues.draft(data,0));
  assert.equal(created,1);
  t.diagnostic(JSON.stringify({jobs:q.snapshot().jobs.map(j=>j.status),reports:desk.view('qa',{}).reports.length,created,counts:data.totals,junit:junit(data)}));
});
