'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const host = require('./desk-ide-keystore.cjs');
const { inspectFile, apkName, apkFolder } = require('./desk-ide-build-apk.cjs');

const refuse = code => { throw Object.assign(Error(code), {code}); };
const field = value => typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\x00-\x1f\x7f]/.test(value);

async function toolIdentity({root,studio}) {
  try {
    const {java,apksigner} = await host.signingTools({root,studio});
    const stats = await Promise.all([java,apksigner].map(file => fs.lstat(file)));
    const identity = stats.map(s => [s.dev,s.ino,s.size,s.ctimeMs,s.mtimeMs].join(':')).join('/');
    return {java,apksigner,identity};
  } catch { refuse('EXTERNAL_TOOLS'); }
}

async function unchanged({file,identity}) {
  try { await host.verifyKeystore({file,identity}); }
  catch { refuse('EXTERNAL_CHANGED'); }
}

async function prepareExternal(options,key) {
  if (options.signingConfig || !['JKS','PKCS12'].includes(key.storeType) || !field(key.alias) ||
      !field(key.storePassword) || !field(key.keyPassword) || !field(key.identity) ||
      typeof key.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(key.fingerprint)) refuse('INVALID');
  await unchanged(key);
  return toolIdentity(options);
}

async function signExternal({root,studio,signal}, key, tools, input, output, expectedPackage) {
  await unchanged(key);
  const current = await toolIdentity({root,studio});
  if (current.java !== tools.java || current.apksigner !== tools.apksigner ||
      current.identity !== tools.identity) refuse('EXTERNAL_TOOLS');
  // No shell, project settings, Gradle process or command-line password.
  // apksigner consumes the store password first and the key password second.
  const args = ['-jar',tools.apksigner,'sign','--ks',key.file,'--ks-type',key.storeType,
    '--ks-key-alias',key.alias,'--ks-pass','stdin','--key-pass','stdin','--pass-encoding','UTF-8',
    '--v2-signing-enabled','true','--in',input,'--out',output];
  try {
    const {code} = await host.runJava({java:tools.java,args,signal,timeoutMs:120000,
      input:key.storePassword + '\n' + key.keyPassword + '\n'});
    if (code !== 0) refuse('EXTERNAL_SIGN');
  } catch (error) {
    if (signal.aborted) refuse('STALE');
    refuse(error.code === 'KEYSTORE_TOOLS' ? 'EXTERNAL_TOOLS' : 'EXTERNAL_SIGN');
  }
  await unchanged(key);
  try {
    const verified = await inspectFile(output, expectedPackage, key.fingerprint, signal);
    return {...verified, signerSha256:key.fingerprint};
  } catch (error) {
    if (signal.aborted) refuse('STALE');
    if (['SIGNING','SIGNING_V1','PACKAGE_MISMATCH'].includes(error.code)) throw error;
    refuse('EXTERNAL_SIGN');
  }
}

// Create a separate, unique artifact. Never follow a project junction or
// replace a Gradle-managed output, even if the same variant was just built.
async function publishSigned({root,variant},base,signed,result={},name) {
  try {
    let dir = path.resolve(base,'../../..');
    if (await fs.realpath(dir) !== dir) refuse('EXTERNAL_OUTPUT');
    for (const part of ['build','outputs','veylo-signed']) {
      dir = path.join(dir,part);
      await fs.mkdir(dir).catch(error => { if (error.code !== 'EEXIST') throw error; });
      if (await fs.realpath(dir) !== dir || !(await fs.lstat(dir)).isDirectory()) refuse('EXTERNAL_OUTPUT');
    }
    const id = randomUUID();
    if (name !== undefined) {
      const folder = apkFolder(id, variant, name);
      if (!folder) refuse('EXTERNAL_OUTPUT');
      dir = path.join(dir,folder);
      await fs.mkdir(dir);
      if (await fs.realpath(dir) !== dir || !(await fs.lstat(dir)).isDirectory()) refuse('EXTERNAL_OUTPUT');
    }
    const file = path.join(dir,name ?? apkName({variant},result,id));
    await fs.copyFile(signed,file,fs.constants.COPYFILE_EXCL);
    return path.relative(root,file);
  } catch { refuse('EXTERNAL_OUTPUT'); }
}

module.exports = { prepareExternal, signExternal, publishSigned };
