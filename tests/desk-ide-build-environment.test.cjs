'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { buildEnvironment } = require('../electron/lib/desk-ide-build-environment.cjs');

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-env-'));
  t.after(() => fs.rm(temp,{recursive:true,force:true,maxRetries:3}));
  const root = path.join(temp,'project');
  async function write(file,contents='unused fixture') {
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,contents);
    return file;
  }
  async function jdk(dir,version) {
    await write(path.join(dir,'release'),'JAVA_VERSION="'+version+'.0.0"');
    await write(path.join(dir,'bin','java.exe'));
    await write(path.join(dir,'bin','javac.exe'));
    return dir;
  }
  const studio = await write(path.join(temp,'Studio','bin','studio64.exe'));
  const wrapper = version => write(path.join(root,'gradle','wrapper','gradle-wrapper.properties'),
    'distributionUrl=https\\://services.gradle.org/distributions/gradle-'+version+'-bin.zip');
  await wrapper('8.7');
  const old = await jdk(path.join(temp,'Java','jdk-11'),11);
  const sdk = path.join(temp,'Android','Sdk','sdk');
  await fs.mkdir(path.join(sdk,'platforms'),{recursive:true});
  await fs.mkdir(path.join(sdk,'build-tools'));
  return {root,temp,write,jdk,studio,wrapper,old,sdk};
}

test('selects a compatible sibling JDK and nested SDK only in the child environment', async t => {
  const {root,temp,write,jdk,studio,old,sdk} = await fixture(t);
  const home = await jdk(path.join(temp,'Java','jdk-17'),17);
  await jdk(path.join(temp,'Studio','jbr'),25);
  await write(path.join(root,'build.gradle.kts'),'plugins { id("com.android.application") version "8.4.0" }');
  const env = Object.freeze({JAVA_HOME:old,ANDROID_SDK_ROOT:path.dirname(sdk)});
  assert.deepEqual(await buildEnvironment(root,studio,env),
    {JAVA_HOME:home,ANDROID_HOME:sdk,ANDROID_SDK_ROOT:sdk});
  assert.equal(env.JAVA_HOME,old);
  assert.equal(env.ANDROID_HOME,undefined);
  await assert.rejects(fs.stat(path.join(root,'local.properties')),{code:'ENOENT'});
});

test('keeps explicit compatible Java installations and respects existing local.properties', async t => {
  const {root,temp,write,jdk,studio,old} = await fixture(t);
  const java = await jdk(path.join(temp,'Java','jdk-21'),21);
  await write(path.join(root,'local.properties'),'sdk.dir=some-existing-configuration');
  assert.deepEqual(await buildEnvironment(root,studio,{JAVA_HOME:java}),{JAVA_HOME:java});
  await write(path.join(root,'build.gradle'),"classpath 'com.android.tools.build:gradle:7.4.2'");
  assert.deepEqual(await buildEnvironment(root,studio,{JAVA_HOME:old}),{JAVA_HOME:old});
});

test('rejects a too-new Studio JBR, project-local candidates, and reparse points', async t => {
  const {root,temp,write,jdk,studio,old,wrapper} = await fixture(t);
  const jbr = await jdk(path.join(temp,'Studio','jbr'),25);
  const untrusted = await jdk(path.join(root,'jdk-17'),17);
  await fs.symlink(untrusted,path.join(temp,'Java','jdk-17'),'junction');
  const local = await write(path.join(root,'Studio','bin','studio64.exe'));
  await jdk(path.join(root,'Studio','jbr'),17);
  assert.equal((await buildEnvironment(root,local,{JAVA_HOME:old})).JAVA_HOME,old);
  assert.equal((await buildEnvironment(root,studio,{JAVA_HOME:old})).JAVA_HOME,old);
  await wrapper('9.3.1');
  assert.equal((await buildEnvironment(root,studio,{JAVA_HOME:old})).JAVA_HOME,jbr);
});
