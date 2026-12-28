'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const {createPlanStore}=require('../electron/lib/desk-ide-plan-store.cjs');

async function fixture(t){
  const parent=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-plans-'));
  t.after(()=>fs.rm(parent,{recursive:true,force:true,maxRetries:3}));
  const settings=path.join(parent,'desk-ide.json');
  const directory=path.join(parent,'ide-build-plans');
  const scope=[path.join(parent,'项目'),':apps:mobile'];
  const config={name:'  交付 A  ',items:[
    {variant:'demoDebug',packageName:'',signingConfig:''},
    {variant:'otherRelease',packageName:'com.demo',signingConfig:'custom-sign'},
    {variant:'third_demoRelease',packageName:'com.demo',signingConfig:'',keyIndex:0},
    {variant:'extraRelease',packageName:'com.demo',signingConfig:'',keyIndex:0},
  ],files:[{file:path.join(parent,'not-opened.jks'),identity:'opaque',storeType:'JKS',
    alias:'private-reference',fingerprint:'b'.repeat(64),distinct:true,sealed:'AQIDBA=='}]};
  return {parent,settings,directory,scope,config,store:createPlanStore(settings)};
}

test('round trip keeps ordered items and host-only references separate from plan summaries',async t=>{
  const {parent,settings,directory,scope,config,store}=await fixture(t);
  assert.deepEqual(await store.list(...scope),[]);
  assert.deepEqual(await fs.readdir(parent),[]);
  const row=await store.save(...scope,config);
  assert.equal(row.name,'交付 A');
  assert.equal(row.count,4);
  assert.ok(Number.isSafeInteger(row.updated));
  assert.notEqual(row.id,row.revision);
  assert.equal(row.autoPull,false);
  assert.deepEqual(Object.keys(row).sort(),['autoPull','count','id','name','revision','updated']);
  const fresh=createPlanStore(settings);
  assert.deepEqual(await fresh.list(...scope),[row]);
  const {count,...metadata}=row;
  assert.deepEqual(await fresh.get(...scope,row.id),{...metadata,items:config.items,files:config.files});
  const other=[path.join(parent,'other'),scope[1]];
  assert.deepEqual(await fresh.list(...other),[]);
  assert.deepEqual(await fresh.list(scope[0],':'),[]);
  await assert.rejects(fresh.get(...other,row.id),{code:'PLAN_STALE'});
  await fresh.save(...other,config);
  const names=await fs.readdir(directory);
  assert.equal(names.length,2);
  assert.ok(names.every(name=>/^[a-f0-9]{64}\.json$/.test(name)));
  assert.deepEqual(await fs.readdir(parent),['ide-build-plans']);
});

test('old plans keep their approval until auto-pull changes, then require fresh consent and revision',async t=>{
  const {directory,settings,scope,config,store}=await fixture(t);
  const {id,revision}=await store.save(...scope,config);
  const file=path.join(directory,(await fs.readdir(directory))[0]);
  const legacy=JSON.parse(await fs.readFile(file,'utf8'));
  const approval='f'.repeat(64);
  delete legacy.plans[0].autoPull;
  legacy.plans[0].approval=approval;
  await fs.writeFile(file,JSON.stringify(legacy));
  const fresh=createPlanStore(settings);
  assert.equal((await fresh.list(...scope))[0].autoPull,false);
  const unchanged=await fresh.save(...scope,{...config,id,revision,autoPull:false});
  assert.equal((await fresh.get(...scope,id)).approval,approval);
  const enabled=await fresh.save(...scope,{...config,id,revision:unchanged.revision,autoPull:true});
  assert.equal(enabled.autoPull,true);
  assert.equal((await store.get(...scope,id)).approval,undefined);
  assert.equal((await store.targets(...scope))[0].autoPull,true);
  await assert.rejects(store.approve(...scope,id,unchanged.revision,approval,()=>{}),{code:'PLAN_STALE'});
  await store.approve(...scope,id,enabled.revision,approval,()=>{});
  const renamed=await fresh.save(...scope,{...config,id,name:'Renamed',revision:enabled.revision,autoPull:true});
  assert.equal((await store.get(...scope,id)).approval,approval);
  await fresh.save(...scope,{...config,id,revision:renamed.revision,autoPull:false});
  assert.equal((await store.get(...scope,id)).approval,undefined);
});

test('concurrent saves compare revisions across store instances; removal is revision-guarded',async t=>{
  const {settings,scope,config,store}=await fixture(t);
  const second=createPlanStore(settings);
  const row=await store.save(...scope,config);
  const change={...config,id:row.id,revision:row.revision};
  const results=await Promise.allSettled([store.save(...scope,{...change,name:'one'}),
    second.save(...scope,{...change,name:'two'})]);
  const updated=results.find(r=>r.status==='fulfilled').value;
  assert.equal(results.find(r=>r.status==='rejected').reason.code,'PLAN_STALE');
  assert.equal(row.id,updated.id);
  assert.notEqual(row.revision,updated.revision);
  await assert.rejects(store.remove(...scope,row.id,row.revision),{code:'PLAN_STALE'});
  await assert.rejects(store.save(...scope,{...config,id:row.id}),{code:'PLAN_STALE'});
  await assert.rejects(store.save(...scope,{...config,id:randomUUID(),revision:randomUUID()}),{code:'PLAN_STALE'});
  assert.deepEqual(await store.list(...scope),[updated]);
  assert.equal(await second.remove(...scope,updated.id,updated.revision),undefined);
  assert.deepEqual(await store.list(...scope),[]);
  await assert.rejects(store.get(...scope,updated.id),{code:'PLAN_STALE'});
});

