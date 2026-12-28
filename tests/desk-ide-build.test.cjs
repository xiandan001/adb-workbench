'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { zipSync } = require('fflate');
const { runBuild, runBuildGroup } = require('../electron/lib/desk-ide-build.cjs');
const { createBuildJobs } = require('../electron/lib/desk-ide-jobs.cjs');
const { createActivityRegistry } = require('../electron/lib/workbench-activity.cjs');

// Minimal binary XML with package and android:versionCode attributes.
function apkBytes() {
  const values = ['manifest','package','com.lab.app','versionCode'];
  const strings = values.map(s => Buffer.from([s.length,s.length,...Buffer.from(s),0]));
  const xml = Buffer.alloc(512);
  let at = 0;
  const int = n => { at = xml.writeUInt32LE(n >>> 0, at); };
  const header = (type, size, length) => { int(size << 16 | type); int(length); };
  header(3,8,0);
  const start = 28 + 4 * strings.length;
  header(1,28,start + strings.reduce((n, s) => n + s.length, 0));
  [strings.length,0,256,start,0].forEach(int);
  let offset = 0;
  for (const bytes of strings) { int(offset); offset += bytes.length; }
  for (const bytes of strings) at += bytes.copy(xml, at);
  header(0x102,16,76);
  [1,-1,-1,0,20 << 16 | 20,2,0,-1,1,-1,3 << 24 | 8,2,-1,3,-1,16 << 24 | 8,42].forEach(int);
  header(0x103,16,24);
  [1,-1,-1,0].forEach(int);
  xml.writeUInt32LE(at, 4);
  return Buffer.from(zipSync({'AndroidManifest.xml':xml.subarray(0,at)}));
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'ide build 项目 '));
  t.after(() => fs.rm(root, {recursive:true, force:true, maxRetries:3}));
  const control = new AbortController();
  const dir = path.join(root, 'apps','mobile','build','outputs','apk','demo','debug');
  await fs.mkdir(dir, {recursive:true});
  const apk = path.join(dir, 'demo-debug.apk');
  const bytes = apkBytes();
  await fs.writeFile(path.join(root, 'fixture.apk'), bytes);
  const metadata = {artifactType:{type:'APK'}, variantName:'demoDebug', applicationId:'com.lab.app',
    elements:[{type:'SINGLE', filters:[], outputFile:path.basename(apk)}]};
  const save = () => fs.writeFile(path.join(dir,'output-metadata.json'), JSON.stringify(metadata));
  await save();
  const win = process.platform === 'win32';
  await fs.writeFile(path.join(root,win ? 'gradlew.bat' : 'gradlew'),
    (win ? '@echo off\n' : '') + '"' + process.execPath + '" fixture.cjs ' + (win ? '%*' : '"$@"') + '\n');
  const script = code => fs.writeFile(path.join(root,'fixture.cjs'),
    'const fs = require("node:fs");\nconst apk = ' + JSON.stringify(apk) + ';\n' +
    'fs.writeFileSync("args.json",JSON.stringify(process.argv.slice(2)));\n' + code);
  await script('console.log("token=private-value"); fs.writeFileSync(apk, fs.readFileSync("fixture.apk"));');
  const events = [], calls = [];
  const deviceRef = {id:'phone',transport:'adb',transportId:27,generation:3,serverSession:'test'};
  const options = {root,module:':app',moduleDir:'apps/mobile',variant:'demoDebug',packageName:'com.lab.app',
    deviceRef,deviceId:'phone',signal:control.signal,deploy:true,progress:event => events.push(event),
    verifyFiles:async () => {},
    resolve:(id,binding) => {
      assert.equal(id,'phone');
      assert.equal(binding.deviceRef,deviceRef);
      assert.equal(binding.requireBinding,true);
      return deviceRef;
    },
    adb:async (args,opts) => {
      calls.push(args);
      assert.equal(opts.deviceRef,deviceRef);
      assert.equal(opts.signal,control.signal);
      if (args[2] === 'install') {
        assert.notEqual(args.at(-1),apk);
        assert.deepEqual(await fs.readFile(args.at(-1)),bytes);
        return {ok:true,stdout:'Performing Streamed Install\nSuccess\n'};
      }
      return {ok:true,stdout:'Status: ok\nActivity: com.lab.app/.Main\nComplete\n'};
    }};
  return {root,apk,bytes,options,calls,events,metadata,save,script,control};
}

