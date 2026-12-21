const test=require('node:test');
const assert=require('node:assert/strict');
const {connectors,report,junit,linkStatus}=require('../electron/lib/engineering-connectors.cjs');
const rule={project:'test',revision:'a'.repeat(40),sha256:'b'.repeat(64),build:'003',stationId:'one',stationRevision:1,scriptId:'case',enabled:true};
const event={project:rule.project,revision:rule.revision,sha256:rule.sha256,build:rule.build};
const run={id:'job1',scriptHash:'d'.repeat(64),comparisonContext:{asset:'e'.repeat(64),stationId:'one',revision:1},deviceRuns:[{}]};
const rows=[{index:37,targetIndex:0,steps:[{id:'check',status:'failed',label:'read & compare',error:'password=hidden'}],
  transactions:[{stepId:'check',expected:'20',actual:'17',tx:'AA',rx:'AB'}]}];
test('AC27-1 independent opt-in, stale or unauthorized builds rejected, idempotent enqueue',async()=>{
  const jobs=[];
  const sync=connectors({queue:async q=>{jobs.push(q);return {ok:true,taskId:'t'};},authorized:()=>true});
  for(const e of [{...event,sha256:'bad'},{...event,project:'other'},{...event,revision:'wrong'}])
    await assert.rejects(sync.ingest(e,rule));
  await assert.rejects(sync.ingest(event,{...rule,enabled:false}));
  await Promise.all([sync.ingest(event,rule),sync.ingest(event,rule)]);
  assert.equal(jobs.length,1);
});
test('AC27-2 changed draft invalidates confirmation, timeout queries before retry',async()=>{
  let creates=0,found=null;
  const service=connectors({find:async()=>found,submit:async()=>{creates++;found='QA-1';throw Error('timeout');}});
  const r=report(run,rows,event);
  const draft=service.draft(r,0);
  await assert.rejects(service.confirm({...draft,title:'changed'}));assert.equal(creates,0);
  const approved=service.draft(r,0);
  assert.equal((await service.confirm(approved)).issue,'QA-1');
  assert.equal((await service.confirm(service.draft(r,0))).issue,'QA-1');
  assert.equal(creates,1);
});
test('AC27-2 changing project while checking ONES invalidates the old request before any submission',async()=>{
  let current=true,calls=0;
  const svc=connectors({find:async()=>{current=false;return null;},submit:async()=>{calls++;}});
  const draft=svc.draft(report(run,rows,event),0);
  await assert.rejects(svc.confirm(draft,()=>assert.equal(current,true)));
  assert.equal(calls,0);
});
test('AC27-3 JSON and strict JUnit agree; unknown and target mismatches never pass',()=>{
  const r=report(run,rows,event);
  assert.doesNotMatch(JSON.stringify(r),/hidden/);
  let count=0;
  const parser=require('sax').parser(true);
  parser.onopentag=node=>{if(node.name==='testcase')count++;};
  parser.write(junit(r)).close();
  assert.equal(count,r.cases.length);
  assert.equal(r.cases[0].actual,'17');
  for(const [value,expected] of [['pass','recovered'],['fail','persistent'],['unknown','unknown']])
    assert.equal(linkStatus(r,{...r,cases:[{...r.cases[0],status:value}]}),expected);
  assert.equal(linkStatus(r,{...r,conditions:'other'}),'unknown');
});
