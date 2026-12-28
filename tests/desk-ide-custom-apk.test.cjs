'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { zipSync } = require('fflate');
const { runBuild, runBuildGroup } = require('../electron/lib/desk-ide-build.cjs');
const { outputs, inspect } = require('../electron/lib/desk-ide-build-apk.cjs');

// Real binary manifest, so the selected APK still goes through inspection.
function apkBytes() {
  const strings = ['manifest','package','com.lab.app','versionName','1.2.3'].map(
    s => Buffer.from([s.length,s.length,...Buffer.from(s),0]));
  const xml = Buffer.alloc(512);
  let at = 0, offset = 0;
  const word = n => { at = xml.writeUInt32LE(n >>> 0,at); };
  const header = (type,size,length) => { word(size << 16 | type); word(length); };
  header(3,8,0);
  const start = 28 + 4 * strings.length;
  header(1,28,start + strings.reduce((n,s) => n+s.length,0));
  [strings.length,0,256,start,0].forEach(word);
  for (const bytes of strings) { word(offset); offset += bytes.length; }
  for (const bytes of strings) at += bytes.copy(xml,at);
  header(0x102,16,76);
  [1,-1,-1,0,20 << 16 | 20,2,0,-1,1,2,3 << 24 | 8,2,-1,3,4,3 << 24 | 8,4].forEach(word);
  header(0x103,16,24);
  [1,-1,-1,0].forEach(word);
  xml.writeUInt32LE(at,4);
  return Buffer.from(zipSync({'AndroidManifest.xml':xml.subarray(0,at)}));
}

// This function runs under Node in the disposable fixture, not Gradle.
function wrapper({name,variant,stale,escape,standard}) {
  const io = require('node:fs');
  require('node:assert/strict').equal(process.argv[2],':app:assembleMg520Release');
  const metadata = {artifactType:{type:'APK'},applicationId:'com.lab.app',variantName:variant,
    elements:[{type:'SINGLE',filters:[],outputFile:escape ? '../../../outside.apk' : name}]};
  const bytes = io.readFileSync('fixture.apk');
  if (standard) {
    const dir = 'app/build/outputs/apk/mg520/release/';
    io.mkdirSync(dir,{recursive:true});
    io.writeFileSync(dir+name,bytes);
    io.writeFileSync(dir+'output-metadata.json',JSON.stringify({...metadata,applicationId:'com.wrong.app'}));
  }
  io.mkdirSync('out/release',{recursive:true});
  if (!stale) io.writeFileSync('out/release/'+name,bytes);
  io.writeFileSync('out/release/output-metadata.json',JSON.stringify(metadata));
  console.log('> Task :app:packageMg520Release');
  console.log('> Task :app:assembleMg520Release');
}

async function fixture(t,changes={}) {
  const parent = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-custom-apk-'));
  t.after(() => fs.rm(parent,{recursive:true,force:true,maxRetries:3}));
  const root = path.join(parent,'project');
  await fs.mkdir(path.join(root,'app'),{recursive:true});
  const bytes = apkBytes(), variant = 'mg520Release', name = 'Lab_mg520_v1.2.3-release.apk';
  const apk = path.join('out','release',name);
  await fs.writeFile(path.join(root,'fixture.apk'),bytes);
  const win = process.platform === 'win32';
  await fs.writeFile(path.join(root,win ? 'gradlew.bat' : 'gradlew'),
    (win ? '@echo off\n' : '') + '"' + process.execPath + '" wrapper.cjs ' + (win ? '%*' : '"$@"') + '\n');
  await fs.writeFile(path.join(root,'wrapper.cjs'),'('+wrapper.toString()+')('+JSON.stringify({name,variant,...changes})+');\n');
  const build = () => runBuild({root,module:':app',moduleDir:'app',variant,packageName:'com.lab.app',deploy:false,
    signal:new AbortController().signal,progress:()=>{},verifyFiles:async()=>{}});
  return {parent,root,bytes,apk,build};
}

