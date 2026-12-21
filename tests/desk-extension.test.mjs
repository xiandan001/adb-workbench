import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { packageExtension } from '../scripts/extension-pack.mjs';
import { inspectExtension,readExtensions,modifyExtension,allowedAction,extensionKey,hostVersion } from '../src/shared/deskExtension.js';
import { extensionChange,validateManifest } from '../src/shared/deskExtensionManifest.js';
import { evaluateExtension } from '../src/shared/deskExtensionRunner.js';
import { runRules,extensionReport } from '../src/shared/deskExtensionRuntime.js';
import manifest from '../examples/extensions/android-health.manifest.json' with {type:'json'};

const sample=await readFile(new URL('../examples/extensions/android-health.signed.json',import.meta.url),'utf8');
const log='[mock] ANR in com.demo\r\nFATAL EXCEPTION: main\nSkipped 18 frames\nSkipped 42 frames\n';
const key=generateKeyPairSync('ed25519').privateKey;

function storage(){
  const rows=new Map();
  return {getItem:id=>rows.get(id),setItem:(id,value)=>rows.set(id,value)};
}
function spawn(){
  // The browser Worker entry itself runs on a separate thread. The adapter
  // supplies only structured messaging, never an application IPC bridge.
  const thread=new Worker(new URL('./helpers/desk-extension-worker.mjs',import.meta.url));
  const slot={postMessage:data=>thread.postMessage(data),terminate:()=>thread.terminate()};
  thread.on('message',data=>slot.onmessage({data}));
  thread.on('error',error=>slot.onerror(error));
  return slot;
}

test('signed example runs the actual isolated worker, counts every UTF-8 chunk and renders only plain text',async()=>{
  const store=storage();
  const [row]=await modifyExtension({type:'install',source:sample},store);
  assert.equal(row.id,'e05fde7bc3c70975366be6df8eb7e9768c1673499ff9587c23e107157f234425');
  const options={signal:new AbortController().signal,spawn,storage:store};
  const result=await evaluateExtension(row,0,log,options);
  assert.equal(result.total,4);assert.equal(result.matched,3);
  assert.deepEqual(result.findings.map(f=>[f.count,f.triggered]),[[1,true],[2,true]]);
  assert.match(result.findings[0].examples[0].excerpt,/EXCEPTION/);
  const blob=new Blob(['中'.repeat(43691)+'\n',log.repeat(10000)]);
  const progress=[];
  const large=await evaluateExtension(row,1,blob,{...options,progress:n=>progress.push(n)});
  assert.equal(large.total,40001);assert.equal(large.matched,10000);
  assert.equal(large.findings[0].examples.length,4);
  assert.equal(progress.at(-1),100);
  const report=extensionReport(row.actions[1],large,{counts:'counts',total:(n,k)=>n+' / '+k});
  assert.match(report,/40001 \/ 10000/);
  assert.match(report,/FATAL EXCEPTION/);
  assert.equal((await allowedAction(row,2,store)).page,'perfetto');
  await assert.rejects(evaluateExtension(row,2,log,options));
  await assert.rejects(runRules(row.actions[0],new Blob([new Uint8Array([255])])),TypeError);
  await assert.rejects(runRules(row.actions[0],'x'.repeat(1048577)),/lineLimit/);
});

test('same publisher upgrade requires a new version and renewed permission review, preserves disablement and removes cleanly',async()=>{
  const store=storage();
  const basic={...manifest,actions:[manifest.actions[2]],permissions:['navigate:perfetto']};
  const first=await packageExtension(basic,key);
  const [v1]=await modifyExtension({type:'install',source:first.source},store);
  await modifyExtension({...v1,type:'toggle',enabled:false},store);
  await assert.rejects(allowedAction(v1,0,store),/changed/);
  const newer=await packageExtension({...manifest,version:'1.1.0'},key);
  const delta=extensionChange([v1],newer.info);
  assert.deepEqual(delta.added,['input:text','output:report']);
  const foreign=await packageExtension({...manifest,version:'2.0.0'},generateKeyPairSync('ed25519').privateKey);
  await assert.rejects(modifyExtension({type:'install',source:foreign.source,previous:v1.source},store),/publisher/);
  await assert.rejects(modifyExtension({type:'install',source:newer.source},store),/changed/);
  const [v2]=await modifyExtension({type:'install',source:newer.source,previous:v1.source},store);
  assert.equal(v2.enabled,false);
  await assert.rejects(modifyExtension({type:'install',source:first.source,previous:v2.source},store),/downgrade/);
  await modifyExtension({...v2,type:'toggle',enabled:true},store);
  assert.equal((await allowedAction(v2,0,store)).kind,'diagnose');
  await modifyExtension({...v2,type:'remove'},store);
  assert.deepEqual(await readExtensions(store),[]);
});

