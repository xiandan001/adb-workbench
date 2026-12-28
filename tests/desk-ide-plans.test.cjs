const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createIde}=require('../electron/lib/desk-ide.cjs');

async function setup(t){
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'plans-integration-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,'project'),settings=path.join(dir,'settings.json');
  const file=path.join(dir,'qa.jks');
  await fs.mkdir(root);await fs.writeFile(file,'fixture');
  const module={path:':app',dir:'app',signingConfigs:['qa'],variants:
    ['aDebug','bDebug','cRelease','dRelease'].map(name=>({name,packageName:'app.example'}))};
  const scope={module:module.path,root};
  let inspected=0,verified=0;
  const open=()=>createIde({
    settings,choose:async()=>root,chooseKeystore:async()=>file,
    keystore:{
      inspectKeystore:async()=>{inspected++;return {identity:'qa-id',storeType:'JKS',
        aliases:[{alias:'first',fingerprint:'a'.repeat(64)},{alias:'second',fingerprint:'b'.repeat(64)}]};},
      verifyKeystore:async()=>{verified++;return await fs.readFile(file,'utf8')==='fixture';},
    },
    discovery:{discoverEditors:async()=>({}),inspectProject:async()=>({wrapper:true,modules:[module]})},
    approveBuild:async()=>assert.fail('must not build while loading a plan'),
  });
  const app=open();
  await app({action:'project',inspect:true});
  const {keystore:{token}}=await app({action:'keyFile'});
  await app({action:'keyAliases',token,storePassword:'fixture-only'});
  const items=module.variants.map(({name,packageName},i)=>({variant:name,packageName,
    signingConfig:i===1?'qa':'',...(i>=2&&{externalSigning:{token,alias:'second',distinct:true}})}));
  const {plan}=await app({...scope,action:'savePlan',name:'release',items});
  await app.close();
  const restarted=open();
  t.after(()=>restarted.close());
  await restarted({action:'workspace'});
  return {dir,scope,module,file,token,restarted,plan,items,counts:()=>[inspected,verified],
    load:async()=>(await restarted({...scope,action:'loadPlan',id:plan.id,revision:plan.revision})).plan};
}

test('restart restores selected variants, default / fixed / shared external signing with fresh handles',async t=>{
  const f=await setup(t);
  const {plans}=await f.restarted({...f.scope,action:'plans'});
  assert.deepEqual(plans,[f.plan]);
  const restored=await f.load();
  assert.equal(restored.autoPull,false);
  assert.deepEqual(restored.issues,[]);
  assert.equal(restored.files.length,1);
  const [file]=restored.files;
  assert.notEqual(file.token,f.token);
  assert.equal(file.distinct,true);
  assert.equal(file.alias,'second');
  assert.deepEqual(restored.items,f.items.map((row,i)=>i<2?row:{...row,externalSigning:{token:file.token,alias:'second'}}));
  assert.deepEqual(f.counts(),[1,1]);
  assert(!JSON.stringify(restored).includes(f.dir));
  const directory=path.join(f.dir,'ide-build-plans');
  const stored=await fs.readFile(path.join(directory,(await fs.readdir(directory))[0]),'utf8');
  assert(!stored.includes(f.token));
  assert(!stored.includes('fixture-only'));
  await assert.rejects(f.restarted({...f.scope,action:'savePlan',name:'forged',items:f.items}),{code:'EXTERNAL_CHANGED'});
});

test('the host propagates auto-pull through summaries, shortcuts, load and preparation without running a build',async t=>{
  const f=await setup(t);
  const request={...f.scope,action:'savePlan',name:'sync first',items:f.items.slice(0,2)};
  await assert.rejects(f.restarted({...request,autoPull:'false'}),{code:'PLAN'});
  const {plan}=await f.restarted({...request,autoPull:true});
  assert.equal(plan.autoPull,true);
  const {plans}=await f.restarted({...f.scope,action:'plans'});
  assert.deepEqual(plans.find(row=>row.id===plan.id),plan);
  const {rows}=await f.restarted({action:'shortcuts'});
  assert.equal(rows.find(row=>row.id===plan.id).autoPull,true);
  const ref={...f.scope,id:plan.id,revision:plan.revision};
  assert.equal((await f.restarted({...ref,action:'loadPlan'})).plan.autoPull,true);
  f.module.variants.shift();
  const {plan:prepare}=await f.restarted({...ref,action:'loadPlan'});
  assert.equal(prepare.autoPull,true);
  assert.equal(prepare.issues[0].code,'VARIANT');
});

test('changed channels, package names, signers and external files never silently fall back',async t=>{
  const f=await setup(t);
  f.module.variants.shift();
  f.module.signingConfigs=[];
  f.module.variants[1].packageName='updated.target';
  await fs.writeFile(f.file,'replaced');
  const restored=await f.load();
  assert.deepEqual(restored.items,[]);
  assert.deepEqual(restored.files,[]);
  assert.deepEqual(restored.issues.map(issue=>issue.code),['VARIANT','SIGNING','PACKAGE_MISMATCH','EXTERNAL_CHANGED']);
  await f.restarted({...f.scope,action:'deletePlan',id:f.plan.id,revision:f.plan.revision});
  await assert.rejects(f.load(),{code:'PLAN_STALE'});
});
