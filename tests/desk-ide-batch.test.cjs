'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash,randomUUID}=require('node:crypto');
const {setTimeout:wait}=require('node:timers/promises');
const {createBuildJobs}=require('../electron/lib/desk-ide-jobs.cjs');
const {createLibrary}=require('../electron/lib/desk-ide-library.cjs');
const {createActivityRegistry}=require('../electron/lib/workbench-activity.cjs');

const items=[
  {variant:'firstRelease',packageName:'com.test'},
  {variant:'otherRelease',signingConfig:'channel',packageName:'com.test'},
  {variant:'third_demoDebug',packageName:'com.test',externalSigning:{alias:'public-name',
    file:'sensitive-file.jks',identity:'sensitive-id',storePassword:'sensitive-store',keyPassword:'sensitive-key'}},
];

async function setup(t,{approve,run,verify,group,basename='latest.apk',trash}={}){
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-batch-'));
  const calls=[],prompts=[],checked=[],events=[];
  const activity=createActivityRegistry({broadcast:event=>events.push(event)});
  const target={root,module:':app',moduleDir:'app',items};
  let active=0,peak=0;
  async function output(task){
    const dir=path.join('app','build','outputs',task.externalSigning?'veylo-signed':'apk');
    const apk=path.join(dir,task.externalSigning?task.variant+'-'+randomUUID()+'.apk':basename);
    await fs.mkdir(path.join(root,dir),{recursive:true});
    const data=Buffer.from(task.variant.repeat(30000));
    await fs.writeFile(path.join(root,apk),data);
    return {apk,packageName:task.packageName,size:data.length,sha256:createHash('sha256').update(data).digest('hex'),
      externalSigning:task.externalSigning,raw:'sensitive-result'};
  }
  const jobs=createBuildJobs({activity,trash,buildGroup:group&&(task=>group(task,output)),approveBuild:async request=>{
    prompts.push(request);
    return approve?approve(request):true;
  },resolve:()=>assert.fail('no device'),adb:()=>assert.fail('no ADB'),build:async task=>{
    active++;peak=Math.max(peak,active);calls.push(task);
    try{return await (run?run(task,output):output(task));}finally{active--;}
  }});
  const begin=(patch={},current=()=>true)=>jobs.beginBatch({...target,...patch},current,async item=>{
    if(item)checked.push(item.variant);
    return verify?.(item);
  });
  const done=async id=>{
    for(let i=0;i<500;i++){
      const job=jobs.get(id);
      if(job.ended)return job;
      await wait(10);
    }
    assert.fail('batch timeout');
  };
  t.after(async()=>{await jobs.close();await fs.rm(root,{recursive:true,force:true,maxRetries:3});});
  return {root,calls,prompts,activity,events,jobs,target,begin,checked,done,peak:()=>peak};
}

test('one approval, serial compile-only builds, verified snapshots, bounded logs and no secrets',async t=>{
  const h=await setup(t,{run:async(task,output)=>{
    for(let n=0;n<140;n++)task.progress({stage:'build',line:task.variant+' '+n,percent:30});
    if(task.externalSigning)task.progress({stage:'build',line:task.externalSigning.keyPassword});
    return output(task);
  }});
  const {job}=await h.begin();
  const revision=job.revision;
  assert.equal(h.calls.length,0);
  assert.equal(h.jobs.busy(),true);
  await assert.rejects(h.begin(),{code:'BUSY'});
  await assert.rejects(h.jobs.begin(h.target),{code:'BUSY'});
  const final=await h.done(job.id);
  assert.equal(final.stage,'completed');
  assert.equal(final.progress,100);
  assert.equal(final.index,2);
  assert.ok(final.revision>revision);
  assert.equal(h.peak(),1);
  assert.equal(h.prompts.length,1);
  assert.deepEqual(h.prompts[0].items,[
    {variant:'firstRelease',signingConfig:''},
    {variant:'otherRelease',signingConfig:'channel'},
    {variant:'third_demoDebug',signingConfig:'',externalAlias:'public-name'},
  ]);
  assert.deepEqual(h.checked,items.map(item=>item.variant));
  assert.equal(h.calls[2].externalSigning.keyPassword,'sensitive-key');
  assert.ok(h.calls.every(call=>call.deploy===false&&!call.deviceId&&!call.adb));
  assert.equal(final.lines.length,100);
  assert.equal(final.lines[0],'third_demoDebug 40');
  assert.equal(new Set(final.items.map(item=>item.result.apk)).size,3);
  for(const row of final.items){
    assert.equal(row.stage,'completed');
    assert.equal(await fs.readFile(path.join(h.root,row.result.apk),'utf8'),row.variant.repeat(30000));
  }
  assert.ok(final.items[2].result.apk.includes('veylo-signed'));
  assert.doesNotMatch(JSON.stringify([final,h.prompts,h.events]),/sensitive|externalSigning/);
  assert.ok(h.events.length<20);
  assert.equal(h.activity.list().items[0].status,'completed');
});

