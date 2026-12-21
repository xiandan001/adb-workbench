const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { discoverEditors, inspectProject } = require('../electron/lib/desk-ide-discovery.cjs');

async function fixture(t) {
  const tmp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'desk-discover-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const root = path.join(tmp,'Android project');
  await fs.mkdir(root);
  const put = async (name,text='') => {
    const file = path.join(root,name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,text);
    return file;
  };
  return {root,put,tmp};
}

test('editor discovery uses only fixed registry queries, checks files and accepts custom install paths',async t=>{
  const {root,put} = await fixture(t);
  const code = await put('工具/Code.exe'), studio = await put('studio/bin/studio64.exe');
  const calls = [];
  const run = (exe,args,options,done) => {
    assert.equal(exe,path.join(root,'System32/reg.exe'));
    assert.equal(args[0],'query');
    assert.equal(options.shell,false);
    assert.ok(options.windowsHide && options.timeout > 0 && options.maxBuffer < 100000);
    calls.push(args[1]);
    let file;
    if (args[1].startsWith('HKCU') && args.includes('/ve')) file = '"'+code+'"';
    if (args[1].startsWith('HKLM') && args.includes('Path')) file = path.join(root,'studio');
    done(!file,Buffer.from('    (Default)    REG_SZ    '+file+'\r\n'));
  };
  assert.deepEqual(await discoverEditors({env:{SystemRoot:root},run}),{code,studio});
  assert.equal(calls.length,4);
  const wrong = await put('tools/other.exe');
  assert.deepEqual(await discoverEditors({env:{SystemRoot:root},
    run:(_exe,_args,_opts,done)=>done(null,Buffer.from('    REG_SZ    '+wrong))}),{});
});

test('editor discovery handles conventional layouts and PATH but not linked directories',async t=>{
  const {root,put} = await fixture(t);
  const code = await put('Programs/Microsoft VS Code/Code.exe');
  const studio = await put('Android/Android Studio/bin/studio64.exe');
  assert.deepEqual(await discoverEditors({env:{LOCALAPPDATA:root,ProgramFiles:root}}),{code,studio});
  const dirs = [path.join(path.dirname(code),'bin'),path.dirname(studio)];
  assert.deepEqual(await discoverEditors({env:{PATH:dirs.join(';')}}),{code,studio});
  const alias = path.join(root,'alias');
  await fs.symlink(path.join(root,'Programs'),alias,'junction');
  assert.deepEqual(await discoverEditors({env:{ProgramFiles:alias,PATH:'.;./Microsoft VS Code/bin'}}),{});
});

test('Groovy settings select only app modules and preserve remaps, flavors and suffixes',async t=>{
  const {root,put} = await fixture(t);
  await put('settings.gradle',`
    rootProject.name = '示例工程'
    include ':mobile:demo', ':library',
      ':other'
    // include ':ignored'
    project(':mobile:demo').projectDir = new File(rootDir, 'apps/device')
  `);
  await put('gradlew.bat','@exit /b 1');
  await put('build.gradle',"plugins { id 'com.android.application' version '8.5.1' apply false }");
  await put('library/build.gradle',"plugins { id 'com.android.library' }\nandroid { namespace 'com.demo.lib' }");
  await put('other/build.gradle',"plugins { id 'java' }");
  await put('ignored/build.gradle',"plugins { id 'com.android.application' }");
  await put('apps/device/build.gradle',`
    apply plugin: 'com.android.application'
    android {
      namespace 'com.demo'
      defaultConfig {
        /* applicationId 'com.not.selected' */
        applicationId "com.example.demo"
        buildConfigField "String", "URL", "https://example.org/{name}"
      }
      productFlavors {
        demo { applicationIdSuffix '.trial' }
        paid { applicationId 'com.example.full' }
      }
      buildTypes {
        debug { applicationIdSuffix '.dev' }
        qa { applicationIdSuffix 'internal' }
      }
    }
  `);
  assert.deepEqual(await inspectProject(root),{name:'示例工程',wrapper:true,modules:[
    {path:':mobile:demo',dir:'apps/device',variants:[
      {name:'demoDebug',packageName:'com.example.demo.trial.dev'},
      {name:'demoRelease',packageName:'com.example.demo.trial'},
      {name:'demoQa',packageName:'com.example.demo.trial.internal'},
      {name:'paidDebug',packageName:'com.example.full.dev'},
      {name:'paidRelease',packageName:'com.example.full'},
      {name:'paidQa',packageName:'com.example.full.internal'},
    ]},
  ]});
});

