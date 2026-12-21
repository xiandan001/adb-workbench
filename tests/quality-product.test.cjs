'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {fixture}=require('../scripts/bench-stress-review.cjs');
const {identity,matrix,collectProduct,productReport}=require('../electron/lib/quality-product.cjs');
const {productService,selectRetests}=require('../electron/lib/quality-product-service.cjs');
const rules={revision:1,minSamples:1,minRate:95};
const row={taskId:'task-1-abc',scriptId:'test',conditions:'fixed',decision:'block',build:'v2',station:'test-1',device:'a',at:5};
const control={...row,decision:'pass',taskId:'task-2-abc',station:'test-2'};
const report=rows=>productReport({rows,product:'SKU-X',build:'v2',rules});

test('a changed script, input or stress policy cannot silently cover the failed baseline',()=>{
  const base={scriptId:'test',scriptHash:'steps',inputHash:'inputs',stressPolicyHash:'rule',comparisonContext:{stationId:'desk'},
    deviceRuns:[{product:'SKU-X',displayBuild:'v1',hardware:'A',deviceId:'usb',comparisonIdentity:{androidId:'abc'}}]};
  const prior={...row,...identity(base),name:'smoke'};
  for(const field of ['scriptHash','inputHash','stressPolicyHash']){
    const next={...control,...identity({...base,[field]:'edited'}),build:'v2',name:'smoke'};
    const changed=report([prior,next]);
    assert.equal(changed.decision,'review',field);
    assert.deepEqual(changed.missing,['smoke']);
    assert.deepEqual(changed.changes[0].fields,[field]);
    assert.equal(report([prior,{...prior,taskId:'task-3-abc',build:'v2',decision:'pass'}]).decision,'pass');
  }
});
async function temporary(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'quality-product-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return root;
}

test('only verified one-factor controls appear in the retest matrix',()=>{
  const set=[row,control,{...control,taskId:'build',station:'test-1',build:'v1'},
    {...control,taskId:'device',station:'test-1',device:'b'},
    {...control,taskId:'both',station:'test-3',device:'c'},
    {...control,taskId:'other',conditions:'different'}];
  assert.deepEqual(matrix(set)[0].counterparts.map(item=>item.axis),['station','build','device']);
  assert.deepEqual(selectRetests(report(set),row.taskId).map(item=>item.taskId),[row.taskId,control.taskId,'build','device']);
  assert.throws(()=>selectRetests(report(set),control.taskId));
  assert.equal(identity({deviceRuns:[]}),null);
  const mixed=matrix([row,{...control,device:'b'}]);
  assert.equal(mixed[0].counterparts[0].axis,'combined');
});

test('same-product committed rounds, build differences and absent scripts do not hide failures',async t=>{
  const root=await temporary(t);
  const generate=(id,fails,build)=>{
    const record=fixture(root,id,10,fails);
    record.comparisonContext={...record.comparisonContext,stationId:'desk',revision:3,protocolOnly:false};
    Object.assign(record.deviceRuns[0],{product:'SKU-X',hardware:'A1',displayBuild:build,firmwareBuild:build});
    return record;
  };
  const anchor=generate(1,2,'v2'),before=generate(2,0,'v1'),missing=generate(3,0,'v1');
  missing.scriptId='extra';missing.scriptName='missing';
  const result=await collectProduct({root,anchor,rules,records:[anchor,before,missing],detail:value=>value});
  assert.equal(result.decision,'block');
  assert.equal(result.counts.blocked,1);
  assert.deepEqual(result.missing,['missing']);
  assert.equal(result.cells.find(item=>item.taskId===anchor.id).counterparts[0].axis,'build');
  assert.ok(!JSON.stringify(result).includes('a'.repeat(64)));
});

test('the isolated portfolio worker verifies real journals, accepts only matching evidence and restores the local record',async t=>{
  const directory=await temporary(t);
  const {createQualityService}=require('../electron/lib/quality-trends-service.cjs');
  const cp=require('../electron/lib/task-stress-checkpoint.cjs');
  const root=path.join(directory,cp.ROOT);
  const store=require('../electron/lib/task-history-store.cjs').createTaskHistoryStore(directory,cp.atomicJson);
  const run=fixture(root,1,6,0);
  run.comparisonContext={...run.comparisonContext,stationId:'desk-1',revision:2,protocolOnly:false};
  Object.assign(run.deviceRuns[0],{product:'SKU-A',hardware:'H-1',displayBuild:'v1',firmwareBuild:'v1'});
  store.write([run]);
  const owner={mainFrame:{},isDestroyed:()=>false};
  const service=createQualityService({directory,root});
  await service.save({...rules,minSamples:2});
  const args={taskId:run.id,action:'load'};
  const {report,token}=await service.portfolio(args,owner);
  assert.equal(report.decision,'pass');
  const approval={...args,token,action:'accept',role:'engineering'};
  await assert.rejects(service.portfolio(approval,{...owner}));
  await service.portfolio(approval,owner);
  const next=createQualityService({directory,root});
  const restored=await next.portfolio(args,owner);
  assert.deepEqual(restored.review.signed,['engineering']);
  await next.save({...rules,revision:2,minSamples:20});
  await assert.rejects(next.portfolio({...approval,token:restored.token,role:'qa'},owner));
});