test('builds the exact variant, checks the APK and deploys only its snapshot to the bound device', async t => {
  const f = await fixture(t);
  const result = await runBuild(f.options);
  assert.deepEqual(result, {apk:path.relative(f.root,f.apk),packageName:'com.lab.app',version:'42',
    size:f.bytes.length,sha256:createHash('sha256').update(f.bytes).digest('hex'),activity:'com.lab.app/.Main'});
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.root,'args.json'),'utf8')),
    [':app:assembleDemoDebug','--console=plain','--no-daemon']);
  assert.equal(f.calls.length,2);
  assert.deepEqual(f.calls[0].slice(0,-1),['-s','phone','install','-r']);
  await assert.rejects(fs.stat(f.calls[0].at(-1)),{code:'ENOENT'});
  assert.deepEqual(f.calls[1],['-s','phone','shell','am','start','-W','-a','android.intent.action.MAIN',
    '-c','android.intent.category.LAUNCHER','-p','com.lab.app']);
  assert.deepEqual([...new Set(f.events.map(e => e.stage))], ['build','install','launch']);
  assert.equal(f.events.at(-1).percent,100);
  assert.doesNotMatch(JSON.stringify(f.events), /private-value/);
});

test('a valid APK from the configured compiler wins over the desktop source sample', async t => {
  const f = await fixture(t);
  const dir = path.join(f.root, 'apps', 'mobile', 'src', 'main', 'java');
  await fs.mkdir(dir, {recursive:true});
  await fs.writeFile(path.join(dir, 'MainActivity.java'), '\x00\x00private-source');
  const result = await runBuild({...f.options, deploy:false});
  assert.equal(result.sha256, createHash('sha256').update(f.bytes).digest('hex'));
  assert.ok(f.events.some(event => event.sourceWarning && event.phase === 'wrapper'));
  assert.equal(f.events.at(-1).percent, 100);
  assert.ok(!f.events.some(event => event.problem));
  assert.doesNotMatch(JSON.stringify(f.events), /private-source|MainActivity\.java/);
  assert.deepEqual(f.calls, []);
});

test('build-only supports Gradle incremental packaging without treating stale files as fresh', async t => {
  const f = await fixture(t);
  const options = {...f.options,deploy:false,resolve:null,adb:null,packageName:''};
  await runBuild(options);
  for (const line of ['BUILD SUCCESSFUL','> Task :other:packageDemoDebug UP-TO-DATE']) {
    await f.script('console.log("' + line + '");');
    await assert.rejects(runBuild(options), {code:'APK'});
  }
  await f.script('console.log("> Task :app:packageDemoDebug UP-TO-DATE");');
  const result = await runBuild(options);
  assert.equal(result.packageName,'com.lab.app');
  assert.equal(result.activity,undefined);
  assert.ok(f.events.some(e => e.percent === 65));
  assert.ok(f.events.every(e => e.stage === 'build'));
});

test('compatible default variants share one wrapper but cannot borrow another task freshness proof',async t=>{
  const f=await fixture(t);
  const dir=path.resolve(path.dirname(f.apk),'../release');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir,'output-metadata.json'),JSON.stringify({...f.metadata,variantName:'demoRelease'}));
  await fs.writeFile(path.join(dir,path.basename(f.apk)),f.bytes);
  await fs.writeFile(f.apk,f.bytes);
  await f.script([
    'console.log("> Task :app:packageDemoDebug UP-TO-DATE");',
    'console.log("> Task :other:packageDemoRelease UP-TO-DATE");',
    'console.log("> Task :app:packageDemoRelease");'
  ].join('\n'));
  const items=['demoDebug','demoRelease'].map(variant=>({variant,packageName:'com.lab.app'}));
  const readers=await runBuildGroup({...f.options,items});
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.root,'args.json'),'utf8')),
    [':app:assembleDemoDebug',':app:assembleDemoRelease','--console=plain','--no-daemon']);
  assert.equal((await readers.get('demoDebug')()).version,'42');
  await assert.rejects(readers.get('demoRelease')(),{code:'APK'});
  for(const patch of [{signingConfig:'test'},{externalSigning:{}},{deploy:true}]){
    await assert.rejects(runBuildGroup({...f.options,items:[items[0],{...items[1],...patch}]}),{code:'INVALID'});
  }
});

