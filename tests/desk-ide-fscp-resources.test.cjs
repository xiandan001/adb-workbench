'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { unzipSync } = require('fflate');
const { prepareResources } = require('../electron/lib/desk-ide-fscp-resources.cjs');

const systemUI = 'com.xbh.systemui';
async function fixture(t) {
  const work = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-fscp-'));
  t.after(()=>fs.rm(work,{recursive:true,force:true,maxRetries:3}));
  const root = path.join(work,'My Project');
  await fs.mkdir(root);
  async function write(name,content='content') {
    const file = path.join(root,name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,content);
    return file;
  }
  return {root,write,work};
}

async function verify(result,expected) {
  assert.match(result.name,/^xbhApp-\d+\.zip$/);
  assert.deepEqual([...result.files].sort(),Object.keys(expected).sort());
  assert.equal(result.bytes,Object.values(expected).reduce((count,item)=>count+Buffer.byteLength(item),0));
  assert.ok(result.archive instanceof Blob);
  assert.equal(result.archive.type,'application/zip');
  const rows = unzipSync(new Uint8Array(await result.archive.arrayBuffer()));
  assert.deepEqual(Object.keys(rows).sort(),Object.keys(expected).sort());
  for (const [name,input] of Object.entries(expected)) assert.deepEqual(Buffer.from(rows[name]),Buffer.from(input));
}

test('normal app reads root and declared nested modules with literal Kotlin settings mappings only',async t=>{
  const {root,write} = await fixture(t);
  await write('settings.gradle.kts',[
    'include(":app", ":features:display", ":other", ":outside")',
    'project(":other").projectDir = file("modules/internal")',
    'project(":outside").projectDir = file("../outside")',
    '// include(":untrusted")',
    'val ignored = "include(\\":ignored\\")"'
  ].join('\n'));
  const large = '<custom>測試</custom>\n'.repeat(36000);
  await write('app/src/main/res/values/custom_config.xml',large);
  await write('features/display/src/brand/assets/custom_config.xml','nested');
  await write('modules/internal/src/demo/custom_config.xml','remap');
  await write('src/main/custom_config.xml','root');
  for (const name of ['outside','untrusted','other','ignored']) await write(name+'/src/main/custom_config.xml');
  for (const name of ['test','androidTest','testDebug','androidTestRelease','main/java','main/kotlin','.hidden']) {
    await write('app/src/'+name+'/custom_config.xml');
  }
  await write('app/src/main/res/xml/other.xml');
  await write('app/src/main/res/xml/custom_config.XML');
  await write('app/build/custom_config.xml');
  await verify(await prepareResources({root,packageName:'com.example.app'}),{
    'app/src/main/res/values/custom_config.xml':large,
    'display/src/brand/assets/custom_config.xml':'nested',
    'internal/src/demo/custom_config.xml':'remap',
    'My Project/src/main/custom_config.xml':'root'
  });
});

test('SystemUI app fallback collects resources, manifests and binary media but no secrets or sources',async t=>{
  const {root,write} = await fixture(t);
  const files = {
    'app/src/main/AndroidManifest.xml':'<manifest/>',
    'app/src/main/assets/feature/config.json':'{"enabled":true}',
    'app/src/main/res/values/strings.xml':'<resources/>',
    'app/src/brand/res/drawable/logo.png':Buffer.alloc(250000,0xab),
    'app/src/brand/res/raw/welcome.mp4':Buffer.alloc(10),
    'app/src/brand/assets/audio/theme.ogg':Buffer.alloc(0)
  };
  for (const [name,contents] of Object.entries(files)) await write(name,contents);
  for (const name of ['test/res/values/test.xml','main/java/test.xml','main/Foo.xml','main/assets/Foo.java',
    'main/assets/pass.jks','main/assets/other.keystore','main/assets/pass.key','main/assets/.hidden/a.txt',
    'main/assets/google-services.json','main/assets/secrets.xml','main/assets/.env','main/res/raw/commands.sh',
    'main/assets/auth/token.json','main/assets/api_key.txt','main/assets/credentials.json']) await write('app/src/'+name);
  await write('app/src/main/assets/config.json','{"password": "sample"}');
  await write('app/src/main/assets/cert.txt','-----BEGIN RSA PRIVATE KEY-----');
  await write('app/src/main/assets/model.txt','package com.example.demo;');
  await verify(await prepareResources({root,packageName:systemUI}),files);
  const empty = await prepareResources({root,packageName:systemUI+'.debug'});
  assert.deepEqual(empty.files,[]);
  assert.equal(empty.archive,null);
  assert.equal(empty.bytes,0);
});

