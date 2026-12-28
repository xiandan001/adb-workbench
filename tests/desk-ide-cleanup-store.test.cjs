'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {createHistory}=require('../electron/lib/desk-ide-history.cjs');
const {artifacts}=require('../electron/lib/desk-ide-library.cjs');

async function fixture(t){
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-store-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const settings=path.join(root,'settings.json');
  async function reload(){
    const store=createHistory(settings);
    await store.load();
    return store;
  }
  const job={id:randomUUID(),root,module:':app',started:1000,ended:2000,revision:5,stage:'completed',
    variant:'testDebug',flavor:'test',externalAlias:'public-alias',externalFingerprint:'c'.repeat(64),
    lines:['log-not-in-library'],externalSigning:{keyPassword:'private-password'},
    result:{apk:'app/build/outputs/test.apk',size:10,sha256:'a'.repeat(64),signerValidFrom:9,version:'1',packageName:'example.app'}};
  return {store:await reload(),job,reload,file:settings+'.builds.json'};
}

test('history-only removal retains public APK identity, never logs or credentials, across restart',async t=>{
  const {store,job,reload,file}=await fixture(t);
  store.add(job);
  const original=[...artifacts(store)];
  await store.save();
  await store.commitCleanup({jobIds:[job.id]});
  assert.equal(store.get(job.id),undefined);
  assert.doesNotMatch(await fs.readFile(file,'utf8'),/log-not-in-library|private-password|externalSigning/);
  const again=await reload();
  assert.deepEqual(again.list(),[]);
  assert.deepEqual([...artifacts(again)],original);
  await again.commitCleanup({artifactIds:[job.id+':0']});
  assert.deepEqual((await reload()).detached(),[]);
});

test('artifact-only removal leaves batch evidence and other indexes intact',async t=>{
  const {store,job,reload}=await fixture(t);
  const items=[job,{...job,variant:'otherDebug',result:{...job.result,apk:'app/other.apk'}}];
  store.add({...job,result:undefined,items,index:0});
  await store.save();
  await store.commitCleanup({artifactIds:[job.id+':0']});
  const again=await reload();
  const saved=again.get(job.id);
  assert.equal(saved.revision,job.revision+1);
  assert.equal(saved.items[0].result,undefined);
  assert.deepEqual(saved.items[0].lines,job.lines);
  assert.equal(saved.items[1].result.apk,'app/other.apk');
  assert.deepEqual([...artifacts(again)].map(row=>row.id),[job.id+':1']);
  await again.commitCleanup({jobIds:[job.id],artifactIds:[job.id+':1']});
  const empty=await reload();
  assert.deepEqual(empty.list(),[]);
  assert.deepEqual(empty.detached(),[]);
});

test('a failed write cannot publish partial cleanups or poison later writes',async t=>{
  const {store,job,reload,file}=await fixture(t);
  store.add(job);
  await store.save();
  const backup=file+'.bak';
  await fs.rename(file,backup);
  await fs.mkdir(file);
  const change={jobIds:[job.id],policy:{root:job.root,keep:3}};
  await assert.rejects(store.commitCleanup(change),{code:'HISTORY_WRITE'});
  assert.equal(store.get(job.id),job);
  assert.deepEqual(store.detached(),[]);
  assert.equal(store.retention(job.root),0);
  await fs.rmdir(file);
  await fs.rename(backup,file);
  await store.commitCleanup(change);
  const again=await reload();
  assert.equal(again.retention(job.root),3);
  assert.equal(again.retention(path.join(job.root,'other')),0);
  await again.commitCleanup({policy:{root:job.root,keep:0}});
  assert.equal((await reload()).retention(job.root),0);
});

test('unreadable state, stale references, active jobs and invalid retention counts fail closed',async t=>{
  const {store,job,file,reload}=await fixture(t);
  const active={...job,id:randomUUID(),ended:undefined,stage:'install'};
  store.add(job);
  store.add(active);
  await assert.rejects(store.commitCleanup({jobIds:[job.id,active.id]}),{code:'BUSY'});
  await assert.rejects(store.commitCleanup({artifactIds:[active.id+':0']}),{code:'BUSY'});
  await assert.rejects(store.commitCleanup({artifactIds:[job.id+':0',job.id+':1']}),{code:'STALE'});
  for(const keep of [-1,0.5,51,'2'])await assert.rejects(store.commitCleanup({policy:{root:job.root,keep}}),{code:'INVALID'});
  assert.equal(store.get(job.id),job);
  await fs.writeFile(file,'{');
  const corrupt=await reload();
  assert.equal(corrupt.writable(),false);
  await assert.rejects(corrupt.commitCleanup(),{code:'HISTORY_WRITE'});
  assert.equal(await fs.readFile(file,'utf8'),'{');
});

test('old v1 jobs survive upgrades, and routine history eviction retains their APKs',async t=>{
  const {job,file,reload}=await fixture(t);
  await fs.writeFile(file,JSON.stringify({version:1,jobs:[job]}));
  const store=await reload();
  assert.equal(store.retention(job.root),0);
  for(let n=0;n<50;n++)store.add({...job,id:randomUUID()});
  await store.save();
  const again=await reload();
  assert.equal(again.list().length,50);
  assert.equal(again.get(job.id),undefined);
  assert.equal(again.detached()[0].id,job.id+':0');
  assert.equal([...artifacts(again)].length,51);
});

test('untrusted detached rows are validated and cannot mask a current job',async t=>{
  const {store,job,file,reload}=await fixture(t);
  store.add(job);
  const [row]=[...artifacts(store)];
  const detached={...row,id:randomUUID()+':1',secret:'must-not-survive'};
  await fs.writeFile(file,JSON.stringify({version:1,jobs:[job],artifacts:[row,null,detached,
    {...row,id:randomUUID()+':0',apk:'../escaped.apk'},{...row,id:randomUUID()+':1024'}],
    policies:[{root:job.root,keep:51}]}));
  const again=await reload();
  assert.equal(again.retention(job.root),0);
  assert.deepEqual(again.detached(),[{...row,id:detached.id}]);
  assert.equal([...artifacts(again)].length,2);
});