test('rejects shell tokens, unsafe paths, changed roots and missing Android bindings before execution', async t => {
  const f = await fixture(t);
  for (const change of [{module:':app&whoami'},{module:':..:app'},{moduleDir:'../outside'},
    {moduleDir:'C:/outside'},{variant:'debug --scan'},{variant:'debug%X%'},{packageName:'com.lab;id'}]) {
    await assert.rejects(runBuild({...f.options,...change}), {code:'INVALID'});
  }
  await assert.rejects(runBuild({...f.options,deviceRef:{...f.options.deviceRef,transport:'hdc'}}),{code:'OFFLINE'});
  await fs.symlink(path.join(f.root,'apps'),path.join(f.root,'link'),'junction');
  await assert.rejects(runBuild({...f.options,moduleDir:'link/mobile'}),{code:'STALE'});
  f.control.abort();
  await assert.rejects(runBuild(f.options),{code:'STALE'});
  await assert.rejects(fs.stat(path.join(f.root,'args.json')),{code:'ENOENT'});
  assert.deepEqual(f.calls,[]);
});

test('refuses split, escaping, wrong-variant and wrong-package metadata and malformed APKs', async t => {
  const f = await fixture(t);
  const original = structuredClone(f.metadata);
  for (const [change,code] of [
    [{elements:[...original.elements,...original.elements]},'SPLIT'],
    [{elements:[{...original.elements[0],filters:[{filterType:'ABI'}]}]},'SPLIT'],
    [{elements:[{type:'SINGLE',outputFile:'../fixture.apk'}]},'APK'],
    [{variantName:'demoRelease'},'APK'],
    [{applicationId:'com.other.app'},'PACKAGE_MISMATCH']
  ]) {
    Object.assign(f.metadata,original,change);
    await f.save();
    await assert.rejects(runBuild(f.options), {code});
  }
  Object.assign(f.metadata,original);
  await f.save();
  await assert.rejects(runBuild({...f.options,packageName:'com.expected.app'}), {code:'PACKAGE_MISMATCH'});
  await f.script('fs.writeFileSync(apk, "bad ZIP");');
  await assert.rejects(runBuild(f.options), {code:'APK'});
  assert.deepEqual(f.calls,[]);
});

test('Java and compilation failures never fall back to previous build outputs', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.apk, f.bytes);
  await f.script('console.error("JAVA_HOME is set to an invalid directory"); process.exitCode=1;');
  await assert.rejects(runBuild(f.options), {code:'JAVA'});
  await f.script('console.error("> Could not resolve dependency\\n> Get more help at https://help.gradle.org."); process.exitCode=1;');
  await assert.rejects(runBuild(f.options), {code:'BUILD'});
  assert.equal(f.events.at(-1).line,'> Could not resolve dependency');
  const source=path.join(f.root,'app','src','Main.kt');
  await f.script('console.error('+JSON.stringify('e: '+source+':42:7 undefined name password=private-value')+'); process.exitCode=1;');
  await assert.rejects(runBuild(f.options), {code:'BUILD'});
  assert.match(f.events.at(-1).line,/Main\.kt:42:7/);
  assert.ok(!f.events.at(-1).line.includes(f.root));
  assert.doesNotMatch(f.events.at(-1).line,/private-value/);
  assert.deepEqual(f.calls,[]);
});

