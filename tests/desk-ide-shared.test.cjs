'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {once}=require('node:events');
const {Worker}=require('node:worker_threads');
const {zipSync,strToU8}=require('fflate');
const {buildIdeShared}=require('../scripts/prepare-desktop.cjs');

test('the desktop IDE bundle reads a compressed entry in a worker without external modules',async t=>{
  const parent=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(parent,'ide-shared-'));
  t.after(async()=>{
    assert.equal(path.dirname(await fs.realpath(dir)),parent);
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  await buildIdeShared(dir);
  const file=path.join(dir,'desk-ide-shared.cjs');
  const text='插件资源 · APK inspection\n'.repeat(32);
  const zip=zipSync({'META-INF/plugin.xml':strToU8(text)},{level:6});
  const worker=new Worker(`
    const assert=require('node:assert/strict');
    const {parentPort,workerData:{file,zip}}=require('node:worker_threads');
    const {registerHooks,isBuiltin}=require('node:module');
    registerHooks({resolve(id,context,next){
      assert.ok(id===file||isBuiltin(id),'unexpected external dependency: '+id);
      return next(id,context);
    }});
    const api=require(file);
    for(const key of ['parseManifest','verifyApk','analyzeApk','apkDiff','serviceBase','svnTarget'])
      assert.equal(typeof api[key],'function',key);
    const repository=api.serviceBase('https://example.invalid/svn/');
    assert.equal(api.svnTarget({repository,parent:'Lab',subdir:'a b'},'demo.apk'),
      'https://example.invalid/svn/Lab/a%20b/demo.apk');
    (async()=>{
      const blob=new Blob([zip]);
      const {entries}=await api.directory(blob);
      assert.equal(entries[0].name,'META-INF/plugin.xml');
      assert.equal(entries[0].method,8);
      parentPort.postMessage(new TextDecoder().decode(await api.entryData(blob,entries[0])));
    })().catch(error=>{throw error;});
  `,{eval:true,workerData:{file,zip},execArgv:[]});
  let actual;
  worker.once('message',value=>{actual=value;});
  const [code]=await once(worker,'exit');
  assert.equal(code,0);
  assert.equal(actual,text);
});