test('per-role acknowledgements are local, ordered, revokeable and invalidated by changed evidence',async t=>{
  const directory=await temporary(t);
  let value=report([control]);
  const create=()=>productService({directory,read:async()=>value});
  const owner={mainFrame:{},isDestroyed:()=>false};
  let service=create();
  const ask=(action,token,role)=>service({taskId:row.taskId,action,token,role},owner);
  const first=await ask('load');
  await assert.rejects(ask('accept',first.token,'release'));
  let state=first;
  for(const role of ['engineering','qa','release'])state=await ask('accept',state.token,role);
  assert.equal(state.review.settled,true);
  service=create();
  state=await ask('load');
  assert.equal(state.review.settled,true);
  state=await ask('return',state.token,'release');
  assert.equal(state.review.signed.length,0);
  value=report([row,control]);
  await assert.rejects(ask('accept',state.token,'engineering'));
  state=await ask('load');
  assert.equal(state.review.history.length,0);
  await assert.rejects(ask('accept',state.token,'engineering'));
});

test('retests can only target historical comparisons and prevent concurrent reuse of a device',async t=>{
  const directory=await temporary(t);
  const calls=[];
  const controls=[control,{...control,taskId:'device',station:'test-1',device:'b'}];
  const request=productService({directory,read:async()=>report([row,...controls]),
    run:async item=>{calls.push(item.taskId);return {taskId:'new'};}});
  const owner={mainFrame:{},isDestroyed:()=>false};
  const {token}=await request({taskId:row.taskId,action:'load'},owner);
  const args={token,taskId:row.taskId,action:'retest',sourceId:row.taskId};
  await assert.rejects(request({...args,sourceId:'unrelated'},owner));
  const {trials}=await request(args,owner);
  assert.deepEqual(calls,[row.taskId,'device']);
  assert.equal(trials.filter(item=>item.started).length,2);
  await assert.rejects(request(args,owner));
});

test('replacement is explicit, scoped to the changed evidence, and cannot override missing or failed tests',async t=>{
  const directory=await temporary(t);
  const prior={...row,name:'smoke',build:'v1',conditions:'old'},next={...control,name:'smoke'};
  const owner={mainFrame:{},isDestroyed:()=>false};
  let value=report([prior,next]);
  const create=()=>productService({directory,read:async()=>value});
  let service=create();
  const load=()=>service({action:'load',taskId:next.taskId},owner);
  const replace=(token,options={})=>service({action:'replace',token,taskId:next.taskId,role:'qa',
    sourceId:prior.taskId,targetId:next.taskId,reason:'Retired hardware path',...options},owner);
  const {token}=await load();
  assert.equal(value.decision,'review');
  await assert.rejects(service({action:'accept',token,taskId:next.taskId,role:'engineering'},owner));
  for(const args of [{reason:'  '},{reason:'a'.repeat(301)},{targetId:prior.taskId},{role:'release'}])
    await assert.rejects(replace(token,args));
  const applied=await replace(token);
  assert.equal(applied.report.decision,'pass');
  assert.deepEqual(applied.report.missing,[]);
  assert.deepEqual(applied.review.signed,[]);
  await assert.rejects(replace(applied.token));
  service=create();
  const restored=await load();
  assert.equal(restored.report.changes[0].reason,'Retired hardware path');
  assert.equal(restored.report.cells.find(c=>c.taskId===prior.taskId).decision,'block');
  value=report([prior,next,{...prior,scriptId:'b',conditions:'other',name:'missing',taskId:'task-12-b'}]);
  const incomplete=await replace((await load()).token);
  assert.equal(incomplete.report.decision,'review');
  assert.deepEqual(incomplete.report.missing,['missing']);
  value=report([prior,{...next,decision:'block'}]);
  await assert.rejects(replace((await load()).token));
  value=report([prior,{...next,conditions:'newer'}]);
  assert.equal((await load()).report.decision,'review');
});
