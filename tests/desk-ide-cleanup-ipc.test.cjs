'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {createIde}=require('../electron/lib/desk-ide.cjs');
const {createActivityRegistry}=require('../electron/lib/workbench-activity.cjs');
const {snapshot}=require('../electron/lib/desk-ide-batch.cjs');

async function fixture(t,count=1,trash){
  const parent=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(parent,'ide-cleanup-'));
  const settings=path.join(root,'settings.json');
  const recycled=[],jobs=[],copies=[];
  const gate=Promise.withResolvers();
  let ide;
  t.after(async()=>{
    gate.resolve();
    await ide?.close();
    assert.equal(path.dirname(await fs.realpath(root)),parent);
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  const variant='debug',moduleDir='app',payload=Buffer.from('fixture APK');
  const apk=path.join(moduleDir,'build','outputs','apk','debug','app-debug.apk');
  const original=path.join(root,apk);
  await fs.mkdir(path.dirname(original),{recursive:true});
  await fs.writeFile(original,payload);
  const input={apk,size:payload.length,sha256:createHash('sha256').update(payload).digest('hex')};
  for(let n=0;n<count;n++){
    const job={id:randomUUID(),root,module:':app',variant,stage:'completed',started:100+n,ended:101+n,revision:1,lines:['build ok']};
    job.result=await snapshot({root,moduleDir,items:[{variant}]},{id:job.id,index:0},input,new AbortController().signal);
    jobs.push(job);
    copies.push(path.join(root,job.result.apk));
  }
  await fs.writeFile(settings+'.builds.json',JSON.stringify({version:1,jobs}));
  const open=()=>createIde({
    settings,choose:async()=>root,activity:createActivityRegistry(),approveBuild:async()=>true,
    discovery:{discoverEditors:async()=>({}),inspectProject:async()=>({wrapper:true,
      modules:[{dir:moduleDir,path:':app',variants:[{name:variant}]}]})},
    build:async({preserve})=>{await gate.promise;return preserve(input);},
    trash:async file=>{
      assert.ok(copies.includes(file));
      recycled.push(file);
      if(trash)return trash(file);
      await fs.rename(file,path.join(root,'recycled-'+recycled.length));
    },
  });
  ide=open();
  const restart=async()=>{await ide.close();ide=open();};
  return {root,jobs,copies,original,payload,recycled,restart,release:gate.resolve,call:req=>ide(req),
    artifacts:async()=>(await ide({action:'library',op:'artifacts'})).items,
    history:async()=>(await ide({action:'history'})).history,
    preview:(kind,ids)=>ide({action:'cleanup',op:'preview',kind,ids}),
    apply:token=>ide({action:'cleanup',op:'apply',token})};
}

test('history-only cleanup retains a discoverable APK across restart, removable separately',async t=>{
  const h=await fixture(t);
  const id=h.jobs[0].id;
  const preview=await h.preview('history',[id]);
  assert.equal(preview.jobs,1);
  assert.equal(preview.files,0);
  await h.apply(preview.token);
  await h.restart();
  assert.deepEqual(await h.history(),[]);
  assert.deepEqual(h.recycled,[]);
  assert.deepEqual(await fs.readFile(h.copies[0]),h.payload);
  const [row]=await h.artifacts();
  assert.equal(row.id,id+':0');
  assert.equal(row.issue,undefined);
  await fs.rename(h.copies[0],h.copies[0]+'.parked');
  assert.deepEqual(await h.artifacts(),[]);
  assert.equal((await h.call({action:'library',op:'artifacts'})).missing,1);
  await fs.rename(h.copies[0]+'.parked',h.copies[0]);
  assert.equal((await h.artifacts())[0].issue,undefined);
  const apk=await h.preview('apks',[row.id]);
  assert.equal(apk.bytes,h.payload.length);
  assert.equal(apk.files,1);
  assert.deepEqual(h.recycled,[]);
  await h.apply(apk.token);
  await h.restart();
  assert.deepEqual(await h.artifacts(),[]);
  assert.deepEqual(h.recycled,h.copies);
  assert.deepEqual(await fs.readFile(h.original),h.payload);
});

test('artifact-only and combined cleanup leave the expected build evidence after restart',async t=>{
  const h=await fixture(t,3);
  const ids=h.jobs.map(job=>job.id);
  await h.apply((await h.preview('apks',[ids[0]+':0'])).token);
  await h.apply((await h.preview('historyApks',ids.slice(1))).token);
  await h.restart();
  assert.deepEqual((await h.history()).map(job=>job.id),[ids[0]]);
  const {job}=await h.call({action:'job',id:ids[0]});
  assert.equal(job.stage,'completed');
  assert.deepEqual(job.lines,['build ok']);
  assert.equal(job.result?.apk,undefined);
  assert.deepEqual(await h.artifacts(),[]);
  assert.deepEqual(h.recycled.sort(),h.copies.sort());
  assert.deepEqual(await fs.readFile(h.original),h.payload);
});

test('cleanup cannot use paths as IDs, replay approvals, or delete a changed copy',async t=>{
  const h=await fixture(t);
  await assert.rejects(h.preview('apks',[h.original]));
  await assert.rejects(h.apply(randomUUID()));
  const {token}=await h.preview('apks',[h.jobs[0].id+':0']);
  const replacement=Buffer.alloc(h.payload.length,1);
  await fs.writeFile(h.copies[0],replacement);
  const outcome=await h.apply(token);
  assert.equal(outcome.files,0);
  assert.equal(outcome.skipped,1);
  await assert.rejects(h.apply(token));
  assert.deepEqual(h.recycled,[]);
  assert.deepEqual(await fs.readFile(h.copies[0]),replacement);
});

for(const [scenario,trash,missing] of [
  ['file moved before confirmation',null,1],
  ['recycle rejected after moving the file',async file=>{await fs.rename(file,file+'.moved');throw Error('late failure');},1],
  ['recycle rejected with the file still present',async()=>{throw Error('denied');},0],
  ['recycle resolved without moving the file',async()=>{},0],
]){
  test('cleanup reconciles the snapshot when '+scenario,async t=>{
    const h=await fixture(t,1,trash);
    const {id}=h.jobs[0],file=h.copies[0];
    const preview=await h.preview('apks',[id+':0']);
    assert.equal(preview.files,1);
    if(!trash)await fs.rename(file,file+'.moved');
    const outcome=await h.apply(preview.token);
    assert.equal(outcome.files,0);
    assert.equal(outcome.bytes,0);
    assert.equal(outcome.missing,missing);
    assert.equal(outcome.skipped,1-missing);
    assert.deepEqual(h.recycled,trash?[file]:[]);
    await h.restart();
    const {job}=await h.call({action:'job',id});
    assert.equal(job.stage,'completed');
    assert.deepEqual(job.lines,['build ok']);
    assert.equal(job.result?.apk,missing?undefined:h.jobs[0].result.apk);
    assert.equal((await h.artifacts()).length,1-missing);
    assert.deepEqual(await fs.readFile(missing?file+'.moved':file),h.payload);
    assert.deepEqual(await fs.readFile(h.original),h.payload);
  });
}

test('an active build blocks applying a cleanup preview from before it started',async t=>{
  const h=await fixture(t);
  await h.call({action:'project',inspect:true});
  const {token}=await h.preview('historyApks',[h.jobs[0].id]);
  await h.call({action:'build',root:h.root,module:':app',variant:'debug',deploy:false});
  await assert.rejects(h.apply(token),err=>['BUSY','STALE'].includes(err.code));
  assert.deepEqual(h.recycled,[]);
  assert.equal((await h.history()).length,2);
});

test('deduplication rechecks the newest retained copy and never recycles the last matching file',async t=>{
  const h=await fixture(t,3);
  const pre=await h.preview('duplicates');
  assert.equal(pre.files,2);
  assert.equal(pre.bytes,2*h.payload.length);
  await fs.rename(h.copies[2],path.join(h.root,'moved.apk'));
  assert.equal((await h.apply(pre.token)).files,0);
  assert.deepEqual(h.recycled,[]);
  const next=await h.preview('duplicates');
  assert.equal(next.files,1);
  await h.apply(next.token);
  assert.deepEqual(h.recycled,[h.copies[0]]);
  assert.deepEqual(await fs.readFile(h.copies[1]),h.payload);
  assert.equal((await h.history()).length,3);
});

test('missing-file cleanup forgets only entries that are still absent at confirmation',async t=>{
  const h=await fixture(t,2);
  for(const file of h.copies)await fs.rename(file,file+'.moved');
  const pre=await h.preview('missing');
  assert.equal(pre.files,0);
  assert.equal(pre.missing,2);
  await fs.rename(h.copies[0]+'.moved',h.copies[0]);
  const outcome=await h.apply(pre.token);
  assert.equal(outcome.missing,1);
  assert.equal(outcome.skipped,1);
  await h.restart();
  assert.deepEqual((await h.artifacts()).map(row=>row.id),[h.jobs[0].id+':0']);
  assert.equal((await h.history()).length,2);
  assert.deepEqual(h.recycled,[]);
});

test('retention is opt-in, saved per project, and only runs after a successful build',async t=>{
  const h=await fixture(t,3);
  const policy=keep=>h.call({action:'cleanup',op:'policy',root:h.root,keep});
  const library=()=>h.call({action:'library',op:'artifacts'});
  await h.call({action:'project',inspect:true});
  assert.equal((await library()).keep,0);
  await assert.rejects(policy(51));
  await assert.rejects(h.call({action:'cleanup',op:'policy',root:path.dirname(h.root),keep:1}));
  await policy(2);
  await h.restart();
  assert.equal((await library()).keep,2);
  assert.equal(h.recycled.length,0);
  h.release();
  await h.call({action:'workspace'});
  const {job}=await h.call({action:'build',root:h.root,module:':app',variant:'debug',deploy:false});
  for(let i=0;i<300&&(await library()).count!==2;i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(job.stage,'completed');
  assert.deepEqual(h.recycled.sort(),h.copies.slice(0,2).sort());
  assert.equal((await h.history()).length,4);
  assert.equal((await library()).count,2);
  await policy(0);
  await h.restart();
  assert.equal((await library()).keep,0);
  assert.deepEqual(await fs.readFile(h.original),h.payload);
});
