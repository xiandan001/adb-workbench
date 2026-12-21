const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:wait}=require('node:timers/promises');
const {createHash}=require('node:crypto');
const {createIde}=require('../electron/lib/desk-ide.cjs');
const {createActivityRegistry}=require('../electron/lib/workbench-activity.cjs');

async function session(t){
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-journey-'));
  const root=path.join(dir,'project');
  await fs.mkdir(path.join(root,'app'),{recursive:true});
  const variants=['aDebug','bDebug','cDebug'].map(name=>({name,packageName:'com.test'}));
  const items=variants.map(({name,packageName})=>({variant:name,packageName,signingConfig:''}));
  let failing=['aDebug','cDebug'],ide;
  const calls=[];
  let picked=root;
  const open=()=>createIde({settings:path.join(dir,'ide.json'),choose:async()=>picked,
    discovery:{discoverEditors:async()=>({}),inspectProject:async()=>({name:'Demo',wrapper:true,modules:[{path:':app',dir:'app',variants}]})},
    activity:createActivityRegistry(),approveBuild:async()=>true,
    build:async input=>{
      calls.push(input.variant);
      assert.equal(input.deploy,false);
      input.progress({stage:'build',line:'diagnostic '+input.variant,percent:30});
      if(failing.includes(input.variant))throw Object.assign(Error('BUILD'),{code:'BUILD'});
      const apk=path.join('app','same.apk');
      await fs.writeFile(path.join(root,apk),input.variant);
      return {apk,sha256:createHash('sha256').update(input.variant).digest('hex'),size:input.variant.length,packageName:'com.test'};
    }});
  const run=(action,extra={})=>ide({action,module:':app',root,...extra});
  const done=async({job})=>{
    for(let n=0;n<200;n++){
      const {job:current}=await run('job',{id:job.id});
      if(current?.ended)return current;
      await wait(15);
    }
    assert.fail('timeout');
  };
  ide=open();
  t.after(async()=>{await ide.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:3});});
  await run('project',{inspect:true});
  const restart=async()=>{await ide.close();ide=open();await run('workspace');};
  return {dir,root,items,run,done,calls,restart,pick:value=>{picked=value;},succeed:()=>{failing=[];}};
}

test('P0: exact workspace id, bounded per-channel diagnostics, failed-only replay across restart',async t=>{
  const f=await session(t);
  const first=await f.done(await f.run('buildBatch',{items:f.items}));
  for(let n=0;n<5;n++)await f.done(await f.run('buildBatch',{items:[f.items[1]]}));
  await f.restart();
  assert.equal((await f.run('history')).history.length,6);
  const {job}=await f.run('workspace',{buildId:first.id});
  assert.equal(job.id,first.id);
  const missing=await f.run('workspace',{buildId:'unknown'});
  assert.equal(missing.missing,true);assert.equal(missing.job,null);
  for(const row of job.items){
    assert(row.lines.some(line=>line.includes(row.variant)));
    assert(!row.lines.some(line=>job.items.some(other=>other!==row&&line.includes(other.variant))));
  }
  f.succeed();f.calls.length=0;
  await f.done(await f.run('retry',{id:job.id,variant:'cDebug'}));
  assert.deepEqual(f.calls,['cDebug']);
  f.calls.length=0;
  await f.done(await f.run('retry',{id:job.id}));
  assert.deepEqual(f.calls,['aDebug','cDebug']);
  await assert.rejects(f.run('retry',{id:job.id,variant:'bDebug'}),{code:'VARIANT'});
});

test('dynamic Gradle inputs report a specific reason without granting approval',async t=>{
  const f=await session(t);
  const {buildFingerprint}=require('../electron/lib/desk-ide-inputs.cjs');
  for(const [script,expected] of [['apply from: generatedFile','DYNAMIC'],['includeBuild("other")','COMPOSITE']]){
    await fs.writeFile(path.join(f.root,'app','build.gradle'),script);
    let reason;
    assert.equal(await buildFingerprint(f.root,'app',undefined,value=>{reason=value;}),null);
    assert.equal(reason,expected);
  }
});


test('IDE: project switch keeps separate editors and plans, restores last project after restart',async t=>{
  const f=await session(t);
  await f.run('preferEditor',{editor:'studio'});
  const {plan}=await f.run('savePlan',{name:'release',items:f.items});
  const other=path.join(f.dir,'other');
  await fs.mkdir(path.join(other,'app'),{recursive:true});
  f.pick(other);
  await f.run('project',{inspect:true});
  await f.run('preferEditor',{root:other,editor:'code'});
  assert.deepEqual((await f.run('plans',{root:other})).plans,[]);
  await f.run('savePlan',{root:other,name:'release',items:f.items.slice(0,1)});
  await f.restart();
  const info=await f.run('overview');
  assert.equal(info.root,other);
  assert.equal(info.rows.length,2);
  assert.equal(info.projects[0].editor,'code');
  const changed=await f.run('selectProject');
  assert.equal(changed.root,f.root);
  assert.equal(changed.projects[0].editor,'studio');
  assert.equal((await f.run('plans')).plans[0].id,plan.id);
});
