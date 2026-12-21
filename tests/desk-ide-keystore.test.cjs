'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomBytes, createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { inspectKeystore, verifyKeystore, signingTools, runJava } = require('../electron/lib/desk-ide-keystore.cjs');
const suffix = process.platform === 'win32' ? '.exe' : '';

async function temporary(t) {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-key-test-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  return dir;
}

test('only fixed host paths are used for signing, excluding project and junction tools', async t => {
  const dir = await temporary(t);
  const root = path.join(dir,'project');
  async function write(...parts) {
    const file = path.join(...parts);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,'JAVA_VERSION="17.0.1"');
    return file;
  }
  const jdk = path.join(dir,'jdk');
  const java = await write(jdk,'bin','java'+suffix);
  await write(jdk,'bin','javac'+suffix);
  await write(jdk,'release');
  const jar = (home,version) => write(home,'build-tools',version,'lib','apksigner.jar');
  await jar(root,'100.0.0');
  await jar(dir,'9.0.0');
  const apksigner = await jar(dir,'36.0.0');
  await fs.symlink(path.join(root,'build-tools','100.0.0'),path.join(dir,'build-tools','99.0.0'),'junction');
  const env = {JAVA_HOME:jdk,ANDROID_HOME:root,ANDROID_SDK_ROOT:dir};
  assert.deepEqual(await signingTools({root},env),{java,apksigner});
  await assert.rejects(signingTools({root},{...env,ANDROID_SDK_ROOT:undefined}),{code:'KEYSTORE_TOOLS'});
  await assert.rejects(signingTools({root:jdk},env),{code:'KEYSTORE_TOOLS'});
});

test('invalid input and cancellation cannot reach the JDK', async () => {
  const file = 'relative.jks';
  await assert.rejects(inspectKeystore({file,storePassword:'invalid\nline'}),{code:'KEYSTORE_PASSWORD'});
  await assert.rejects(inspectKeystore({file,storePassword:'unused'}),{code:'KEYSTORE'});
  await assert.rejects(inspectKeystore({signal:AbortSignal.abort()}),{code:'STALE'});
  await assert.rejects(runJava({signal:AbortSignal.abort()}),{code:'STALE'});
});

for (const [storeType,ext] of [['JKS','.jks'],['PKCS12','.keystore']]) {
  test(storeType+' lists only private entries, verifies the public SHA-256 and fences changed files', async t => {
    const home = process.env.JAVA_HOME;
    if (!home) return t.skip('Requires a local JDK 11+');
    const release = await fs.readFile(path.join(home,'release'),'utf8').catch(() => '');
    if (!(Number(/^JAVA_VERSION="(\d+)/m.exec(release)?.[1]) >= 11)) return t.skip('Requires a local JDK 11+');
    const dir = await temporary(t);
    const file = path.join(dir,'test store'+ext), alias = 'qa signer';
    const storePassword = randomBytes(16).toString('hex');
    const keytool = args => new Promise((resolve,reject) => {
      const child = execFile(path.join(home,'bin','keytool'+suffix),[...args,'-storetype',storeType,'-keystore',file],
        {cwd:dir,encoding:'buffer',timeout:30000,windowsHide:true,env:{SystemRoot:process.env.SystemRoot,TEMP:dir,TMP:dir}},
        (error,stdout) => error ? reject(Error('Test keytool failed')) : resolve(stdout));
      child.stdin.on('error',() => {});
      child.stdin.end(storePassword+'\n'+storePassword+'\n\n');
    });
    await keytool(['-genkeypair','-alias',alias,'-keyalg','EC','-dname','CN=Throwaway','-validity','1']);
    const certificate = await keytool(['-exportcert','-alias',alias]);
    const fingerprint = createHash('sha256').update(certificate).digest('hex');
    const certPath = path.join(dir,'public.cer');
    await fs.writeFile(certPath,certificate);
    await keytool(['-importcert','-noprompt','-file',certPath,'-alias','public only']);
    const result = await inspectKeystore({file,storePassword,root:dir});
    assert.deepEqual(result.aliases,[{alias,fingerprint}]);
    assert.equal(result.storeType,storeType);
    assert.ok(!JSON.stringify(result).includes(storePassword));
    await verifyKeystore({file,identity:result.identity});
    await assert.rejects(inspectKeystore({file,storePassword:'wrong password',root:dir}),{code:'KEYSTORE_PASSWORD'});
    await fs.appendFile(file,'changed');
    await assert.rejects(verifyKeystore({file,identity:result.identity}),{code:'STALE'});
  });
}
