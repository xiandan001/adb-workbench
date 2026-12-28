'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createBuildJobs } = require('../electron/lib/desk-ide-jobs.cjs');
const { runBuild } = require('../electron/lib/desk-ide-build.cjs');
const { createHistory } = require('../electron/lib/desk-ide-history.cjs');

const file = 'aidl/src/main/java/example/AdcChannel.java';
const task = ':aidl:compileReleaseJavaWithJavac';
const target = { variant:'mg520Release', flavor:'mg520', buildType:'release', signingConfig:'demo', deploy:false };
const privateText = /demo-pass|sensitive-witness|storePassword|keyPassword|signing\.gradle|\\u0000/;

async function fixture(t, corrupt = false) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'diagnostics flow '));
  t.after(() => fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  await fs.mkdir(path.join(root,'app'));
  await fs.writeFile(path.join(root,'app','build.gradle'),"dependencies {\n  compileOnly project(path: ':aidl')\n}\n");
  await fs.mkdir(path.dirname(path.join(root,file)),{recursive:true});
  await fs.writeFile(path.join(root,file), corrupt ? 'package example;\n\u0000sensitive-witness' : 'package example;\n');
  const win = process.platform === 'win32';
  const wrapper = (win ? '@echo off\n' : '') + '"' + process.execPath + '" fixture.cjs ' + (win ? '%*' : '"$@"') + '\n';
  await fs.writeFile(path.join(root,win ? 'gradlew.bat' : 'gradlew'),wrapper);
  await fs.writeFile(path.join(root,'fixture.cjs'),[
    "const fs = require('node:fs');",
    "fs.appendFileSync('invoked',process.argv.includes('--init-script') ? 'signed\\n' : 'default\\n');",
    "console.log('> Task :aidl:preReleaseBuild UP-TO-DATE');",
    "console.log('> Task :aidl:compileReleaseJavaWithJavac');",
    "console.error('storePassword=demo-pass');",
    "console.error('sensitive-witness');",
    "const source = require('node:path').resolve('"+file+"');",
    "console.error(source+':1: 错误: 编码 UTF-8 的不可映射字符 (0xCF) keyPassword=demo-pass');",
    "console.error('\\x00'.repeat(70000)+'sensitive-witness');",
    "console.error(source+\":1: 错误: 非法字符: '\\\\u0000'\");",
    "console.log('> Task :aidl:compileReleaseJavaWithJavac FAILED');",
    "console.error('BUILD FAILED in 2m 10s');",
    "process.exitCode=1;"
  ].join('\n'));
  return root;
}

async function execute(t, {batch=false,corrupt=false} = {}) {
  const root = await fixture(t,corrupt), settings = path.join(root,'ide.json');
  const events = [], activity = {begin(){},update(){},finish(){}};
  let finished;
  const done = new Promise(resolve=>{ finished=resolve; });
  const jobs = createBuildJobs({activity, settings, approveBuild:async()=>true, onFinish:finished,
    build:options=>runBuild({...options, progress:event=>{
      events.push({variant:options.variant,...event});
      options.progress(event);
    }})
  });
  const request = {root,module:':app',moduleDir:'app'};
  const current = ()=>true, verify = async()=>{};
  try {
    if(batch) await jobs.beginBatch({...request,items:[target,{...target,variant:'otherRelease',flavor:'other'}]},current,verify);
    else await jobs.begin({...request,...target},current,verify);
    const job = await done;
    await jobs.close();
    assert.equal(job.stage,'failed');
    const disk = await fs.readFile(settings+'.builds.json','utf8');
    assert.doesNotMatch(disk,privateText);
    assert.doesNotMatch(disk,/sourceWarning/);
    assert.doesNotMatch(JSON.stringify(events),privateText);
    const restart = createHistory(settings);
    await restart.load();
    const saved = restart.get(job.id);
    assert.equal(saved.stage,'failed');
    return {root,events,job,saved};
  } finally {
    await jobs.close();
  }
}

function verifyFailure(row,line=1) {
  assert.equal(row.stage,'failed');
  assert.equal(row.steps.build,'failed');
  assert.equal(row.steps.sign,'skipped');
  assert.equal(row.problem?.code,'SOURCE_ENCODING');
  assert.equal(row.problem.file,file);
  assert.equal(row.problem.line,line);
  assert.ok(row.lines.some(value=>value.includes(file+':'+line+': error:')));
  assert.doesNotMatch(JSON.stringify(row),privateText);
}

