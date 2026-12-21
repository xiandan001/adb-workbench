'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:wait}=require('node:timers/promises');
const {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID}=require('node:crypto');
const {createIde}=require('../electron/lib/desk-ide.cjs');
const {createActivityRegistry}=require('../electron/lib/workbench-activity.cjs');

const storePassword='dummy-store-机密',keyPassword='dummy-key-机密',alias='demo';
const noSecrets=value=>assert.doesNotMatch(JSON.stringify(value),/dummy-(?:store|key)|storePassword|keyPassword|"sealed"/);
const ref=({id,revision})=>({id,revision});
const change=(items,patch)=>items.map(row=>({...row,externalSigning:{...row.externalSigning,...patch}}));

// A new in-memory test key per fixture. No access to the desktop credential store.
function storage(){
  const key=randomBytes(32);
  return {
    writes:0,reads:0,
    getSelectedStorageBackend:()=>'test',
    isAsyncEncryptionAvailable:async()=>true,
    async encryptStringAsync(value){
      this.writes++;
      const iv=randomBytes(12),box=createCipheriv('aes-256-gcm',key,iv);
      const body=Buffer.concat([box.update(value,'utf8'),box.final()]);
      return Buffer.concat([iv,box.getAuthTag(),body]);
    },
    async decryptStringAsync(data){
      this.reads++;
      const box=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
      box.setAuthTag(data.subarray(12,28));
      return {result:Buffer.concat([box.update(data.subarray(28)),box.final()]).toString('utf8')};
    },
  };
}

async function fixture(t,beforeBuild){
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-remember-'));
  const settings=path.join(dir,'desk-ide.json'),root=path.join(dir,'project'),file=path.join(dir,'fixture.jks');
  await fs.mkdir(path.join(root,'app'),{recursive:true});
  await fs.writeFile(file,'mock store');
  const modules=['app','other'].map(name=>({path:':'+name,dir:name,
    variants:['demoRelease','otherRelease','unusedRelease'].map(name=>({name,packageName:'com.qa.app'}))}));
  const variants=modules[0].variants;
  const safeStorage=storage(),approvals=[],builds=[],events=[];
  let allow=true,app;
  const open=()=>createIde({
    settings,safeStorage,choose:async()=>root,chooseKeystore:async()=>file,
    discovery:{discoverEditors:async()=>({}),inspectProject:async()=>({wrapper:true,modules})},
    keystore:{inspectKeystore:async()=>({identity:'mock-id',storeType:'JKS',aliases:[{alias,fingerprint:'a'.repeat(64)}]}),
      verifyKeystore:async()=>true},
    activity:createActivityRegistry({broadcast:event=>events.push(event)}),
    approveBuild:async target=>{approvals.push(target);return allow;},
    build:async task=>{
      const pair=task.externalSigning;
      builds.push([pair.storePassword,pair.keyPassword]);
      task.progress({stage:'build',line:pair.storePassword,percent:10});
      task.progress({stage:'build',line:pair.keyPassword,percent:20});
      await beforeBuild?.(task);
      const apk=path.join('app','fixture.apk');
      await fs.writeFile(path.join(root,apk),task.variant);
      return {apk,packageName:task.packageName,size:task.variant.length,
        sha256:createHash('sha256').update(task.variant).digest('hex')};
    },
  });
  t.after(async()=>{await app?.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:3});});
  app=open();
  await app({action:'project',inspect:true});
  const {keystore:{token}}=await app({action:'keyFile'});
  await app({action:'keyAliases',token,storePassword});
  const items=variants.slice(0,2).map(({name,packageName})=>({variant:name,packageName,
    externalSigning:{token,alias,distinct:true,remember:true,storePassword,keyPassword}}));
  const run=(action,params={})=>app({action,root,module:':app',...params});
  const save=async(rows=items,params={})=>(await run('savePlan',{items:rows,name:'Original',...params})).plan;
  const load=async row=>(await run('loadPlan',ref(row))).plan;
  const disk=async()=>{
    const folder=path.join(dir,'ide-build-plans');
    const names=await fs.readdir(folder);
    assert.equal(names.length,1);
    const filename=path.join(folder,names[0]);
    const json=await fs.readFile(filename,'utf8');
    assert.doesNotMatch(json,/dummy-|storePassword|keyPassword/);
    assert.ok(!json.includes(token));
    return {filename,data:JSON.parse(json)};
  };
  const restart=async()=>{await app.close();app=open();await run('workspace');};
  const build=async (rows,plan)=>{
    const {job}=await run('buildBatch',{items:rows,planId:plan?.id,planRevision:plan?.revision});
    for(let i=0;i<200;i++){
      const {job:state}=await run('job',{id:job.id});
      if(state.ended){
        assert.equal(state.stage,'completed');
        noSecrets([state,approvals,events]);
        return;
      }
      await wait(10);
    }
    assert.fail('batch did not finish');
  };
  return {run,save,load,disk,restart,build,items,safeStorage,approvals,builds,variants,file,
    approve:value=>{allow=value;}};
}

