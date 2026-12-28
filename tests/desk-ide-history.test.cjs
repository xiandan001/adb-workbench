'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {createHistory}=require('../electron/lib/desk-ide-history.cjs');

async function fixture(t){
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-history-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const settings=path.join(root,'settings.json');
  const history=createHistory(settings);
  await history.load();
  const job={id:randomUUID(),root,module:':app',variant:'debug',stage:'build',started:Date.now(),revision:1};
  return {root,settings,history,job};
}

test('history stores only public evidence and preserves earlier successes after interruption',async t=>{
  const {settings,history,job}=await fixture(t);
  const result={apk:'build/test.apk',size:123,sha256:'1'.repeat(64),raw:'sensitive-result'};
  Object.assign(job,{planId:randomUUID(),planRevision:randomUUID(),planName:'App',index:1,items:[
    {variant:'debug',stage:'completed',lines:['first'],result},
    {variant:'release',stage:'build',lines:['password=secret-value','second'],steps:{build:'running'},
      externalSigning:{keyPassword:'sensitive-password',token:'sensitive-token'}},
  ]});
  history.add(job);
  await history.save();
  const file=settings+'.builds.json';
  assert.doesNotMatch(await fs.readFile(file,'utf8'),/secret-value|sensitive|externalSigning/);
  const again=createHistory(settings);
  await again.load();
  const recovered=again.get(job.id);
  assert.equal(recovered.code,'INTERRUPTED');
  assert.equal(recovered.stage,'cancelled');
  assert.equal(recovered.items[1].steps.build,'cancelled');
  assert.equal(recovered.items[0].result.apk,result.apk);
  assert.equal(recovered.lines.at(-1),'second');
  assert.equal(recovered.planId,job.planId);
  assert.equal(again.list(job.root,':app')[0].completed,1);
  assert.deepEqual(again.list(job.root,':wrong'),[]);
  assert.deepEqual(again.list('other'),[]);
  assert.equal(JSON.parse(await fs.readFile(file,'utf8')).jobs[0].stage,'cancelled');
});

test('bounded history drops oldest jobs, not the running build, and rejects escaping APK paths',async t=>{
  const {settings,history,job}=await fixture(t);
  history.add(job);
  for(let n=0;n<55;n++)history.add({...job,id:randomUUID(),ended:Date.now(),stage:'completed',
    result:{apk:'../wrong.apk',size:123,sha256:'1'.repeat(64)}});
  await history.save();
  const again=createHistory(settings);
  await again.load();
  assert.equal(again.list().length,50);
  assert.equal(again.list().at(-1).id,job.id);
  assert.equal(again.get().result,undefined);
});

test('older source preflight failures retain their source location and can retry as compile-only',async t=>{
  const {settings,history,job,root}=await fixture(t);
  history.add({...job,stage:'failed',ended:job.started+114,code:'SOURCE_ENCODING',
    problem:{code:'SOURCE_ENCODING',file:'app/src/main/java/example/MainActivity.java',line:1}});
  await history.save();
  const restored=createHistory(settings);
  await restored.load();
  const record=restored.get(job.id);
  assert.equal(record.code,'SOURCE_ENCODING');
  assert.equal(record.problem.file,'app/src/main/java/example/MainActivity.java');
  assert.equal(record.problem.line,1);
  const {retryInput}=require('../electron/lib/desk-ide-retry.cjs');
  const retry=await retryInput({job:record,root:{file:root},module:{path:':app',variants:[{name:'debug'}]}});
  assert.deepEqual(retry.items,[{variant:'debug',packageName:'',signingConfig:''}]);
});

test('successful deployment summaries retain the device for project recommendations without the logs',async t=>{
  const {settings,history,job}=await fixture(t);
  history.add({...job,ended:Date.now(),stage:'completed',deploy:true,deviceId:'qa',lines:['build diagnostics']});
  await history.save();
  const again=createHistory(settings);
  await again.load();
  const [summary]=again.list();
  assert.equal(summary.deviceId,'qa');
  assert.equal(summary.deploy,true);
  assert.equal(summary.lines,undefined);
});
