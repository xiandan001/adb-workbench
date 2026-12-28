'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createBuildDiagnostics, normalizeBuildProblem } = require('../electron/lib/desk-ide-build-diagnostics.cjs');

const relative = 'aidl/src/main/java/example/AdcChannel.java';
function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'desk-diagnostics-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const source = path.join(root,relative);
  fs.mkdirSync(path.dirname(source),{recursive:true});
  fs.writeFileSync(source,'package example;\n');
  return {root,source};
}

test('signed javac output records only the first encoding error and drops binary rows and Gradle noise', t => {
  const {root,source} = project(t);
  const diag = createBuildDiagnostics(root,{signed:true});
  const output = [
    '> Task :aidl:compileReleaseJavaWithJavac FAILED',
    source + ':1: 错误: 编码 UTF-8 的不可映射字符 (0xCF) storePassword=never-echo',
    '\x00'.repeat(300000) + 'never-echo',
    source + ":1: 错误: 非法字符: '\\u0000'",
    '100 个错误', 'FAILURE: Build failed with an exception.',
    "Execution failed for task ':aidl:compileReleaseJavaWithJavac'.",
    'BUILD FAILED in 2m 10s'
  ].map(line => diag.accept(line)).filter(Boolean);
  assert.equal(output.length,2);
  assert.ok(output[1].startsWith(relative + ':1: error: '));
  const issue = diag.result();
  assert.equal(issue.code,'SOURCE_ENCODING');
  assert.equal(issue.file,relative);
  assert.equal(issue.line,1);
  assert.match(issue.message,/UTF-8/);
  assert.ok(!JSON.stringify([output,issue]).includes(root));
  assert.doesNotMatch(JSON.stringify([output,issue]),/never-echo|storePassword|0xCF/);
  for (let n=0; n<25000; n++) assert.equal(diag.accept(source + ':1: error: unmappable character for encoding UTF-8'),'');
});

test('source paths remain relative with a visible line and Kotlin column for IDE navigation', () => {
  const win = 'C:\\build work\\项目';
  for (const [text,expected,code] of [
    ['e: file:///C:/build%20work/%E9%A1%B9%E7%9B%AE/app/src/Main.kt:42:7 Unresolved reference: hidden', 'app/src/Main.kt:42:7','KOTLIN'],
    ['e: C:\\build work\\项目\\app\\src\\Main.kt: (8, 4): hidden', 'app/src/Main.kt:8:4','KOTLIN'],
    ['C:\\build work\\项目\\aidl\\Test.java:2: error: cannot find symbol hidden', 'aidl/Test.java:2', 'JAVA'],
    ['ERROR: c:/build work/项目/app/src/main/res/layout/main.xml:12:3: AAPT: error: hidden','app/src/main/res/layout/main.xml:12:3','RESOURCE'],
    ["Build file 'C:/build work/项目/build.gradle.kts' line: 17","build.gradle.kts:17",'CONFIG'],
    ['Main.java:10: error: illegal character: \'\\u0000\'','Main.java:10','SOURCE_ENCODING']
  ]) {
    const diag = createBuildDiagnostics(win);
    const safe = diag.accept(text);
    assert.ok(safe.startsWith(expected + ': error: '),safe);
    assert.equal(diag.result().code,code);
    assert.doesNotMatch(safe,/hidden|build work|file:/);
  }
});

test('signed builds do not emit untrusted paths, secrets or arbitrary signing diagnostics', t => {
  const {root,source} = project(t);
  const linked = path.join(root,'linked.java');
  fs.linkSync(source,linked);
  for (const candidate of ['private-credential.java','../secret.java','C:\\outside\\secret.java',
    'file://foreign/secret.java','file:///D:/outside/out.java','\\\\private\\share\\hidden.java',
    pathToFileURL(linked).href,pathToFileURL(source).href.replace('AdcChannel.java','%2e%2e/AdcChannel.java')]) {
    const diag = createBuildDiagnostics(root,{signed:true});
    assert.equal(diag.accept('sensitive signing diagnostic'), '');
    const safe = diag.accept(candidate + ':6: error: private-value');
    assert.equal(diag.result()?.file, '');
    assert.doesNotMatch(safe,/private|secret|java:|share|outside|sensitive|hidden|linked/i);
  }
});

test('classification never forwards credential-bearing fragments, warnings or private endpoints', () => {
  for (const [sample,code] of [
    ['> Could not resolve dependency https://private:password@maven.invalid','DEPENDENCY'],
    ['Android Gradle plugin requires Java 17 to run.','JDK'],
    ['SDK location not found. Define a valid SDK location','SDK'],
    ['Failed to read key private-value from keystore','SIGNING'],
    ['Android resource linking failed','RESOURCE'],
    ['Execution failed for task :something','BUILD']
  ]) {
    const diag = createBuildDiagnostics('/project',{signed:true});
    assert.equal(diag.accept('w: file:///project/File.kt:5:3: warning: ignored'),'');
    assert.equal(diag.result(),null);
    const safe = diag.accept(sample+' token=private-value');
    assert.ok(safe);
    assert.equal(diag.result()?.code,code);
    assert.doesNotMatch(safe,/private|password|token|maven\.invalid/i);
  }
});