async function waitForJob(f,id){
  for(let i=0;i<300;i++){
    const {job}=await f.run('job',{id});
    if(job.ended)return job;
    await wait(10);
  }
  assert.fail('job timeout');
}

test('signed failed-only retries reuse verified scope twice across restart, never granting broader approval',async t=>{
  const called=[];
  let fail=true;
  const f=await fixture(t,task=>{
    called.push(task.variant);
    if(fail&&task.variant==='otherRelease')throw Object.assign(Error(),{code:'BUILD'});
  });
  const saved=await f.save();
  const start=await f.run('runPlan',ref(saved));
  const original=await waitForJob(f,start.job.id);
  assert.deepEqual(original.items.map(item=>item.stage),['completed','failed']);
  assert.equal(f.approvals.length,1);
  const digest=(await f.disk()).data.plans[0].approval;
  await f.restart();
  f.approve(false);
  for(const id of [undefined,'',null,42,'unknown'])await assert.rejects(f.run('retry',{id}),{code:'JOB_MISSING'});
  await assert.rejects(f.run('retry',{id:original.id,variant:'demoRelease'}),{code:'VARIANT'});
  const first=await f.run('retry',{id:original.id,deploy:true,deviceId:'ignored',items:[]});
  const failed=await waitForJob(f,first.job.id);
  assert.equal(failed.planId,saved.id);
  assert.equal(failed.planRevision,saved.revision);
  assert.equal(failed.stage,'failed');
  assert.equal(failed.deploy,false);
  fail=false;
  const next=await f.run('retry',{id:failed.id,variant:'otherRelease'});
  const done=await waitForJob(f,next.job.id);
  assert.equal(done.stage,'completed');
  assert.equal(f.approvals.length,1);
  assert.deepEqual(called,['demoRelease','otherRelease','otherRelease','otherRelease']);
  assert.deepEqual(f.builds,Array(4).fill([storePassword,keyPassword]));
  noSecrets([failed,done,f.events,f.approvals]);
  const root=original.root;
  await fs.writeFile(path.join(root,'build.gradle'),'// changed');
  assert.equal((await f.run('retry',{id:original.id})).cancelled,true);
  f.approve(true);
  const fresh=await f.run('retry',{id:original.id});
  assert.equal((await waitForJob(f,fresh.job.id)).stage,'completed');
  assert.equal(f.approvals.at(-1).items.length,1);
  assert.equal(f.approvals.at(-1).planName,undefined);
  assert.equal((await f.disk()).data.plans[0].approval,digest);
  f.approve(false);
  assert.equal((await f.run('runPlan',ref(saved))).cancelled,true);
});

test('retry needing a manual password returns only the failed row and original plan reference',async t=>{
  const f=await fixture(t,task=>{if(task.variant==='otherRelease')throw Error();});
  const plan=await f.save(change(f.items,{remember:false}));
  const start=await f.run('buildBatch',{items:f.items,planId:plan.id,planRevision:plan.revision});
  await waitForJob(f,start.job.id);
  const {prepare}=await f.run('retry',{id:start.job.id});
  assert.deepEqual(ref(prepare),ref(plan));
  assert.deepEqual(prepare.items.map(row=>row.variant),['otherRelease']);
  assert.equal(prepare.files.length,1);
  noSecrets(prepare);
});