test('KTS dimensions follow declared order; variable values are never guessed',async t=>{
  const {root,put} = await fixture(t);
  await put('settings.gradle.kts',`
    include(
      ":demo:client",
      ":lib",
      ":dynamic",
    )
  `);
  await put('gradlew','Unix only');
  await put('lib/build.gradle.kts','plugins { alias(libs.plugins.android.library) }');
  await put('dynamic/build.gradle.kts',`
    plugins { id("com.android.application") }
    android {
      namespace = "com.fallback"
      defaultConfig { applicationId = "com.base" + version }
    }
  `);
  await put('demo/client/build.gradle.kts',`
    plugins { alias(libs.plugins.android.application) }
    android {
      namespace = "com.example.app"
      flavorDimensions += listOf("api", "channel")
      productFlavors {
        create("local") { dimension = "channel"; applicationIdSuffix = ".local" }
        create("store") { dimension = "channel" }
        create("api24") { dimension = "api"; applicationIdSuffix = ".min24" }
      }
      buildTypes {
        getByName("debug") { applicationIdSuffix = ".dbg" }
        create("internal") { applicationIdSuffix = project.property("variant") }
      }
    }
  `);
  const result = await inspectProject(root);
  assert.equal(result.wrapper,false);
  assert.equal(result.name,path.basename(root));
  assert.deepEqual(result.modules.map(item=>item.dir),['demo/client','dynamic']);
  assert.deepEqual(result.modules[0].variants,[
    {name:'api24LocalDebug',packageName:'com.example.app.min24.local.dbg'},
    {name:'api24LocalRelease',packageName:'com.example.app.min24.local'},
    {name:'api24LocalInternal',packageName:''},
    {name:'api24StoreDebug',packageName:'com.example.app.min24.dbg'},
    {name:'api24StoreRelease',packageName:'com.example.app.min24'},
    {name:'api24StoreInternal',packageName:''},
  ]);
  assert.ok(result.modules[1].variants.every(v=>v.packageName === ''));
});

test('root applications can use legacy manifest package; non-Android roots stay empty',async t=>{
  const {root,put} = await fixture(t);
  assert.deepEqual((await inspectProject(root)).modules,[]);
  await put('build.gradle',"plugins { id 'com.android.application' }");
  await put('src/main/AndroidManifest.xml','<!-- <manifest package="x.y"/> --><manifest package="com.legacy.app"/>');
  assert.deepEqual((await inspectProject(root)).modules,[{path:':',dir:'',variants:[
    {name:'debug',packageName:'com.legacy.app'},{name:'release',packageName:'com.legacy.app'},
  ]}]);
});

test('computed application IDs remain empty and explicit suffixes survive initWith',async t=>{
  const {root,put} = await fixture(t);
  await put('app/build.gradle.kts',[
    'plugins { id("com.android.application") }',
    'android {',
    '  defaultConfig { applicationId = "com.demo"; applicationIdSuffix = ".base" }',
    '  productFlavors { create("public") {} create("dynamic") { applicationId = "com.$name" } }',
    '  buildTypes { create("beta") { initWith(getByName("debug")); applicationIdSuffix = ".beta" } }',
    '}',
  ].join('\n'));
  const variants = (await inspectProject(root)).modules[0].variants;
  assert.deepEqual(variants.filter(v=>v.name.endsWith('Beta')),[
    {name:'publicBeta',packageName:'com.demo.base.beta'},{name:'dynamicBeta',packageName:''},
  ]);
});

