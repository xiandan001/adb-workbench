'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { buildEnvironment,resolveBuildEnvironment } = require('../electron/lib/desk-ide-build-environment.cjs');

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

test('Gradle Git commands do not inherit incomplete config pairs or another worktree', async t => {
  const {root,studio} = await fixture(t);
  const keep = {GIT_CONFIG_GLOBAL:'user.gitconfig',GIT_SSH_COMMAND:'ssh',Path:'tools'};
  const env = Object.freeze({...keep,GIT_CONFIG_COUNT:'2',GIT_CONFIG_KEY_0:'credential.helper',
    GIT_CONFIG_VALUE_0:'',Git_Config_Key_1:'core.autocrlf',GIT_CONFIG_PARAMETERS:'temporary',
    GIT_DIR:'other',GIT_WORK_TREE:'other',GIT_INDEX_FILE:'other',GIT_COMMON_DIR:'other'});
  assert.deepEqual(await buildEnvironment(root,studio,env),keep);
  assert.equal(env.GIT_CONFIG_COUNT,'2');
});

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

async function studioFixture(t) {
  const base = await fixture(t);
  const {root,temp,write,jdk,wrapper} = base;
  await wrapper('8.2');
  const user = path.join(temp,'profile'), appData = path.join(user,'AppData','Roaming');
  const options = path.join(appData,'Google','AndroidStudio2026.1.3','options');
  const java = await jdk(path.join(user,'.jdks','temurin-17.0.20.1'),17);
  const system = await jdk(path.join(temp,'Java','jdk-17'),17);
  const service = path.join(temp,'Android','gradle-8.7');
  const cache = path.join(temp,'Android','gradle-9.6.0');
  const env = Object.freeze({USERPROFILE:user,APPDATA:appData,JAVA_HOME:system});
  const xml = (gradleJvm,home=cache) => write(path.join(root,'.idea','gradle.xml'),
    '<GradleProjectSettings><option name="externalProjectPath" value="$PROJECT_DIR$" />'+
    '<option name="gradleJvm" value="'+gradleJvm+'" /><option name="myGradleHome" value="'+home+'" /></GradleProjectSettings>');
  const setLocal = home => write(path.join(root,'.gradle','config.properties'),'java.home='+home.replace(/[:\\]/g,'\\$&')+'\r\n');
  const makeCache = dir => Promise.all(['caches','wrapper/dists','daemon'].map(item=>fs.mkdir(path.join(dir,item),{recursive:true})));
  await write(path.join(options,'gradle.settings.xml'),'<option name="serviceDirectoryPath" value="'+service+'" />');
  await write(path.join(options,'jdk.table.xml'),'<jdk version="2"><name value="temurin-17" /><homePath value="$USER_HOME$/.jdks/temurin-17.0.20.1" /></jdk>');
  await setLocal(java);
  await xml('#GRADLE_LOCAL_JAVA_HOME');
  return {...base,env,xml,setLocal,makeCache,java,service,cache};
}

test('Studio local JDK and verified cache override a different compatible JDK, not the Gradle wrapper', async t => {
  const {root,env,java,studio,cache,makeCache} = await studioFixture(t);
  await makeCache(cache);
  const result = await resolveBuildEnvironment(root,studio,env);
  assert.equal(result.javaMajor,17);
  assert.equal(result.javaSource,'studio');
  assert.equal(result.gradleVersion,'8.2');
  assert.equal(result.gradleSource,'studio');
  assert.equal(result.env.JAVA_HOME,java);
  assert.equal(result.env.GRADLE_USER_HOME,cache);
  assert.notEqual(env.JAVA_HOME,java);
  assert.equal(env.GRADLE_USER_HOME,undefined);
});

test('named JDK resolves through the Studio table; a distribution without cache markers is not a Gradle user home', async t => {
  const {root,env,java,studio,xml,service,cache,makeCache,write} = await studioFixture(t);
  await makeCache(service);
  await write(path.join(cache,'bin','gradle.bat'));
  await xml('temurin-17');
  const child = await buildEnvironment(root,studio,env);
  assert.equal(child.JAVA_HOME,java);
  assert.equal(child.GRADLE_USER_HOME,service);
});

test('untrusted project paths, incompatible JDKs and cache junctions never replace the fallback', async t => {
  const {root,temp,env,xml,service,cache,studio,jdk,makeCache,setLocal} = await studioFixture(t);
  const other = await jdk(path.join(temp,'other'),17);
  await makeCache(other);
  await xml('#GRADLE_LOCAL_JAVA_HOME',other);
  await setLocal(other);
  const fallback = await buildEnvironment(root,studio,env);
  assert.equal(fallback.JAVA_HOME,env.JAVA_HOME);
  assert.equal(fallback.GRADLE_USER_HOME,undefined);
  await fs.mkdir(path.dirname(service),{recursive:true});
  await fs.symlink(other,cache,'junction');
  await xml('#GRADLE_LOCAL_JAVA_HOME');
  for (const unsafe of [await jdk(path.join(root,'project-jdk'),17),await jdk(path.join(env.USERPROFILE,'.jdks','too-new'),25)]) {
    await setLocal(unsafe);
    const child = await buildEnvironment(root,studio,env);
    assert.equal(child.JAVA_HOME,env.JAVA_HOME);
    assert.equal(child.GRADLE_USER_HOME,undefined);
  }
});

test('recognized Studio JBR is preferred only when compatible and outside the project', async t=>{
  const {root,temp,env,studio,xml,jdk} = await studioFixture(t);
  const bundled=await jdk(path.join(temp,'Studio','jbr'),17);
  await xml('jbr-17');
  const result=await resolveBuildEnvironment(root,studio,env);
  assert.equal(result.javaSource,'studio');
  assert.equal(result.env.JAVA_HOME,bundled);
  await jdk(bundled,21);
  assert.equal((await resolveBuildEnvironment(root,studio,env)).env.JAVA_HOME,env.JAVA_HOME);
});