test('history rejects unknown codes or unsafe locations and reconstructs its message', () => {
  assert.equal(normalizeBuildProblem({code:'constructor'}),null);
  assert.equal(normalizeBuildProblem({code:'UNKNOWN'}),null);
  for (const file of ['/etc/profile','C:/outside/Foo.kt','../../foo.kt','app/../Foo.java','app/.gradle/key.kt',
    'app/key.jks','signing.keystore.kt','app/secret.xml','a.java\nbad.java','a.java:2:pass.kt','NUL.java']) {
    const problem=normalizeBuildProblem({code:'JAVA',file,line:3,message:'password=private-value'});
    assert.deepEqual(problem,{code:'JAVA',file:'',line:0,message:'Java compilation failed.'});
  }
  for (const line of [0,-1,1.2,'1',NaN,100000000]) assert.equal(normalizeBuildProblem({code:'KOTLIN',file:'app/Main.kt',line}).file,'');
});

test('specific causes replace earlier failed task headers without leaking error arguments', t => {
  const {root,source} = project(t);
  const javac = createBuildDiagnostics(root,{signed:true});
  javac.accept('> Task :aidl:compileReleaseJavaWithJavac FAILED');
  assert.equal(javac.accept(source+':7: 错误: 找不到符号 private-value'),relative+':7: error: Cannot find symbol.');
  assert.equal(javac.accept('BUILD FAILED in 1s'),'');
  assert.equal(javac.result().line,7);
  const other = createBuildDiagnostics(root,{signed:true});
  other.accept('> Task :aidl:compileReleaseJavaWithJavac FAILED');
  assert.equal(other.accept('> Could not resolve dependency'),'> Could not resolve dependency');
  assert.equal(other.result().code,'DEPENDENCY');
});

test('signed javac keeps a verified Android project location across console encodings and task ordering', t => {
  const {root} = project(t);
  const file = 'aidl/src/main/java/xbh/platform/aidl/annotation/AdcChannel.java';
  const full = path.join(root,file);
  fs.mkdirSync(path.dirname(full), {recursive:true});
  fs.writeFileSync(full,'package xbh.platform.aidl.annotation;\n');
  const source = full.replaceAll('/','\\');
  const header = '> Task :aidl:compileReleaseJavaWithJavac FAILED';
  const gbk = new TextDecoder('gb18030').decode(Buffer.from('b4edcef3','hex'));
  for (const line of [
    source+':1: 错误: 编码 UTF-8 的不可映射字符 (0xCF)',
    source+':1: '+gbk+': 非法字符: \'\\u0000\'',
    source+':1: ????: ???? UTF-8 ????? (0xCF)',
    source+':1: ����: �ַ�: \'\\u0000\'',
    '[javac] '+source+'：1：錯誤：編碼 UTF-8 的無法映射字元 (0xCF)',
    '[ant:javac] '+source+':1: error: unmappable character (0xCF) for encoding UTF-8',
    source+':1:4: compiler.err.illegal.char.for.encoding: 0xCF, UTF-8',
    source+':1: compiler.err.illegal.char: \\u0000',
    '\x1b[31m'+source+':1: error: illegal character: \'\x00\'\x1b[0m',
    source+':1: エラー: この文字はエンコーディングUTF-8にマップできない文字です',
  ]) {
    const diag=createBuildDiagnostics(root,{signed:true});
    diag.accept(header);
    const text=diag.accept(line+' keyPassword=never-echo');
    assert.ok(text.startsWith(file+':1:') && text.includes(': error:'), text);
    assert.doesNotMatch(text,/never-echo|keyPassword|0xCF/);
    for (const trailing of [header,'FAILURE: Build failed with an exception.','BUILD FAILED in 1s']) assert.equal(diag.accept(trailing),'');
    assert.equal(diag.result().code,'SOURCE_ENCODING');
    assert.equal(diag.result().file,file);
    assert.equal(diag.result().line,1);
  }
});

test('unverified encoding reports and locale warnings cannot obscure a real compiler location', t => {
  const {root,source}=project(t);
  const diag=createBuildDiagnostics(root,{signed:true});
  assert.equal(diag.accept(source+':1: 警告：非法字符: \'\\u0000\''),'');
  assert.equal(diag.accept(source+':1: warning: unmappable character for encoding UTF-8'),'');
  assert.equal(diag.result(),null);
  assert.ok(diag.accept(source+':3: error: cannot find symbol').includes(relative+':3:'));
  assert.equal(diag.accept('[stderr] ../elsewhere.java:1: error: unmappable character for encoding UTF-8'),'');
  assert.equal(diag.result().file,relative);
  assert.equal(diag.result().line,3);
  assert.equal(diag.result().code,'JAVA');
});