test('ignore escaping, unsafe or computed paths, oversized metadata and linked directories',async t=>{
  const {root,put,tmp} = await fixture(t);
  const plugin = 'plugins { id("com.android.application") }';
  await put('settings.gradle.kts',`
    include(":app", ":linked", ":bad", ":outside", ":dynamic", ":../../outside", ":evil&task", ":huge")
    project(":outside").projectDir = file("../outside")
    project(":dynamic").projectDir = file(computed)
    project(":bad").projectDir = file("nested/../outside")
  `);
  for (const dir of ['../outside','bad','dynamic','outside','evil&task']) await put(dir+'/build.gradle',plugin);
  await put('huge/build.gradle',plugin+' '.repeat(150000));
  await fs.symlink(path.join(tmp,'outside'),path.join(root,'linked'),'junction');
  await fs.symlink(path.join(tmp,'outside'),path.join(root,'gradlew.bat'),'junction');
  const result = await inspectProject(root);
  assert.deepEqual(result.modules,[]);
  assert.equal(result.wrapper,false);
  await assert.rejects(inspectProject(path.join(root,'linked')),{code:'INVALID'});
  await assert.rejects(inspectProject(root,AbortSignal.abort()),{code:'STALE'});
});

test('flavor combination growth is bounded',async t=>{
  const {root,put} = await fixture(t);
  const flavors = Array.from({length:48},(_,i)=>'f'+i+' { dimension "d'+i%6+'" }').join('\n');
  await put('app/build.gradle',`plugins { id 'com.android.application' }
    android { productFlavors { ${flavors} } }`);
  const result = await inspectProject(root);
  assert.equal(result.modules[0].variants.length,1024);
});

test('Groovy module applies both local build settings and project channel script without evaluating it',async t=>{
  const {root,put}=await fixture(t);
  await put('app/build.gradle',`apply plugin: 'com.android.application'
    apply from: 'apkInfo.gradle'
    apply from: '../flavors.gradle'
    android { defaultConfig { applicationId "com.example.panel" } }`);
  await put('app/apkInfo.gradle','android { buildTypes { debug { signingConfig null } } }');
  await put('flavors.gradle',`
    throw new Exception("never evaluate this file")
    android {
      defaultConfig { flavorDimensions "channel" }
      signingConfigs {
        alpha { keyAlias "sensitive-alias"; storePassword "not-a-secret" }
        beta { storeFile file("private-file.jks") }
      }
      productFlavors {
        team5 { signingConfig (project.hasProperty("flag") ? signingConfigs.alpha : signingConfigs.beta) }
        other_tv { signingConfig signingConfigs.beta; applicationIdSuffix ".tv" }
        // ignored { signingConfig signingConfigs.alpha }
        other_tv { dimension "channel" }
      }
    }`);
  const result=await inspectProject(root);
  const [app]=result.modules;
  assert.deepEqual(app.signingConfigs,['alpha','beta']);
  assert.deepEqual(app.variants.map(v=>v.name),['team5Debug','team5Release','other_tvDebug','other_tvRelease']);
  assert.equal(app.variants[1].defaultSigning,undefined);
  assert.deepEqual(app.variants[3],{name:'other_tvRelease',flavor:'other_tv',buildType:'release',
    defaultSigning:'beta',packageName:'com.example.panel.tv'});
  assert.doesNotMatch(JSON.stringify(result),/private-file|not-a-secret|sensitive-alias|storePassword/);
});

test('Kotlin applied scripts merge multiple blocks, avoid cycles, ignores links and external paths',async t=>{
  const {root,put}=await fixture(t);
  const external=await put('../outside.gradle','android { productFlavors { outside {} } }');
  await fs.symlink(path.dirname(external),path.join(root,'alias'),'junction');
  await put('app/build.gradle.kts',`
    plugins { id("com.android.application") }
    apply(from = rootProject.file("one.gradle.kts"))
    apply(from = "../../outside.gradle")
    apply(from = "../alias/outside.gradle")
    android { namespace = "com.demo"; productFlavors { create("inline") {} } }`);
  await put('one.gradle.kts',`
    apply(from = "\${rootDir}/two.gradle.kts")
    android { productFlavors { create("first") { signingConfig = signingConfigs.getByName("prod") } } }`);
  await put('two.gradle.kts',`
    apply(from = "../one.gradle.kts")
    android { signingConfigs { create("prod") {} }
      productFlavors { create("second") {} }
    }`);
  const [app]=(await inspectProject(root)).modules;
  assert.deepEqual(app.variants.map(v=>v.name),['secondDebug','secondRelease','firstDebug','firstRelease','inlineDebug','inlineRelease']);
  assert.equal(app.variants[3].defaultSigning,'prod');
});
