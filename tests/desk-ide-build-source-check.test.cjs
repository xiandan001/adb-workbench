'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { checkBuildSources } = require('../electron/lib/desk-ide-build-source-check.cjs');

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-read-check-'));
  t.after(() => fs.rm(base,{recursive:true,force:true,maxRetries:3}));
  const root = path.join(base,'project');
  await fs.mkdir(path.join(root,'app'),{recursive:true});
  async function write(name,data) {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), {recursive:true});
    await fs.writeFile(file,data);
    return file;
  }
  return {root,write};
}

test('the selected app and direct Groovy/Kotlin dependencies are checked without returning source', async t => {
  const {root, write} = await fixture(t);
  const file = 'aidl/src/main/java/xbh/platform/aidl/annotation/AdcChannel.java';
  await write(file,'package xbh;\r\nprivate-value\0\0\0');
  assert.equal(await checkBuildSources(root,':app'), null);
  for (const [build, text] of [
    ['build.gradle.kts','dependencies { implementation(project(":aidl")) }'],
    ['build.gradle',"dependencies { compileOnly project(path: ':aidl') }"],
  ]) {
    await write('app/'+build,text);
    const result = await checkBuildSources(root,':app');
    assert.equal(result?.code,'SOURCE_ENCODING');
    assert.equal(result.file,file);
    assert.equal(result.line,2);
    assert.ok(!JSON.stringify(result).includes('private-value'));
  }
});

test('valid UTF-8, BOMs, unrelated flavors, generated outputs and the exact sample boundary do not block a build', async t => {
  const {root,write} = await fixture(t);
  await write('app/src/main/java/Test.java','\uFEFF// 合法的中文。\uFFFD');
  await write('app/src/main/kotlin/Long.kt','/'.repeat(8191)+'示例');
  await write('app/src/main/java/Other.java',Buffer.from('\uFEFFclass Test {}','utf16le'));
  for (const filename of ['app/build/output.java','app/src/test/java/Test.java','app/src/main/java/example.jks','app/src/demo/java/Demo.java']) {
    await write(filename,Buffer.alloc(80));
  }
  assert.equal(await checkBuildSources(root,'app'),null);
  await write('app/src/main/aidl/IDevice.aidl',Buffer.from([0x00,0x00,0xff]));
  assert.equal((await checkBuildSources(root,{path:':app'})).file,'app/src/main/aidl/IDevice.aidl');
});

test('outside directories, junctions and hard links are not scanned',async t => {
  const {root,write} = await fixture(t);
  const outside = await write('../else/src/main/java/Secret.java', Buffer.alloc(48));
  await fs.mkdir(path.join(root,'app/src/main/java'),{recursive:true});
  await fs.symlink(path.dirname(outside),path.join(root,'app/src/main/java/foreign'),'junction');
  await fs.link(outside,path.join(root,'app/src/main/java/Shared.java'));
  assert.equal(await checkBuildSources(root,'../else'),null);
  assert.equal(await checkBuildSources(root,':app'),null);
});

test('cancellation does not become a source diagnostic', async t => {
  const {root} = await fixture(t);
  const controller = new AbortController();
  const task = checkBuildSources(root,'app',{signal:controller.signal});
  controller.abort();
  await assert.rejects(task,{name:'AbortError'});
  await assert.rejects(checkBuildSources(root,'app',{signal:controller.signal}), {name:'AbortError'});
});

test('ambiguous legacy text stays with Gradle while invalid binary input reports only the source location', async t => {
  const {root,write} = await fixture(t);
  const file = 'app/src/main/java/Legacy.java';
  await write(file,Buffer.from([47,47,32,0xd6,0xd0,0xce,0xc4]));
  assert.equal(await checkBuildSources(root,'app'),null);
  await write(file,Buffer.from([47,47,10,0xff,0x80,0xfe]));
  const diagnostic = await checkBuildSources(root,'app');
  assert.equal(diagnostic.code,'SOURCE_ENCODING');
  assert.equal(diagnostic.line,2);
});

test('sample budgets ignore an oversized suffix and never expand beyond 160 source files', async t => {
  const {root,write}=await fixture(t);
  const dir='app/src/main/java/';
  await write(dir+'Large.java','/'.repeat(8192)+'\0');
  assert.equal(await checkBuildSources(root,'app'),null);
  await Promise.all(Array.from({length:160},(_,i)=>write(dir+'Item'+i+'.java','// ok')));
  await write(dir+'sub/Binary.java','\0');
  assert.equal(await checkBuildSources(root,'app'),null);
});