test('rejects false positive adb results and stops immediately when the binding changes', async t => {
  const f = await fixture(t);
  for (const [response,code] of [['Failure [INSTALL_FAILED]', 'INSTALL'], ['Status: timeout','LAUNCH'],
    ['Status: ok\nActivity: com.other.app/.Main','LAUNCH']]) {
    let calls = 0;
    await assert.rejects(runBuild({...f.options,adb:async () => {
      calls++;
      return {ok:true,stdout:calls===1 && code==='LAUNCH' ? 'Success' : response};
    }}), {code});
    assert.equal(calls,code==='INSTALL' ? 1 : 2);
  }
  await assert.rejects(runBuild({...f.options,resolve:(...args) => {
    if (f.calls.length) throw Object.assign(Error(),{code:'DEVICE_CHANGED'});
    return f.options.resolve(...args);
  }}), {code:'DEVICE_CHANGED'});
  assert.equal(f.calls.length,1);
});

test('aborting an active install kills its ADB client and does not start the application', async t => {
  const f = await fixture(t);
  let killed = 0;
  await assert.rejects(runBuild({...f.options,adb:async (args,opts) => {
    assert.equal(args[2],'install');
    opts.onProcess({kill:() => killed++});
    f.control.abort();
    assert.equal(opts.isCancelled(),true);
    return {ok:false};
  }}), {code:'STALE'});
  assert.equal(killed,1);
});

test('jobs retain a verified snapshot for failed installs, failed launches and apps with no launcher',async t=>{
  const f=await fixture(t);
  const missing='Error: Activity not started, unable to resolve Intent { act=android.intent.action.MAIN cat=[android.intent.category.LAUNCHER] pkg=com.lab.app }';
  for(const [code,response] of [['INSTALL','Failure [INSTALL_FAILED]'],['LAUNCH','SecurityException: denied'],[undefined,missing]]){
    const finished=Promise.withResolvers();
    const jobs=createBuildJobs({activity:createActivityRegistry(),approveBuild:async()=>true,build:runBuild,
      resolve:()=>f.options.deviceRef,onFinish:finished.resolve,adb:async args=>{
        if(args[2]==='install'&&code!=='INSTALL')return {ok:true,stdout:'Success'};
        return {ok:false,stderr:response};
      }});
    await jobs.begin(f.options,()=>true,async()=>{});
    const job=await finished.promise;
    assert.equal(job.code,code);
    assert.equal(job.stage,code?'failed':'completed');
    assert.equal(job.steps.build,'completed');
    assert.equal(job.steps.sign,'skipped');
    assert.equal(job.steps.install,code==='INSTALL'?'failed':'completed');
    assert.equal(job.steps.launch,code==='LAUNCH'?'failed':'skipped');
    assert.equal(job.result.installed,code==='INSTALL'?undefined:true);
    assert.equal(job.result.noLauncher,code?undefined:true);
    assert.notEqual(job.result.apk,path.relative(f.root,f.apk));
    assert.equal(path.basename(job.result.apk),path.basename(f.apk));
    assert.deepEqual(await fs.readFile(path.join(f.root,job.result.apk)),f.bytes);
    await jobs.close();
  }
});

test('queued installations are cancelled before ADB spawns even if the queue is blocked', {timeout:10000}, async t => {
  const f = await fixture(t);
  let queued;
  await assert.rejects(runBuild({...f.options,adb:async (_args,opts) => {
    queued = opts;
    setImmediate(() => f.control.abort());
    return new Promise(() => {});
  }}), {code:'STALE'});
  assert.equal(queued.isCancelled(),true);
  assert.ok(!f.events.some(e => e.stage === 'launch'));
});

test('cancellation terminates the running wrapper and its own child', {timeout:15000}, async t => {
  const f = await fixture(t);
  await f.script('console.log("fixture running"); setTimeout(() => {}, 12000);');
  await assert.rejects(runBuild({...f.options,progress:event => {
    if (event.line === 'fixture running') f.control.abort();
  }}), {code:'STALE'});
  assert.ok(f.control.signal.aborted);
  assert.deepEqual(f.calls,[]);
});