for(const distinct of [true,false]){
  test('opt-in restores '+(distinct?'separate passwords':'a shared password')+' after restart without renderer disclosure',async t=>{
    const f=await fixture(t);
    const saved=await f.save(change(f.items,{distinct,keyPassword:distinct?keyPassword:undefined}));
    const {data}=await f.disk();
    assert.equal(data.plans[0].files.length,1);
    assert.ok(data.plans[0].files[0].sealed);
    assert.equal(f.safeStorage.writes,1);
    await f.restart();
    const plan=await f.load(saved);
    noSecrets([saved,plan,await f.run('plans')]);
    assert.equal(plan.files[0].remembered,true);
    assert.equal(plan.files[0].distinct,distinct);
    assert.notEqual(plan.files[0].token,f.items[0].externalSigning.token);
    assert.ok(plan.items.every(row=>row.externalSigning.useRemembered===true));
    assert.equal(f.safeStorage.reads,1);
    f.approve(false);
    assert.equal((await f.run('buildBatch',{items:plan.items})).cancelled,true);
    assert.deepEqual(f.builds,[]);
    f.approve(true);
    await f.build(plan.items);
    assert.deepEqual(f.builds,Array(2).fill([storePassword,distinct?keyPassword:storePassword]));
    assert.equal(f.approvals.length,2);
    assert.equal(f.safeStorage.reads,3);
  });
}

test('approved plan survives restart and fresh key handles without changing sealed-password scope',async t=>{
  const f=await fixture(t);
  const plan=await f.save();
  await f.build(f.items,plan);
  assert.equal(f.approvals.length,1);
  assert.equal(f.approvals[0].planName,plan.name);
  const {data}=await f.disk();
  assert.equal(data.plans[0].revision,plan.revision);
  assert.match(data.plans[0].approval,/^[a-f0-9]{64}$/);
  await f.restart();
  const restored=await f.load(plan);
  f.approve(false);
  const batch=items=>f.run('buildBatch',{items,planId:plan.id,planRevision:plan.revision});
  assert.equal((await batch(restored.items.slice(0,1))).cancelled,true);
  await f.build(restored.items,plan);
  assert.equal(f.approvals.length,2);
  assert.equal(f.builds.length,4);
  const copy=await f.save(change((await f.load(plan)).items,{remember:true,distinct:true}),{name:'Copy'});
  const fork=await f.load(copy);
  assert.equal((await f.run('buildBatch',{items:fork.items,planId:copy.id,planRevision:copy.revision})).cancelled,true);
  assert.equal(f.approvals.length,3);
});

test('no consent never seals; unchecking revokes the prior revision and deleting leaves the keystore alone',async t=>{
  const f=await fixture(t);
  const initial=await f.save(change(f.items,{remember:undefined}));
  assert.equal(f.safeStorage.writes,0);
  assert.equal((await f.disk()).data.plans[0].files[0].sealed,undefined);
  const saved=await f.save(f.items,ref(initial));
  const older=await f.load(saved);
  const editing=await f.load(saved);
  const rows=editing.items.map(({variant,packageName,externalSigning:{token,alias}})=>({
    variant,packageName,externalSigning:{token,alias,distinct:true,remember:false},
  }));
  const updated=await f.save(rows,ref(saved));
  assert.equal((await f.disk()).data.plans[0].files[0].sealed,undefined);
  await assert.rejects(f.load(saved),{code:'PLAN_STALE'});
  await assert.rejects(f.run('buildBatch',{items:older.items}),{code:'PLAN_STALE'});
  const restored=await f.load(updated);
  assert.equal(restored.files[0].remembered,undefined);
  await assert.rejects(f.run('buildBatch',{items:restored.items}),{code:'KEYSTORE_PASSWORD'});
  const sealed=await f.save(f.items,ref(updated));
  const beforeDelete=await f.load(sealed);
  await f.run('deletePlan',ref(sealed));
  assert.deepEqual((await f.disk()).data.plans,[]);
  await assert.rejects(f.run('buildBatch',{items:beforeDelete.items}),{code:'PLAN_STALE'});
  assert.equal(await fs.readFile(f.file,'utf8'),'mock store');
  assert.equal(f.approvals.length,0);
});

test('save-as reseals for a fresh id and revision, independent of the deleted original',async t=>{
  const f=await fixture(t);
  const original=await f.save();
  const loaded=await f.load(original);
  const copy=await f.save(change(loaded.items,{remember:true,distinct:true}),{name:'Copy'});
  const {data}=await f.disk();
  assert.notEqual(copy.id,original.id);
  assert.notEqual(data.plans[0].files[0].sealed,data.plans[1].files[0].sealed);
  await f.run('deletePlan',ref(original));
  await f.restart();
  const plan=await f.load(copy);
  assert.equal(plan.files[0].remembered,true);
  await f.build(plan.items);
  assert.deepEqual(f.builds[0],[storePassword,keyPassword]);
});