test('equal Gradle basenames survive batch snapshots, folder reveal and individual cleanup',async t=>{
  const basename='MiddleWare5.0 大屏端_mg520Release_v5.2.0 (20261225).apk';
  const shown=[];
  const h=await setup(t,{basename,trash:async file=>{
    assert.equal(file,shown[0]);
    await fs.rename(file,path.join(h.root,'recycled.apk'));
  }});
  const {job}=await h.begin({items:items.slice(0,2)});
  const final=await h.done(job.id);
  assert.equal(final.stage,'completed');
  const copies=final.items.map(row=>path.join(h.root,row.result.apk));
  assert.notEqual(path.dirname(copies[0]),path.dirname(copies[1]));
  const original=path.join(h.root,'app','build','outputs','apk',basename);
  const library=createLibrary({jobs:h.jobs,reveal:file=>shown.push(file)});
  const context={signal:new AbortController().signal,guard:()=>{}};
  for(const [index,file] of copies.entries()){
    assert.equal(path.basename(file),basename);
    assert.notEqual(file,original);
    assert.equal(await fs.readFile(file,'utf8'),items[index].variant.repeat(30000));
    await library({op:'reveal',ids:[job.id+':'+index]},context);
  }
  assert.deepEqual(shown,copies);
  const preview=await h.jobs.manage({op:'preview',kind:'apks',ids:[job.id+':0']},context);
  assert.equal(preview.files,1);
  assert.equal((await h.jobs.manage({op:'apply',token:preview.token},context)).files,1);
  await assert.rejects(fs.stat(copies[0]),{code:'ENOENT'});
  for(const file of [original,copies[1]])assert.equal(await fs.readFile(file,'utf8'),items[1].variant.repeat(30000));
  assert.deepEqual((await library({op:'artifacts'},context)).items.map(row=>row.id),[job.id+':1']);
});

test('ordinary failures and a mismatched artifact do not prevent the remaining channels',async t=>{
  const h=await setup(t,{run:async(task,output)=>{
    if(task.variant==='firstRelease')throw Object.assign(Error('sensitive-message'),{code:'SIGNING'});
    const result=await output(task);
    if(task.variant==='otherRelease')result.sha256='0'.repeat(64);
    return result;
  }});
  const {job}=await h.begin();
  const final=await h.done(job.id);
  assert.equal(final.stage,'failed');
  assert.equal(final.progress,100);
  assert.deepEqual(final.items.map(row=>row.stage),['failed','failed','completed']);
  assert.deepEqual(final.items.map(row=>row.code),['SIGNING','APK',undefined]);
  assert.equal(h.activity.list().items[0].status,'failed');
  assert.deepEqual(await fs.readdir(path.join(h.root,'app','build','outputs','veylo-batch',job.id)),[]);
  assert.doesNotMatch(JSON.stringify([final,h.events]),/sensitive/);
});

test('each variant keeps an isolated scrubbed cause despite long help text or later successes',async t=>{
  const h=await setup(t,{run:async(task,output)=>{
    if(task.variant==='firstRelease'){
      task.progress({stage:'build',line:'e: missing dependency token=hide-this'});
      for(let i=0;i<150;i++)task.progress({stage:'build',line:'help '+i});
      throw Object.assign(Error('sensitive-message'),{code:'BUILD'});
    }
    task.progress({stage:'build',line:task.variant});
    if(task.externalSigning)task.progress({stage:'build',line:'prefix '+task.externalSigning.keyPassword});
    return output(task);
  }});
  const {job}=await h.begin();
  const final=await h.done(job.id);
  assert.equal(final.items[0].lines.length,100);
  assert.match(final.items[0].lines[0],/missing dependency/);
  assert.deepEqual(final.items[1].lines,['otherRelease']);
  assert.deepEqual(final.items[2].lines,['third_demoDebug']);
  assert.doesNotMatch(JSON.stringify(final),/hide-this|sensitive/);
});

test('stale discovery stops the entire queue without losing completed results',async t=>{
  const h=await setup(t,{verify:item=>{
    if(item?.variant==='otherRelease')throw Object.assign(Error(),{code:'STALE'});
  }});
  const {job}=await h.begin();
  const final=await h.done(job.id);
  assert.equal(final.code,'STALE');
  assert.deepEqual(final.items.map(row=>row.stage),['completed','failed','cancelled']);
  assert.equal(final.items[1].code,'STALE');
  assert.ok(final.items[0].result.apk);
  assert.equal(h.calls.length,1);
});

for(const close of [false,true]){
  test((close?'shutdown':'activity cancellation')+' aborts in-flight and future items',async t=>{
    const entered=Promise.withResolvers();
    const h=await setup(t,{run:async(task,output)=>{
      if(task.variant==='firstRelease')return output(task);
      task.progress({stage:'build',percent:60});
      entered.resolve();
      await wait(15000,null,{signal:task.signal});
    }});
    const {job}=await h.begin();
    await entered.promise;
    assert.equal(job.index,1);
    assert.equal(job.progress,53);
    if(close)await h.jobs.close();
    else assert.equal((await h.activity.cancel(job.id)).ok,true);
    const final=await h.done(job.id);
    assert.equal(final.stage,'cancelled');
    assert.deepEqual(final.items.map(row=>row.stage),['completed','cancelled','cancelled']);
    assert.equal(final.items[1].result,undefined);
    assert.equal(h.jobs.busy(),false);
    assert.equal(h.calls.length,2);
    assert.equal(h.jobs.cancel(job.id),false);
    assert.equal(h.activity.list().items[0].status,'cancelled');
  });
}

