const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const os=require('node:os');
const {createIde}=require('../electron/lib/desk-ide.cjs');
const {createActivityRegistry}=require('../electron/lib/workbench-activity.cjs');
const {setTimeout:wait}=require('node:timers/promises');

async function fixture(t){
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'workbench-ide-test-'));
  const ref={id:'qa',transport:'adb',generation:1,transportId:'3',serverSession:'test'};
  const activity=createActivityRegistry();
  let calls=0,approvals=0,allow=true;
  const handle=createIde({
    settings:path.join(root,'settings.json'),activity,choose:async()=>root,
    discovery:{discoverEditors:async()=>({}),inspectProject:async()=>({wrapper:true,modules:[
      {dir:'app',path:':app',signingConfigs:['alpha','beta'],
        variants:[{name:'debug',buildType:'debug',flavor:'',packageName:'com.test'}]}]})},
    resolve:(id,opts)=>{
      assert.equal(id,'qa');
      if(opts)assert.equal(opts.deviceRef,ref);
      return ref;
    },
    adb:async args=>{
      const version=calls+1;
      const stdout=args.includes('getprop')?'34':args.includes('dumpsys')?
        'Package [com.test]\n  flags=[ DEBUGGABLE ]\n  versionName='+version:args.includes('pidof')?'23':'';
      return {ok:true,stdout};
    },
    approveBuild:async()=>{approvals++;return allow;},
    build:async opts=>{
      assert.equal(opts.moduleDir,'app');
      calls++;
      for(let i=0;i<160;i++)opts.progress({stage:'build',line:'Task '+i,percent:30});
      await wait(50,null,{signal:opts.signal});
      return {packageName:'com.test',apk:'app.apk',size:8192,signingConfig:opts.signingConfig};
    },
  });
  t.after(async()=>{await handle.close();await fs.rm(root,{recursive:true,force:true});});
  await handle({action:'project',inspect:true});
  const request={action:'build',root,module:':app',variant:'debug',packageName:'com.test',deviceId:'qa',deploy:true};
  const done=async id=>{
    for(let n=0;n<100;n++){
      const {job}=await handle({action:'job',id});
      if(job.ended)return job;
      await wait(10);
    }
    assert.fail('job timeout');
  };
  return {handle,ref,request,done,activity,counts:()=>[calls,approvals],deny:()=>{allow=false;}};
}

test('IDE jobs survive panel close and carry verified deployment comparisons to background activity',async t=>{
  const {handle,request,done,activity,counts,ref}=await fixture(t);
  const {job}=await handle(request);
  const [item]=activity.list().items;
  assert.equal(item.target.page,'ide');
  assert.equal(item.target.id,job.id);
  await handle({action:'cancel'});
  await assert.rejects(handle(request),{code:'BUSY'});
  const {job:resumed}=await handle({action:'workspace',buildId:job.id});
  assert.equal(resumed.id,job.id);
  const final=await done(job.id);
  assert.equal(final.stage,'completed');
  assert.equal(final.result.previous.version,'1');assert.equal(final.result.current.version,'2');
  assert.equal(final.lines.length,100);assert.equal(final.lines.at(-1),'Task 159');
  await done((await handle(request)).job.id);
  assert.deepEqual(counts(),[2,1]);
  ref.generation++;
  await done((await handle(request)).job.id);
  assert.deepEqual(counts(),[3,2]);
});

test('unauthorized, stale and forged build attempts are blocked before Gradle starts',async t=>{
  const {handle,request,deny,counts}=await fixture(t);
  for(const patch of [{root:'other'},{module:':notApp'},{variant:'other'},{packageName:'com.other'}]){
    await assert.rejects(handle({...request,...patch}),e=>['PROJECT','VARIANT'].includes(e.code));
  }
  deny();assert.equal((await handle(request)).cancelled,true);
  assert.deepEqual(counts(),[0,1]);
});

test('cancelling in background reports termination, with no stale result attached',async t=>{
  const {handle,request,activity,done}=await fixture(t);
  const {job}=await handle({...request,deploy:false});
  assert.equal((await activity.cancel(job.id)).ok,true);
  const final=await done(job.id);
  assert.equal(final.stage,'cancelled');
  assert.equal(final.result,undefined);
  assert.equal(activity.list().items[0].status,'cancelled');
});

test('only declared signatures may override a build and each switch needs its own approval',async t=>{
  const {handle,request,done,counts}=await fixture(t);
  for (const signingConfig of ['unknown','../alpha',true,{}]) {
    await assert.rejects(handle({...request,signingConfig}),{code:'SIGNING'});
  }
  assert.deepEqual(counts(),[0,0]);
  for (const signingConfig of ['', 'beta', 'beta', 'alpha', undefined]) {
    const {job}=await handle({...request,signingConfig});
    const final=await done(job.id);
    assert.equal(final.stage,'completed');
    assert.equal(final.result.signingConfig,signingConfig||'');
    assert.equal(final.signingConfig,signingConfig||'');
  }
  assert.deepEqual(counts(),[5,4]);
});

test('batch validation rejects the entire plan before approval, never accepting deployment or forged selectors',async t=>{
  const {handle,request,counts,deny}=await fixture(t);
  const {root,module,variant,packageName}=request;
  const row={variant,packageName};
  const batch={action:'buildBatch',root,module,items:[row]};
  for(const item of [
    {items:[]},{deploy:true},{deviceId:'qa'},{items:[row,row]},
    {items:[{...row,deploy:true}]},{items:[{...row,module:':other'}]},
    {items:[row,{variant:'notListed',packageName}]},{items:[{...row,packageName:'com.wrong'}]},
    {items:[{...row,signingConfig:'missing'}]},
    {items:[{...row,signingConfig:'alpha',externalSigning:{token:'not-issued'}}]},
    {items:[{...row,externalSigning:{token:'not-issued'}}]},
  ])await assert.rejects(handle({...batch,...item}),e=>['INVALID','VARIANT','SIGNING','EXTERNAL_CHANGED'].includes(e.code));
  assert.deepEqual(counts(),[0,0]);
  deny();
  assert.equal((await handle(batch)).cancelled,true);
  assert.deepEqual(counts(),[0,1]);
});