test('a restored token cannot authorize a different module, variant, package, alias or password mode',async t=>{
  const f=await fixture(t);
  const saved=await f.save();
  const {items}=await f.load(saved);
  const build=(rows,extra={})=>f.run('buildBatch',{items:rows,...extra});
  await assert.rejects(build(change(items,{token:randomUUID(),...ref(saved)})),{code:'EXTERNAL_CHANGED'});
  await assert.rejects(build(change(items,{alias:'unselected'})),{code:'EXTERNAL_CHANGED'});
  await assert.rejects(build(items,{module:':other'}),{code:'PLAN_PASSWORD_SCOPE'});
  await assert.rejects(build([{...items[0],variant:'unusedRelease'}]),{code:'PLAN_PASSWORD_SCOPE'});
  await assert.rejects(f.save(change(items,{remember:true,distinct:false}),{name:'copy'}),{code:'PLAN_PASSWORD_SCOPE'});
  f.variants[0].packageName='com.qa.different';
  const swapped=[{...items[0],packageName:f.variants[0].packageName}];
  await assert.rejects(build(swapped),{code:'PLAN_PASSWORD_SCOPE'});
  await assert.rejects(f.save(change(swapped,{remember:true,distinct:true}),{name:'copy'}),{code:'PLAN_PASSWORD_SCOPE'});
  assert.equal(f.approvals.length,0);
  assert.equal(f.builds.length,0);
});

test('tampering or moving an encrypted record to another plan requires manual re-entry',async t=>{
  const f=await fixture(t);
  await f.save();
  const second=await f.save(f.items,{name:'second'});
  const valid=await f.load(second);
  const {filename,data}=await f.disk();
  const [target,other]=data.plans;
  assert.equal(target.id,second.id);
  const damaged=Buffer.from(target.files[0].sealed,'base64');
  damaged[damaged.length-1]^=1;
  for(const sealed of [damaged.toString('base64'),other.files[0].sealed]){
    target.files[0].sealed=sealed;
    await fs.writeFile(filename,JSON.stringify(data));
    await assert.rejects(f.run('buildBatch',{items:valid.items}),{code:'PLAN_DECRYPT'});
    const plan=await f.load(second);
    assert.equal(plan.files[0].passwordUnavailable,true);
    assert.equal(plan.files[0].remembered,undefined);
    assert.ok(plan.items.every(item=>!item.externalSigning.useRemembered));
    noSecrets(plan);
    await assert.rejects(f.run('buildBatch',{items:change(plan.items,{useRemembered:true,sealed})}),
      {code:'PLAN_PASSWORD_SCOPE'});
  }
  assert.equal(f.approvals.length,0);
  const manual=await f.load(second);
  await f.build(change(manual.items,{storePassword,keyPassword}));
  assert.deepEqual(f.builds[0],[storePassword,keyPassword]);
});

test('insecure, unavailable or failed encryption cannot replace saved data with plaintext',async t=>{
  const f=await fixture(t);
  const row=await f.save();
  const original=(await f.disk()).data;
  const update=()=>f.save(f.items,ref(row));
  f.safeStorage.isAsyncEncryptionAvailable=async()=>false;
  await assert.rejects(update(),{code:'PLAN_ENCRYPTION_UNAVAILABLE'});
  const unavailable=await f.load(row);
  assert.equal(unavailable.files[0].passwordUnavailable,true);
  assert.ok(unavailable.items.every(item=>!item.externalSigning.useRemembered));
  f.safeStorage.isAsyncEncryptionAvailable=async()=>true;
  f.safeStorage.getSelectedStorageBackend=()=>'basic_text';
  await assert.rejects(update(),{code:'PLAN_ENCRYPTION_UNAVAILABLE'});
  assert.equal(f.safeStorage.writes,1);
  f.safeStorage.getSelectedStorageBackend=()=>'test';
  f.safeStorage.encryptStringAsync=async text=>Buffer.from(text);
  await assert.rejects(update(),{code:'PLAN_ENCRYPTION'});
  assert.deepEqual((await f.disk()).data,original);
  f.safeStorage.isAsyncEncryptionAvailable=async()=>false;
  await f.run('deletePlan',ref(row));
  assert.deepEqual((await f.disk()).data.plans,[]);
});