test('links, junctions and declarations outside the trusted project cannot supply resources',async t=>{
  const {root,write,work} = await fixture(t);
  await write('settings.gradle',"include ':app', ':nested:lib', ':../bad'");
  const other = path.join(work,'outside');
  await fs.mkdir(other);
  await fs.writeFile(path.join(other,'custom_config.xml'),'external');
  const dir = path.join(root,'app','src','main');
  await fs.mkdir(dir,{recursive:true});
  await fs.link(path.join(other,'custom_config.xml'),path.join(dir,'custom_config.xml'));
  await fs.symlink(other,path.join(dir,'config'),'junction');
  await fs.symlink(other,path.join(root,'nested'),'junction');
  const empty = await prepareResources({root,packageName:'example'});
  assert.deepEqual(empty.files,[]);
  assert.equal(empty.archive,null);
  await assert.rejects(prepareResources({root:path.join(root,'nested')}),{code:'FSCP_RESOURCES'});
});

for (const packageName of ['com.example.app',systemUI]) {
  test('batch resources isolate exact channel, build type and variant: '+packageName,async t=>{
    const {root,write} = await fixture(t);
    const files = {};
    await write('settings.gradle',"include ':app', ':features:shared'");
    for (const set of ['main','mg5','mg520','release','debug','mg5Release','mg520Debug','mg520Release','mg5Debug','other']) {
      files['app/src/'+set+'/res/values/custom_config.xml']=set;
      if (packageName===systemUI) files['features/shared/src/'+set+'/assets/audio/theme.wav']=Buffer.from(set);
    }
    for (const [name,content] of Object.entries(files)) await write(name,content);
    await write('app/src/custom_config.xml','outside a source set');
    await write('app/src/mg5/java/custom_config.xml','not a resource');
    await write('unrelated/src/main/res/values/custom_config.xml','not declared');
    for (const [channel,variant,type] of [['mg5','mg5Release','release'],['mg520','mg520Debug','debug']]) {
      const sets = ['main',channel,variant,type];
      const expected = Object.fromEntries(Object.entries(files)
        .filter(([name])=>sets.includes(name.split('/src/')[1].split('/')[0]))
        .map(([name,content])=>[name.replace(/^features\//,''),content]));
      await verify(await prepareResources({root,packageName,channel,variant}),expected);
    }
    await assert.rejects(prepareResources({root,packageName,channel:'mg520'}),{code:'FSCP_RESOURCES'});
  });
}

test('aborts, size limits and duplicate module basenames never yield partial archives',async t=>{
  const {root,write} = await fixture(t);
  const tooBig = await write('app/src/main/custom_config.xml');
  await fs.truncate(tooBig,33*1024*1024);
  const controller = new AbortController();
  const request = {root,signal:controller.signal};
  const pending = prepareResources(request);
  setImmediate(()=>controller.abort());
  await assert.rejects(pending,{code:'STALE'});
  await assert.rejects(prepareResources(request),{code:'STALE'});
  await assert.rejects(prepareResources({root}),{code:'FSCP_RESOURCES'});
  await write('settings.gradle',"include ':one:lib', ':two:lib'");
  for (const prefix of ['one','two']) await write(prefix+'/lib/src/main/custom_config.xml');
  await assert.rejects(prepareResources({root}),{code:'FSCP_RESOURCES'});
});