test('trimmed names are unique without regard to case; invalid renames cannot discard existing plans',async t=>{
  const {scope,config,store}=await fixture(t);
  for(const name of ['  ','x'.repeat(65),42,'unsafe\nname']){
    await assert.rejects(store.save(...scope,{...config,name}),{code:'PLAN_NAME'});
  }
  const first=await store.save(...scope,config);
  await assert.rejects(store.save(...scope,{...config,name:' 交付 a '}),{code:'PLAN_DUPLICATE'});
  const second=await store.save(...scope,{...config,name:'Second'});
  await assert.rejects(store.save(...scope,{...config,id:first.id,revision:first.revision,name:'sEcond'}),{code:'PLAN_DUPLICATE'});
  assert.deepEqual(await store.list(...scope),[second,first]);
});

test('strict schemas reject plaintext, renderer properties, unbound keys and forged ids before writing',async t=>{
  const {parent,scope,config,store}=await fixture(t);
  const plain=config.items[0],external=config.items[2],ref=config.files[0];
  const invalid=[
    {autoPull:0},{autoPull:'true'},{autoPull:null},{autoPull:{}},
    {id:'../other'},{revision:randomUUID()},{storePassword:'not allowed'},{items:[]},
    {items:[plain,plain]},{items:[{...plain,variant:'demo --help'}]},
    {items:[{...external,packageName:'invalid!'}]},{items:[{...external,keyIndex:1}]},
    {items:[{...external,signingConfig:'override'}]},{items:[{...external,token:'secret'}]},
    {items:[{...external,keyPassword:'not allowed'}]},{items:[plain]},
    ...[{storePassword:'not allowed'},{keyPassword:'not allowed'},{extra:true},
      {file:'../key.jks'},{storeType:'custom'},{sealed:'not base64!'},{distinct:1},
      {identity:''},{fingerprint:'bad'},{alias:'\x00'}].map(change=>({files:[{...ref,...change}]})),
  ];
  for(const invalidFields of invalid){
    await assert.rejects(store.save(...scope,{...config,...invalidFields}),{code:'PLAN'});
  }
  await assert.rejects(store.get(...scope,'../../file'),{code:'PLAN'});
  await assert.rejects(store.save(scope[0],':../../module',config),{code:'PLAN'});
  assert.deepEqual(await fs.readdir(parent),[]);
  const rows=Array.from({length:1024},(_,i)=>({...plain,variant:'v'+i+'Debug'}));
  const value={name:'large',items:rows,files:[]};
  assert.equal((await store.save(...scope,value)).count,1024);
  await assert.rejects(store.save(...scope,{...value,items:[...rows,plain]}),{code:'PLAN'});
});

test('corrupt, out-of-scope, oversized and unrecognized data blocks writes without replacing the file',async t=>{
  const {directory,scope,config,store}=await fixture(t);
  const row=await store.save(...scope,config);
  const file=path.join(directory,(await fs.readdir(directory))[0]);
  const data=JSON.parse(await fs.readFile(file,'utf8'));
  assert.equal(data.root,scope[0]);
  assert.equal(data.module,scope[1]);
  for(const broken of ['{',JSON.stringify({...data,root:'other'}),
    JSON.stringify({...data,plans:[{...data.plans[0],autoPull:1}]}),
    JSON.stringify({...data,module:':other'}),JSON.stringify({...data,version:999}),
    JSON.stringify({...data,plans:[...data.plans,...data.plans]}),
    JSON.stringify({...data,plans:[{...data.plans[0],password:'forbidden'}]})]){
    await fs.writeFile(file,broken);
    await assert.rejects(store.list(...scope),{code:'PLAN_STORAGE'});
    await assert.rejects(store.save(...scope,{...config,name:'new'}),{code:'PLAN_STORAGE'});
    await assert.rejects(store.remove(...scope,row.id,row.revision),{code:'PLAN_STORAGE'});
    assert.equal(await fs.readFile(file,'utf8'),broken);
  }
  await fs.truncate(file,17*1024*1024);
  await assert.rejects(store.save(...scope,config),{code:'PLAN_STORAGE'});
  assert.equal((await fs.stat(file)).size,17*1024*1024);
});

test('redirected storage and hard-linked plan files are not read or replaced',async t=>{
  const {parent,directory,scope,config,store}=await fixture(t);
  const outside=path.join(parent,'unrelated');
  await fs.mkdir(outside);
  await fs.symlink(outside,directory,'junction');
  await assert.rejects(store.save(...scope,config),{code:'PLAN_STORAGE'});
  assert.deepEqual(await fs.readdir(outside),[]);
  await fs.unlink(directory);
  await store.save(...scope,config);
  const file=path.join(directory,(await fs.readdir(directory))[0]);
  await fs.link(file,path.join(outside,'other.json'));
  await assert.rejects(store.list(...scope),{code:'PLAN_STORAGE'});
  await assert.rejects(store.save(...scope,{...config,name:'another'}),{code:'PLAN_STORAGE'});
  assert.equal((await fs.stat(file)).nlink,2);
});
