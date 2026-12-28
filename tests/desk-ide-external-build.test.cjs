'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const host = require('../electron/lib/desk-ide-keystore.cjs');
const { prepareExternal, signExternal, publishSigned } = require('../electron/lib/desk-ide-build-external.cjs');
const { runBuild } = require('../electron/lib/desk-ide-build.cjs');

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-external-'));
  t.after(() => fs.rm(temp,{recursive:true,force:true,maxRetries:3}));
  const root = path.join(temp,'project');
  const app = path.join(root,'app');
  const output = path.join(app,'build','outputs','apk');
  const signal = new AbortController().signal;
  const options = {root,module:':app',flavor:'prowise_t2',buildType:'release',variant:'prowise_t2Release',
    signal,deploy:false,verifyFiles:async () => {},progress:() => {}};
  const key = {file:path.join(temp,'fake.jks'),identity:'test-identity',storeType:'JKS',alias:'custom-alias',
    storePassword:'first dummy',keyPassword:'second dummy',fingerprint:'b'.repeat(64)};
  await fs.mkdir(app,{recursive:true});
  const java = path.join(temp,'java.exe'),apksigner = path.join(temp,'apksigner.jar');
  await fs.writeFile(java,'fixture only');
  await fs.writeFile(apksigner,'fixture only');
  t.mock.method(host,'signingTools',async () => ({java,apksigner}));
  t.mock.method(host,'verifyKeystore',async () => {});
  t.mock.method(host,'runJava',async () => ({code:2,stdout:'untrusted signer error'}));
  return {temp,app,output,options,key,java,apksigner};
}

test('external passwords are two stdin records, and raw tool output is never propagated', async t => {
  const {options,key,java,apksigner} = await fixture(t);
  const tools = await prepareExternal(options,key);
  await assert.rejects(signExternal(options,key,tools,'in.apk','out.apk','com.fixture'),
    {code:'EXTERNAL_SIGN',message:'EXTERNAL_SIGN'});
  const {input,...call} = host.runJava.mock.calls[0].arguments[0];
  assert.equal(input,key.storePassword+'\n'+key.keyPassword+'\n');
  assert.equal(call.java,java);
  assert.deepEqual(call.args,['-jar',apksigner,'sign','--ks',key.file,'--ks-type','JKS',
    '--ks-key-alias','custom-alias','--ks-pass','stdin','--key-pass','stdin','--pass-encoding','UTF-8',
    '--v2-signing-enabled','true','--in','in.apk','--out','out.apk']);
  assert.doesNotMatch(JSON.stringify(call),/dummy/);
});

test('refuses mixed choices, malformed credentials or replacement of a store or signing tool', async t => {
  const {options,key,apksigner} = await fixture(t);
  for (const change of [{storePassword:'a\nb'},{keyPassword:'a\rb'},{storeType:'other'},
    {fingerprint:'unknown'},{alias:''}])
    await assert.rejects(prepareExternal(options,{...key,...change}),{code:'INVALID'});
  await assert.rejects(prepareExternal({...options,signingConfig:'beta'},key),{code:'INVALID'});
  const tools = await prepareExternal(options,key);
  await fs.appendFile(apksigner,'changed');
  await assert.rejects(signExternal(options,key,tools),{code:'EXTERNAL_TOOLS'});
  host.verifyKeystore.mock.mockImplementation(async () => {throw Error('changed');});
  await assert.rejects(signExternal(options,key,tools),{code:'EXTERNAL_CHANGED'});
  assert.equal(host.runJava.mock.callCount(),0);
});

test('verified artifacts have distinct names and cannot escape the selected module through a junction', async t => {
  const {options,output,app,temp} = await fixture(t);
  const signed = path.join(temp,'signed.apk');
  await fs.writeFile(signed,'fixture');
  const outside = path.join(temp,'outside');
  await fs.mkdir(outside);
  await fs.symlink(outside,path.join(app,'build'),'junction');
  await assert.rejects(publishSigned(options,output,signed),{code:'EXTERNAL_OUTPUT'});
  assert.deepEqual(await fs.readdir(outside),[]);
  await fs.unlink(path.join(app,'build'));
  const first = await publishSigned(options,output,signed);
  const second = await publishSigned(options,output,signed,{version:'1.2/不可信',signerSha256:'a'.repeat(64)});
  assert.notEqual(first,second);
  assert.match(path.basename(second),/^prowise_t2Release-v1\.2_不可信-\d{8}-a{12}-[a-f0-9-]{36}\.apk$/);
  assert.equal(path.dirname(first),path.join('app','build','outputs','veylo-signed'));
  assert.equal(await fs.readFile(path.join(options.root,first),'utf8'),'fixture');
  const name = 'XbhPlatformMiddleWare_mg520_5.2.0.781_18e28330c.apk';
  const named = await publishSigned(options,output,signed,{},name);
  const again = await publishSigned(options,output,signed,{},name);
  assert.equal(path.basename(named),name);
  assert.equal(path.basename(again),name);
  assert.notEqual(path.dirname(named),path.dirname(again));
  assert.equal(await fs.readFile(path.join(options.root,named),'utf8'),'fixture');
  await assert.rejects(publishSigned(options,output,signed,{},'../escape.apk'),{code:'EXTERNAL_OUTPUT'});
});

test('Gradle only sees the disposable unsigned build location, not external signing material', async t => {
  const {options,key,output} = await fixture(t);
  const win = process.platform === 'win32';
  await fs.writeFile(path.join(options.root,win ? 'gradlew.bat' : 'gradlew'),
    (win ? '@echo off\n' : '') + '"' + process.execPath + '" fixture.cjs ' + (win ? '%*' : '"$@"') + '\n');
  await fs.writeFile(path.join(options.root,'fixture.cjs'),[
    "const fs=require('node:fs');",
    "const args=process.argv.slice(2);",
    "const source=fs.readFileSync(args.at(-1),'utf8');",
    "const envMatches=Object.values(process.env).some(v=>v.includes('first dummy')||v.includes('second dummy'));",
    "fs.writeFileSync('seen.json',JSON.stringify({source,args,envMatches}));",
    "console.log('> Task :app:packageProwise_t2Release UP-TO-DATE');"
  ].join('\n'));
  await fs.mkdir(output,{recursive:true});
  const previous = path.join(output,'app-release.apk');
  await fs.writeFile(previous,'unchanged');
  await assert.rejects(runBuild({...options,externalSigning:key}),{code:'APK'});
  const seen = JSON.parse(await fs.readFile(path.join(options.root,'seen.json'),'utf8'));
  assert.equal(seen.envMatches,false);
  assert.doesNotMatch(JSON.stringify(seen), /dummy|custom-alias|fake\.jks|storePassword|keyPassword|test-identity/);
  assert.match(seen.source,/p\.layout\.buildDirectory\.set\(scratch\)/);
  assert.match(seen.source,/clearSigning\(android\.buildTypes\.getByName\('release'\)\)/);
  assert.match(seen.source,/prowise_t2/);
  assert.equal(await fs.readFile(previous,'utf8'),'unchanged');
  assert.equal(host.runJava.mock.callCount(),0);
  await assert.rejects(fs.stat(seen.args.at(-1)),{code:'ENOENT'});
});
