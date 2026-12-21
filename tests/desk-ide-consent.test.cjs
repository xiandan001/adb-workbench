const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {setTimeout:wait}=require('node:timers/promises');
const {createIde}=require('../electron/lib/desk-ide.cjs');
const {createActivityRegistry}=require('../electron/lib/workbench-activity.cjs');

async function setup(t,beforeBuild){
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'plan-approval-'));
  const root=path.join(dir,'demo');
  await fs.mkdir(path.join(root,'app'),{recursive:true});
  const script=path.join(root,'app','build.gradle');
  await fs.writeFile(script,"apply from: '../channels.gradle'");
  const channels=path.join(root,'channels.gradle');
  await fs.writeFile(channels,'// initial');
  const rows=['demoDebug','demoRelease'].map(variant=>({variant,packageName:'com.demo',signingConfig:''}));
  const calls=[],questions=[],shown=[];
  let confirm=async()=>true;
  const ide=createIde({
    settings:path.join(dir,'settings.json'),choose:async()=>root,activity:createActivityRegistry(),reveal:file=>shown.push(file),
    discovery:{discoverEditors:async()=>({}),inspectProject:async()=>({wrapper:true,modules:[{
      path:':app',dir:'app',signingConfigs:['alt'],variants:rows.map(r=>({name:r.variant,packageName:r.packageName})),
    }]})},
    approveBuild:async request=>{questions.push(request);return confirm();},
    build:async target=>{
      calls.push(target.variant);
      await beforeBuild?.(target);
      const apk=path.join('app','build','test.apk');
      await fs.mkdir(path.dirname(path.join(root,apk)),{recursive:true});
      await fs.writeFile(path.join(root,apk),target.variant);
      return {apk,size:target.variant.length,sha256:createHash('sha256').update(target.variant).digest('hex')};
    },
  });
  t.after(async()=>{await ide.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:3});});
  await ide({action:'project',inspect:true});
  const request=(action,data)=>ide({action,root,module:':app',...data});
  const save=async(items=rows,plan)=> (await request('savePlan',{items,name:'Releases',
    ...(plan&&{id:plan.id,revision:plan.revision})})).plan;
  const build=async(plan,items=rows)=>{
    const result=await request('buildBatch',{items,planId:plan?.id,planRevision:plan?.revision});
    if(result.cancelled)return false;
    for(let i=0;i<200;i++){
      const {job}=await request('job',{id:result.job.id});
      if(job.ended){assert.equal(job.stage,'completed');return true;}
      await wait(10);
    }
    assert.fail('timed out');
  };
  const done=async id=>{
    for(let i=0;i<300;i++){
      const {job}=await request('job',{id});
      if(job.ended)return job;
      await wait(10);
    }
    assert.fail('job timeout');
  };
  return {request,done,shown,save,build,channels,root,calls,questions,rows,answer:fn=>{confirm=fn;}};
}

test('only an unchanged saved batch reuses consent, not ad-hoc edits, old revisions or new signers',async t=>{
  const f=await setup(t);
  const original=await f.save();
  f.answer(async()=>false);
  assert.equal(await f.build(original),false);
  assert.equal(f.calls.length,0);
  f.answer(async()=>true);
  assert.equal(await f.build(original),true);
  assert.equal(f.questions.length,2);
  f.answer(async()=>false);
  await fs.writeFile(path.join(f.root,'app','MainActivity.kt'),'// normal source change');
  assert.equal(await f.build(original),true);
  const unchanged=await f.save(f.rows,original);
  assert.notEqual(original.revision,unchanged.revision);
  assert.equal(await f.build(unchanged),true);
  assert.equal(f.questions.length,2);
  await assert.rejects(f.build(original),{code:'PLAN_STALE'});
  assert.equal(await f.build(null),false);
  assert.equal(await f.build(unchanged,[f.rows[0]]),false);
  const altered=[f.rows[0],{...f.rows[1],signingConfig:'alt'}];
  assert.equal(await f.build(unchanged,altered),false);
  assert.equal(await f.build(unchanged),true);
  assert.equal(f.questions.length,5);
  const changed=await f.save(altered,unchanged);
  assert.equal(await f.build(changed,altered),false);
  assert.equal(f.questions.length,6);
  assert.equal(f.calls.length,8);
});

test('applied scripts invalidate approval, including changes while the dialog is open',async t=>{
  const f=await setup(t);
  const plan=await f.save();
  f.answer(async()=>{await fs.writeFile(f.channels,'// changed during confirmation');return true;});
  await assert.rejects(f.build(plan),{code:'STALE'});
  assert.equal(f.calls.length,0);
  f.answer(async()=>true);
  assert.equal(await f.build(plan),true);
  assert.equal(await f.build(plan),true);
  assert.equal(f.questions.length,2);
  await fs.writeFile(f.channels,'// another change');
  f.answer(async()=>false);
  assert.equal(await f.build(plan),false);
  assert.equal(f.questions.length,3);
  assert.equal(f.calls.length,4);
});

test('a trusted failed variant may queue, while a renderer-provided subset cannot impersonate a retry',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  let calls=0;
  const f=await setup(t,async()=>{
    calls++;
    if(calls===2)throw Error();
    if(calls===3){entered.resolve();await release.promise;}
  });
  const plan=await f.save();
  const initial=await f.request('runPlan',plan);
  const failed=await f.done(initial.job.id);
  assert.equal(failed.stage,'failed');
  const active=await f.request('runPlan',plan);
  await entered.promise;
  try{
    await assert.rejects(f.request('buildBatch',{items:[f.rows[1]],planId:plan.id,planRevision:plan.revision,
      retry:true,retryJob:failed}),{code:'BUSY'});
    const retry=await f.request('retry',{id:failed.id,variant:f.rows[1].variant});
    assert.equal(retry.job.stage,'queued');
    assert.equal(retry.job.position,1);
    assert.equal(f.calls.length,3);
    release.resolve();
    assert.equal((await f.done(active.job.id)).stage,'completed');
    assert.equal((await f.done(retry.job.id)).stage,'completed');
    assert.equal(f.questions.length,1);
    assert.deepEqual(f.calls,['demoDebug','demoRelease','demoDebug','demoRelease','demoRelease']);
  }finally{release.resolve();}
});

test('history reveal rechecks the snapshot digest, link count and size before opening',async t=>{
  const f=await setup(t);
  const plan=await f.save();
  const started=await f.request('runPlan',plan);
  const job=await f.done(started.job.id);
  const row=job.items[0],file=path.join(f.root,row.result.apk);
  const reveal=()=>f.request('reveal',{id:job.id,variant:row.variant,apk:'fake.apk'});
  await reveal();
  assert.deepEqual(f.shown,[file]);
  await fs.writeFile(file,'x'.repeat(row.result.size));
  await assert.rejects(reveal(),{code:'APK_CHANGED'});
  await fs.writeFile(file,row.variant);
  await fs.link(file,path.join(f.root,'other.apk'));
  await assert.rejects(reveal(),{code:'APK_CHANGED'});
  assert.deepEqual(f.shown,[file]);
});