test('admission checks, declined consent and previous approvals cannot start another batch',async t=>{
  let allowed=false;
  const h=await setup(t,{approve:()=>allowed});
  for(const invalid of [[],[items[0],items[0]],Array.from({length:1025},(_,i)=>({variant:'v'+i}))]){
    await assert.rejects(h.begin({items:invalid}),{code:'INVALID'});
  }
  assert.equal(h.prompts.length,0);
  assert.equal((await h.begin()).cancelled,true);
  assert.equal(h.calls.length,0);
  allowed=true;
  await assert.rejects(h.begin({},()=>false),{code:'STALE'});
  const {job}=await h.begin();
  await h.done(job.id);
  allowed=false;
  assert.equal((await h.begin()).cancelled,true);
  assert.equal(h.calls.length,3);
  assert.equal(h.prompts.length,4);
});

test('a 1024-item queue yields before the first build and can be cancelled immediately',async t=>{
  const h=await setup(t);
  const {job}=await h.begin({items:Array.from({length:1024},(_,i)=>({variant:'v'+i}))});
  assert.equal(h.calls.length,0);
  assert.equal(h.jobs.cancel(job.id),true);
  const final=await h.done(job.id);
  assert.equal(h.calls.length,0);
  assert.ok(final.items.every(row=>row.stage==='cancelled'));
  assert.equal(h.events.length<10,true);
});

test('saved plans queue FIFO, re-check consent before execution and cancel without starting',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const h=await setup(t,{run:async(task,output)=>{
    if(task.variant==='firstRelease'){entered.resolve();await release.promise;}
    return output(task);
  }});
  const first=await h.begin({items:[items[0]]});
  await entered.promise;
  const add=async(variant,verify=async()=>{})=>(await h.jobs.beginBatch({...h.target,
    planId:randomUUID(),planRevision:randomUUID(),items:[{variant}]},()=>true,async()=>{},
  {approved:true,name:variant,verify})).job;
  const second=await add('second');
  const cancelled=await add('cancelled');
  let stale=false;
  const invalid=await add('invalid',async()=>{if(stale)throw Object.assign(Error(),{code:'STALE'});});
  const last=await add('last');
  assert.deepEqual([second,cancelled,invalid,last].map(job=>job.position),[1,2,3,4]);
  assert.equal(h.jobs.cancel(cancelled.id),true);
  assert.equal(cancelled.stage,'cancelled');
  assert.equal(cancelled.items[0].stage,'cancelled');
  assert.equal(last.position,3);
  assert.equal(h.calls.length,1);
  stale=true;
  release.resolve();
  await h.done(last.id);
  assert.deepEqual(h.calls.map(task=>task.variant),['firstRelease','second','last']);
  assert.equal(first.job.stage,'completed');
  assert.equal(invalid.code,'STALE');
  assert.equal(last.position,undefined);
  assert.equal(h.peak(),1);
  assert.equal(h.jobs.busy(),false);
});

test('shutdown cancels all waiting saved plans and the active build before returning',async t=>{
  const entered=Promise.withResolvers();
  const h=await setup(t,{run:async task=>{entered.resolve();await wait(15000,null,{signal:task.signal});}});
  const first=await h.begin();
  await entered.promise;
  const next=await h.jobs.beginBatch({...h.target,planId:randomUUID(),planRevision:randomUUID()},()=>true,async()=>{},
    {approved:true,name:'Next',verify:async()=>{}});
  await h.jobs.close();
  assert.equal(first.job.stage,'cancelled');
  assert.equal(next.job.stage,'cancelled');
  assert.equal(h.calls.length,1);
  assert.equal(h.jobs.canQueue(),false);
});

test('grouped task fallback attributes actual failures and never includes signing overrides',async t=>{
  const grouped=[];
  const h=await setup(t,{group:async({items},output)=>{
    grouped.push(items.map(item=>item.variant));
    if(items[0].variant==='bad')throw Object.assign(Error(),{code:'BUILD'});
    return new Map(items.map(item=>[item.variant,()=>output(item)]));
  },run:async(task,output)=>{
    if(task.variant==='bad'){
      task.progress({stage:'build',line:'e: unresolved dependency'});
      throw Object.assign(Error(),{code:'BUILD'});
    }
    return output(task);
  }});
  const {job}=await h.begin({items:[{variant:'a'},{variant:'b'},items[1],{variant:'bad'},{variant:'good'}]});
  const final=await h.done(job.id);
  assert.deepEqual(grouped,[['a','b'],['bad','good']]);
  assert.deepEqual(h.calls.map(task=>task.variant),['otherRelease','bad','good']);
  assert.equal(final.items[0].grouped,true);
  assert.equal(final.items[3].stage,'failed');
  assert.equal(final.items[3].lines[0],'e: unresolved dependency');
  assert.equal(final.items[4].stage,'completed');
});