test('accepts a fresh versioned APK in project out/release using exact flavor metadata',async t=>{
  const {build,apk,bytes} = await fixture(t);
  assert.deepEqual(await build(),{apk,packageName:'com.lab.app',version:'1.2.3',size:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex')});
});

async function nested(t,dir='app/xbh5/release',variant='xbh5Release',flavorNames=['xbh5']){
  const {root,parent,bytes}=await fixture(t);
  const base=path.join(root,'app','build','outputs','apk'),signal=new AbortController().signal;
  const options={module:':app',moduleDir:'app',buildType:'release',flavorNames};
  const scan=()=>outputs(base,variant,signal,root,options);
  const before=await scan(),started=Date.now();
  const folder=path.join(root,'out',dir),name='Lab_'+variant+'_1.2.3_c276fc069.apk';
  const write=async (where=folder,outputFile=name,variantName=variant)=>{
    await fs.mkdir(where,{recursive:true});
    await fs.writeFile(path.join(where,name),bytes);
    await fs.writeFile(path.join(where,'output-metadata.json'),JSON.stringify({
      artifactType:{type:'APK'},applicationId:'com.lab.app',variantName,
      elements:[{type:'SINGLE',filters:[],outputFile}],
    }));
  };
  const check=(extra={})=>inspect({...options,root,base,variant,signal,before,started,upToDate:false,
    packageName:'com.lab.app',...extra});
  return {root,parent,folder,name,bytes,write,check,scan};
}

for(const [dir,variant,flavors] of [
  ['app/xbh5/release','xbh5Release',['xbh5']],
  ['xbh5/release','xbh5Release',['xbh5']],
  ['app/default/release','release',[]],
  ['app/xbh5_pro/release','xbh5ProRelease',['xbh5','pro']],
])test('nested out/'+dir+' selects the exact APK and preserves its name',async t=>{
  const h=await nested(t,dir,variant,flavors);
  await h.write();
  const result=await h.check();
  assert.equal(result.apk,path.join('out',dir,h.name));
  assert.equal(result.sha256,createHash('sha256').update(h.bytes).digest('hex'));
});

test('nested output requires the matching variant and a fresh APK or exact UP-TO-DATE evidence',async t=>{
  const h=await nested(t);
  await h.write(h.folder,h.name,'otherRelease');
  await assert.rejects(h.check(),{code:'APK'});
  await h.write();
  const before=await h.scan();
  await assert.rejects(h.check({before}),{code:'APK'});
  assert.equal((await h.check({before,upToDate:true})).apk,path.join('out','app','xbh5','release',h.name));
});

test('nested output cannot escape through metadata or a linked module directory',async t=>{
  const h=await nested(t);
  await fs.writeFile(path.join(h.parent,'outside.apk'),h.bytes);
  await h.write(h.folder,'../../../../../outside.apk');
  await assert.rejects(h.check(),{code:'APK'});
  const linked=await nested(t);
  const outside=path.join(linked.parent,'other');
  await linked.write(path.join(outside,'xbh5','release'));
  await fs.mkdir(path.join(linked.root,'out'));
  await fs.symlink(outside,path.join(linked.root,'out','app'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(linked.check(),{code:'APK'});
});

test('release channels sharing out/release metadata fall back before launching a grouped wrapper',async t=>{
  const {root,apk,bytes} = await fixture(t);
  const dir = path.join(root,path.dirname(apk));
  const metadata = JSON.stringify({artifactType:{type:'APK'},applicationId:'com.lab.app',variantName:'mg520Release',
    elements:[{type:'SINGLE',filters:[],outputFile:path.basename(apk)}]});
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(root,apk),bytes);
  await fs.writeFile(path.join(dir,'output-metadata.json'),metadata);
  await fs.writeFile(path.join(root,'wrapper.cjs'),"require('node:fs').writeFileSync('wrapper-started','1');\n");
  const before = (await fs.readdir(root,{recursive:true})).sort();
  const items = ['mg520Release','rk3588Release'].map(variant=>({variant,packageName:'com.lab.app'}));
  const readers = await runBuildGroup({root,module:':app',moduleDir:'app',items,
    signal:new AbortController().signal,progress:()=>{},verifyFiles:async()=>{}});
  assert.equal(readers,null);
  assert.deepEqual((await fs.readdir(root,{recursive:true})).sort(),before);
  assert.equal(await fs.readFile(path.join(dir,'output-metadata.json'),'utf8'),metadata);
  assert.deepEqual(await fs.readFile(path.join(root,apk)),bytes);
});

test('fresh checkout with a task-selected platform is isolated before any APK is generated',async t=>{
  const {root}=await fixture(t);
  const app=path.join(root,'app'), script=path.join(app,'apkInfo.gradle');
  const {usesTaskSelection}=require('../electron/lib/desk-ide-discovery.cjs');
  await fs.writeFile(path.join(app,'build.gradle'),"apply from: 'apkInfo.gradle'\n");
  await fs.writeFile(script,'// gradle.startParameter.taskNames\nprintln "getTaskRequests"\n');
  assert.equal(await usesTaskSelection(root,app),false);
  await fs.writeFile(script,'def currentFlavor() { return gradle.getStartParameter().getTaskRequests().first() }');
  const items=['mg520Release','rk3588Release'].map(variant=>({variant,packageName:'com.lab.app'}));
  assert.equal(await runBuildGroup({root,module:':app',moduleDir:'app',items,
    signal:new AbortController().signal,progress:()=>{},verifyFiles:async()=>{}}),null);
  await assert.rejects(fs.stat(path.join(root,'out')),{code:'ENOENT'});
});

test('fresh metadata cannot legitimize an unchanged pre-existing custom APK',async t=>{
  const {build,root,apk,bytes} = await fixture(t,{stale:true});
  await fs.mkdir(path.join(root,path.dirname(apk)),{recursive:true});
  await fs.writeFile(path.join(root,apk),bytes);
  await assert.rejects(build(),{code:'APK'});
});

test('rejects the wrong custom variant even when the versioned filename looks correct',async t=>{
  const {build} = await fixture(t,{variant:'otherRelease'});
  await assert.rejects(build(),{code:'APK'});
});

test('refuses a linked custom output directory outside the project',async t=>{
  const {build,parent,root} = await fixture(t);
  const other = path.join(parent,'other');
  await fs.mkdir(other);
  await fs.symlink(other,path.join(root,'out'),process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(build(),{code:'APK'});
});

test('custom output metadata cannot point outside the project',async t=>{
  const {build,parent,bytes} = await fixture(t,{escape:true});
  await fs.writeFile(path.join(parent,'outside.apk'),bytes);
  await assert.rejects(build(),{code:'APK'});
});

test('a fresh custom APK cannot override same-variant standard metadata with a mismatched package',async t=>{
  const {build} = await fixture(t,{standard:true});
  await assert.rejects(build(),{code:'PACKAGE_MISMATCH'});
});

test('a stale standard artifact is not bypassed in favor of a new custom APK',async t=>{
  const {build,root,bytes} = await fixture(t);
  const dir = path.join(root,'app','build','outputs','apk','mg520','release');
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,'old.apk'),bytes);
  await fs.writeFile(path.join(dir,'output-metadata.json'),JSON.stringify({
    artifactType:{type:'APK'},applicationId:'com.lab.app',variantName:'mg520Release',
    elements:[{type:'SINGLE',filters:[],outputFile:'old.apk'}],
  }));
  await assert.rejects(build(),{code:'APK'});
});