test('signed wrapper reports dependency module progress and a safe compiler location across restart', {timeout:30000}, async t=>{
  const {root,events,job,saved}=await execute(t);
  assert.equal(await fs.readFile(path.join(root,'invoked'),'utf8'),'signed\n');
  assert.ok(events.some(row=>row.task===task && row.phase==='compile' && row.percent>5));
  assert.equal(events.at(-1).problem?.code,'SOURCE_ENCODING');
  for(const row of [job,saved]) {
    verifyFailure(row);
    assert.equal(row.phase,'compile');
    assert.equal(row.task,task);
    assert.ok(row.progress>5);
  }
});

test('a suspect source sample does not block the signed wrapper or replace the compiler location', {timeout:30000}, async t=>{
  const {root,events,job,saved}=await execute(t,{corrupt:true});
  assert.equal(await fs.readFile(path.join(root,'invoked'),'utf8'),'signed\n');
  const warning=events.find(event=>event.sourceWarning);
  assert.equal(warning.phase,'wrapper');
  assert.equal(warning.problem,undefined);
  assert.equal(warning.line,undefined);
  for(const row of [job,saved]) {
    verifyFailure(row,1);
    assert.equal(row.phase,'compile');
    assert.equal(row.code,'BUILD');
    assert.equal(row.sourceWarning,undefined);
  }
});

test('batch reports keep the compile failure and task attached to each failed signed variant', {timeout:30000}, async t=>{
  const {root,events,job,saved}=await execute(t,{batch:true,corrupt:true});
  assert.equal(await fs.readFile(path.join(root,'invoked'),'utf8'),'signed\nsigned\n');
  for(const parent of [job,saved]) {
    assert.deepEqual(parent.items.map(row=>row.variant),['mg520Release','otherRelease']);
    for(const row of parent.items){
      verifyFailure(row);
      assert.ok(events.some(e=>e.variant===row.variant && e.phase==='compile' && e.task===task));
      assert.ok(events.some(e=>e.variant===row.variant && e.sourceWarning));
      assert.equal(row.sourceWarning,undefined);
      assert.equal(row.task,task);
      assert.equal(row.phase,'compile');
      assert.ok(row.progress>5);
    }
  }
});

test('a Studio-linked JDK permits normal daemon negotiation and preserves the reported mode without raw process data',
  {skip:process.platform!=='win32'}, async t=>{
    const root=await fixture(t);
    const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-gradle-java-'));
    const original=process.env.JAVA_HOME;
    t.after(async()=>{
      if(original===undefined)delete process.env.JAVA_HOME;else process.env.JAVA_HOME=original;
      await fs.rm(home,{recursive:true,force:true,maxRetries:3});
    });
    process.env.JAVA_HOME=home;
    await fs.mkdir(path.join(home,'bin'));
    await fs.writeFile(path.join(home,'release'),'JAVA_VERSION="17.0.20"');
    for(const bin of ['java.exe','javac.exe'])await fs.writeFile(path.join(home,'bin',bin),'fixture');
    await fs.mkdir(path.join(root,'.idea'));
    await fs.writeFile(path.join(root,'.idea','gradle.xml'),'<option name="gradleJvm" value="#JAVA_HOME"/>');
    await fs.mkdir(path.join(root,'gradle','wrapper'),{recursive:true});
    await fs.writeFile(path.join(root,'gradle','wrapper','gradle-wrapper.properties'),'distributionUrl=https://example.invalid/gradle-8.2-bin.zip');
    for(const [daemon,marker] of [['reused',''],
      ['started','Starting a Gradle Daemon'],['isolated','To honour the JVM settings for this build, a single-use Daemon process will be forked.']]){
      await fs.writeFile(path.join(root,'fixture.cjs'),[
        'require("node:fs").writeFileSync("args",process.argv.slice(2).join(" "));',
        daemon==='reused'?'require("node:fs").writeFileSync(require("node:path").join(require("node:path").dirname(process.argv.at(-1)),"daemon-reused"),"");':
          'console.log('+JSON.stringify(marker)+');',
        'console.log("> Task :aidl:compileReleaseJavaWithJavac FAILED");',
        'console.error("Script \'"+require("node:path").resolve("app/build.gradle")+"\' line: 221");',
        'process.exitCode=1;'
      ].join('\n'));
      const events=[];
      await assert.rejects(runBuild({...target,root,module:':app',moduleDir:'app',signal:new AbortController().signal,
        verifyFiles:async()=>{},progress:event=>events.push(event)}),{code:'BUILD'});
      assert.doesNotMatch(await fs.readFile(path.join(root,'args'),'utf8'),/--(?:no-)?daemon\b/);
      assert.equal(events.findLast(e=>e.toolchain).toolchain.daemon,daemon);
      assert.equal(events.findLast(e=>e.problem).problem.file,'app/build.gradle');
      assert.equal(events.findLast(e=>e.problem).problem.line,221);
      assert.doesNotMatch(JSON.stringify(events),/daemon-reused/);
    }
  });