test('signature, compatibility and exact permission contract reject executable fields, page injection, oversized or invalid data',async()=>{
  const invalid=patch=>assert.throws(()=>validateManifest({...manifest,...patch},hostVersion));
  invalid({api:3});invalid({version:'1.1'});invalid({requires:{min:'99.0.0',max:'99.9.9'}});
  invalid({requires:{min:'0.1.0',max:'2.0.0'}});
  invalid({permissions:[...manifest.permissions,'network']});
  invalid({permissions:['output:report']});
  invalid({permissions:['navigate:javascript:alert(1)'],actions:[{title:'go',kind:'navigate',page:'javascript:alert(1)'}]});
  invalid({actions:[{...manifest.actions[0],script:'untrusted'}]});
  invalid({actions:[{...manifest.actions[0],rules:[{...manifest.actions[0].rules[0],pattern:'(a+)+$'}]}]});
  invalid({actions:[{...manifest.actions[1],sections:['counts','untrusted']}]});
  await assert.rejects(inspectExtension(sample.replace('Android','tampered')));
  await assert.rejects(inspectExtension('a'.repeat(65537)));
  const store=storage();
  store.setItem(extensionKey,JSON.stringify([{enabled:true,source:'not JSON'},{enabled:true,source:sample}]));
  const rows=await readExtensions(store);
  assert.equal(rows[0].blocked,true);assert.equal(rows[0].enabled,false);assert.ok(rows[1].enabled);
  await modifyExtension({...rows[0],type:'remove'},store);
  assert.equal((await readExtensions(store)).length,1);
});

test('cancel, timeout and permission revocation discard output and dispose workers',async()=>{
  const store=storage();
  const [row]=await modifyExtension({type:'install',source:sample},store);
  let worker,started,stops=0;
  const fake=()=>worker={postMessage:()=>started?.(),terminate:()=>stops++};
  const controller=new AbortController();
  const options={storage:store,spawn:fake,signal:controller.signal};
  await assert.rejects(evaluateExtension(row,0,log,{...options,timeout:10}),/timeout/);
  const first=Promise.withResolvers();started=first.resolve;
  const cancelled=evaluateExtension(row,0,log,options);
  await first.promise;controller.abort();
  await assert.rejects(cancelled,/cancelled/);
  const second=Promise.withResolvers();started=second.resolve;
  const revoked=evaluateExtension(row,0,log,{...options,signal:new AbortController().signal});
  await second.promise;await modifyExtension({...row,type:'toggle',enabled:false},store);
  worker.onmessage({data:{result:{total:9}}});
  await assert.rejects(revoked,/changed/);
  assert.equal(stops,3);
});

test('publisher CLI key generation, signing and fingerprint verification refuse overwrites',async t=>{
  const home=await mkdtemp(join(await realpath(tmpdir()),'desk-extension-check-'));
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:4}));
  const run=(...args)=>spawnSync(process.execPath,['scripts/extension-pack.mjs',...args],{windowsHide:true,encoding:'utf8'});
  const pem=join(home,'test.pem'),output=join(home,'package.json');
  assert.equal(run('keygen',pem).status,0);
  assert.notEqual(run('keygen',pem).status,0);
  const signed=run('sign','examples/extensions/android-health.manifest.json',pem,output);
  assert.equal(signed.status,0,signed.stderr);
  const checked=run('verify',output);
  assert.equal(checked.status,0,checked.stderr);
  assert.equal(JSON.parse(signed.stdout).sha256,JSON.parse(checked.stdout).sha256);
  assert.doesNotMatch(await readFile(output,'utf8'),/PRIVATE KEY/);
});
