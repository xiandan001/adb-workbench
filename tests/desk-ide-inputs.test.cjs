'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { buildFingerprint } = require('../electron/lib/desk-ide-inputs.cjs');

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-config-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true,maxRetries:3}));
  const root = path.join(temp,'QA project');
  await fs.mkdir(root);
  const put = async (name,text = '') => {
    const file = path.join(root,name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,text);
    return file;
  };
  return {root,put,hash:()=>buildFingerprint(root,'app')};
}

test('empty fixtures are stable and fingerprinting does not create project files',async t=>{
  const {root,hash} = await fixture(t);
  const first = await hash();
  assert.match(first,/^[0-9a-f]{64}$/);
  assert.equal(await hash(),first);
  assert.notEqual(await buildFingerprint(root,''),first);
  assert.deepEqual(await fs.readdir(root),[]);
  for (const moduleDir of ['..','app/../../bad','C:/other','app:alt','/other',null])
    assert.equal(await buildFingerprint(root,moduleDir),null);
  assert.equal(await buildFingerprint(root,'app',AbortSignal.abort()),null);
});

test('settings, wrappers, version catalogs and build logic matter, app sources and generated files do not',async t=>{
  const {put,hash} = await fixture(t);
  let before = await hash();
  for (const name of ['settings.gradle.kts','build.gradle','app/build.gradle.kts','gradle.properties','app/gradle.properties',
    'local.properties','gradle/libs.versions.toml','gradle/testing.versions.toml','gradle/gradle-daemon-jvm.properties','gradlew.bat','gradlew',
    'gradle/wrapper/gradle-wrapper.jar','gradle/wrapper/gradle-wrapper.properties',
    'buildSrc/build.gradle.kts','buildSrc/src/main/kotlin/dev/build/AppPlugin.kt','buildSrc/src/main/resources/plugin.properties']) {
    await put(name,'value = "test-only credential"');
    const after = await hash();
    assert.match(after,/^[0-9a-f]{64}$/,name);
    assert.notEqual(after,before,name);
    before = after;
  }
  for (const name of ['app/src/main/kotlin/Main.kt','app/build/generated/BuildConfig.java','app/build/outputs/example.apk',
    'app/fixture.apk','.gradle/cache/artifact','buildSrc/build/classes/Foo.class','buildSrc/.gradle/data','build/log.txt'])
    await put(name,'ordinary edits');
  assert.equal(await hash(),before);
  await put('gradle.properties','value = "test-only credential"');
  assert.equal(await hash(),before);
  await put('gradle.properties','value = "different credential"');
  assert.notEqual(await hash(),before);
});

test('follows local applied scripts recursively in each original project, including cycles and nested DSL blocks',async t=>{
  const {root,put,hash} = await fixture(t);
  await put('settings.gradle','include ":app"\nversionCatalogs { extra { from(files("config/custom.toml")) } }');
  await put('config/custom.toml','[versions]');
  await put('build.gradle',"apply from: 'shared.gradle'");
  await put('app/build.gradle.kts',[
    'apply(from = rootProject.file("shared.gradle"))',
    'if (enabled) { apply(from = "../flavors.gradle") }',
    '// apply(from = "../../outside.gradle")',
  ].join('\n'));
  await put('shared.gradle',"apply from: 'config.gradle'");
  await put('app/config.gradle','apply from: "$rootDir/shared.gradle"');
  await put('config.gradle','def x = 1');
  await put('flavors.gradle',"apply from: 'channels.gradle'");
  await put('app/channels.gradle','android { productFlavors { qa {} } }');
  let before = await hash();
  assert.match(before,/^[0-9a-f]{64}$/);
  for (const name of ['flavors.gradle','app/channels.gradle','app/config.gradle','config.gradle','config/custom.toml']) {
    await fs.appendFile(path.join(root,name),'\n// updated configuration');
    const after = await hash();
    assert.match(after,/^[0-9a-f]{64}$/);
    assert.notEqual(after,before,name);
    before = after;
  }
});

test('unresolvable paths and unsafe or oversized files disable approval reuse',async t=>{
  const {root,put,hash} = await fixture(t);
  for (const source of ["apply from: '../../outside.gradle'","apply from: 'https://example.invalid/remote.gradle'",
    'apply(from = computedPath)','android {',' '.repeat(256*1024+1)]) {
    await put('app/build.gradle',source);
    assert.equal(await hash(),null);
  }
  await put('app/build.gradle',"apply from: '../redirect/other.gradle'");
  const external = await put('../external/other.gradle','def fake = true');
  await fs.symlink(path.dirname(external),path.join(root,'redirect'),'junction');
  assert.equal(await hash(),null);
  await put('app/build.gradle','// safe');
  await fs.link(external,path.join(root,'gradlew.bat'));
  assert.equal(await hash(),null);
});
