'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash,randomUUID}=require('node:crypto');
const {setTimeout:wait}=require('node:timers/promises');
const {createIde}=require('../electron/lib/desk-ide.cjs');
const {createActivityRegistry}=require('../electron/lib/workbench-activity.cjs');

const reference=({id,revision})=>({id,revision});
const batchRef=({id,revision})=>({planId:id,planRevision:revision});

async function fixture(t,{onPull,beforeBuild}={}){
  const parent=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(parent,'ide-auto-pull-'));
  const root=path.join(dir,'project');
  await fs.mkdir(path.join(root,'app'),{recursive:true});
  await fs.writeFile(path.join(root,'app','build.gradle'),'// fixture');
  const variants=['aDebug','bRelease'];
  const items=variants.map(variant=>({variant,packageName:'com.demo',signingConfig:''}));
  const events=[];
  const open=()=>createIde({
    settings:path.join(dir,'settings.json'),choose:async()=>root,activity:createActivityRegistry(),
    discovery:{discoverEditors:async()=>({}),inspectProject:async()=>({wrapper:true,modules:[{
      path:':app',dir:'app',variants:variants.map(name=>({name,packageName:'com.demo'})),
    }]})},
    autoPull:async({root:project,guard,approveCleanup})=>{
      assert.equal(project,root);
      await guard();
      events.push('pull');
      const result=await onPull?.(variants,approveCleanup);
      if(result?.cancelled)return result;
      return {branch:'main',from:'a',to:'b'};
    },
    approveCleanup:async()=>false,
    approveBuild:async()=>true,
    build:async({variant})=>{
      events.push(variant);
      await beforeBuild?.();
      const apk=path.join('app',variant+'.apk');
      await fs.writeFile(path.join(root,apk),variant);
      return {apk,size:variant.length,sha256:createHash('sha256').update(variant).digest('hex')};
    },
  });
  let ide=open();
  t.after(async()=>{
    await ide.close();
    assert.equal(path.dirname(await fs.realpath(dir)),parent);
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  const request=(action,data)=>ide({action,root,module:':app',...data});
  await request('project',{inspect:true});
  const restart=async()=>{await ide.close();ide=open();await request('workspace');};
  const save=async(opts={})=>(await request('savePlan',{name:'release',items,...opts})).plan;
  const batch=(opts={})=>request('buildBatch',{items,...opts});
  const run=plan=>request('runPlan',reference(plan));
  async function finish(started){
    const {job}=await started;
    assert.ok(job);
    for(let i=0;i<400;i++){
      const {job:latest}=await request('job',{id:job.id});
      if(latest.ended){
        assert.equal(latest.stage,'completed');
        return;
      }
      await wait(10);
    }
    assert.fail('batch timeout');
  }
  return {events,request,restart,save,batch,run,finish};
}

test('automatic pulls are opt-in both for saved plans and for ad-hoc batches',async t=>{
  const h=await fixture(t);
  const plan=await h.save();
  assert.equal(plan.autoPull,false);
  await h.finish(h.run(plan));
  await h.finish(h.batch());
  assert.deepEqual(h.events,['aDebug','bRelease','aDebug','bRelease']);
});

test('a saved auto-pull setting survives restart and pulls once before either channel builds',async t=>{
  const h=await fixture(t);
  const plan=await h.save({autoPull:true});
  await h.restart();
  assert.equal((await h.request('loadPlan',reference(plan))).plan.autoPull,true);
  assert.deepEqual(h.events,[]);
  await h.finish(h.run(plan));
  await h.finish(h.batch(batchRef(plan)));
  assert.deepEqual(h.events,['pull','aDebug','bRelease','pull','aDebug','bRelease']);
});

test('an explicit batch choice overrides the saved setting for this run only',async t=>{
  const h=await fixture(t);
  const plan=await h.save({autoPull:true});
  await h.finish(h.batch({...batchRef(plan),autoPull:false}));
  assert.deepEqual(h.events,['aDebug','bRelease']);
  assert.equal((await h.request('loadPlan',reference(plan))).plan.autoPull,true);
  await h.finish(h.batch({autoPull:true}));
  const manual=await h.save({name:'manual',autoPull:false});
  await h.finish(h.batch({...batchRef(manual),autoPull:true}));
  assert.equal((await h.request('loadPlan',reference(manual))).plan.autoPull,false);
  assert.deepEqual(h.events,['aDebug','bRelease','pull','aDebug','bRelease','pull','aDebug','bRelease']);
});

test('declining cleanup cancels the whole saved or ad-hoc batch before Gradle',async t=>{
  const h=await fixture(t,{onPull:async(_,approveCleanup)=>({cancelled:!await approveCleanup()})});
  const plan=await h.save({autoPull:true});
  assert.equal((await h.run(plan)).cancelled,true);
  assert.equal((await h.batch({autoPull:true})).cancelled,true);
  assert.deepEqual(h.events,['pull','pull']);
  assert.deepEqual((await h.request('history')).history,[]);
});

test('failed pulls propagate the Git error and never start a batch',async t=>{
  const h=await fixture(t,{onPull:()=>{throw Object.assign(Error('offline'),{code:'GIT_REMOTE'});}});
  const plan=await h.save({autoPull:true});
  await assert.rejects(h.run(plan),{code:'GIT_REMOTE'});
  assert.deepEqual(h.events,['pull']);
  assert.deepEqual((await h.request('history')).history,[]);
});

test('all channels are rediscovered after pulling before even the first valid one is compiled',async t=>{
  const h=await fixture(t,{onPull:variants=>variants.pop()});
  const plan=await h.save({autoPull:true});
  await assert.rejects(h.run(plan),error=>['VARIANT','STALE'].includes(error.code));
  assert.deepEqual(h.events,['pull']);
  assert.deepEqual((await h.request('history')).history,[]);
});

test('unknown and superseded plan references cannot cause an automatic pull',async t=>{
  const h=await fixture(t);
  const old=await h.save({autoPull:true});
  const current=await h.save({...reference(old),autoPull:true});
  assert.notEqual(current.revision,old.revision);
  for(const stale of [old,{id:randomUUID(),revision:current.revision}]){
    await assert.rejects(h.run(stale),{code:'PLAN_STALE'});
    await assert.rejects(h.batch({...batchRef(stale),autoPull:true}),{code:'PLAN_STALE'});
  }
  assert.deepEqual(h.events,[]);
});

test('an auto-pull batch cannot update sources during another active build',async t=>{
  const blocked=Promise.withResolvers();
  const h=await fixture(t,{beforeBuild:()=>blocked.promise});
  const plan=await h.save({autoPull:true});
  const active=await h.batch();
  try{
    assert.ok(active.job&&!active.job.ended);
    await assert.rejects(h.run(plan),{code:'BUSY'});
    await assert.rejects(h.batch({autoPull:true}),{code:'BUSY'});
    assert.ok(!h.events.includes('pull'));
  }finally{blocked.resolve();}
  await h.finish(active);
  assert.deepEqual(h.events,['aDebug','bRelease']);
});
