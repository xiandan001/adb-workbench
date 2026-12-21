'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { sign, X509Certificate } = require('node:crypto');
const { zipSync } = require('fflate');
const { mobileIdentity } = require('../electron/lib/lab-identity.cjs');
const { runBuild } = require('../electron/lib/desk-ide-build.cjs');
const { certificate, overrideRequested, verifySigner } = require('../electron/lib/desk-ide-build-signing.cjs');
const { directory } = require('../src/shared/studioApk.js');
const { apkContentDigest } = require('../src/shared/apkIntegrity.js');

const target = {module:':app',variant:'prowise_t2Release',flavor:'prowise_t2',buildType:'release',signingConfig:'test-beta'};

test('a signing choice is scoped to an exact build type and combined flavor', () => {
  assert.equal(overrideRequested(target),true);
  assert.equal(overrideRequested({...target,signingConfig:''}),false);
  assert.equal(overrideRequested({variant:'release',buildType:'release',signingConfig:'_other'}),true);
  for (const invalid of [{buildType:'debug'},{flavor:'other'},{variant:'prowise_t2Debug'},
    {signingConfig:'evil()'},{signingConfig:'abc;cmd'},{signingConfig:'a'.repeat(65)},{signingConfig:42}])
    assert.throws(() => overrideRequested({...target,...invalid}),{code:'INVALID'});
});

async function tempDir(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-signing-'));
  t.after(() => fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  return root;
}

test('a wrapper that ignores the one-time init script cannot silently use the default signature', async t => {
  const root = await tempDir(t);
  await fs.mkdir(path.join(root,'app'));
  const win = process.platform === 'win32';
  await fs.writeFile(path.join(root,win ? 'gradlew.bat' : 'gradlew'),
    (win ? '@echo off\n' : '') + '"' + process.execPath + '" fixture.cjs ' + (win ? '%*' : '"$@"') + '\n');
  await fs.writeFile(path.join(root,'fixture.cjs'),[
    "const fs = require('node:fs');",
    "const args = process.argv.slice(2);",
    "fs.writeFileSync('args.json',JSON.stringify(args));",
    "fs.writeFileSync('script.txt',fs.readFileSync(args.at(-1)));",
    'console.log("sensitive signing diagnostic");',
    'console.log("> Task :app:packageProwise_t2Release UP-TO-DATE");'
  ].join('\n'));
  const events = [];
  await assert.rejects(runBuild({...target,root,deploy:false,signal:new AbortController().signal,
    verifyFiles:async () => {},progress:event => events.push(event)}),{code:'SIGNING'});
  const args = JSON.parse(await fs.readFile(path.join(root,'args.json'),'utf8'));
  assert.deepEqual(args.slice(0,-1),[':app:assembleProwise_t2Release','--console=plain','--no-daemon',
    '--no-configuration-cache','--init-script']);
  assert.ok(path.relative(root,args.at(-1)).startsWith('..'));
  await assert.rejects(fs.stat(args.at(-1)),{code:'ENOENT'});
  assert.doesNotMatch(JSON.stringify(events),/sensitive|test-beta/);
  const source = await fs.readFile(path.join(root,'script.txt'),'utf8');
  assert.match(source,/p.path != ':app'/);
  assert.match(source,/v.name != 'prowise_t2Release'/);
  assert.match(source,/signingConfigs.findByName\('test-beta'\)/);
  assert.match(source,/v.signingConfig.setConfig\(selected\)/);
  assert.doesNotMatch(source,/keyPassword|getKey\(|println|logger\./);
});

test('proof must be exactly one local public SHA-256 fingerprint',async t => {
  const temp = await tempDir(t);
  const proof = path.join(temp,'certificate.sha256');
  await fs.writeFile(proof,'X'.repeat(64));
  await assert.rejects(certificate(temp),{code:'SIGNING'});
  await fs.writeFile(proof,'a'.repeat(64));
  assert.equal(await certificate(temp),'a'.repeat(64));
  await fs.link(proof,path.join(temp,'other'));
  await assert.rejects(certificate(temp),{code:'SIGNING'});
});

// Ephemeral signer, never a local keystore. Exercise the actual v2 content
// digest as well as the signer fingerprint, including cached previous outputs.
async function signedApk() {
  const {key,cert} = await mobileIdentity('127.0.0.1');
  const certificate = new X509Certificate(cert);
  const publicKey = certificate.publicKey.export({type:'spki',format:'der'});
  const int = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const long = n => Buffer.concat([int(n),int(0)]);
  const field = (...items) => {
    const bytes = Buffer.concat(items);
    return Buffer.concat([int(bytes.length),bytes]);
  };
  const zip = Buffer.from(zipSync({'classes.dex':Buffer.alloc(128,1)}));
  const eocd = zip.length-22, central = zip.readUInt32LE(eocd+16);
  const digest = await apkContentDigest(new Blob([zip]),central,central,eocd,'SHA-256');
  const algorithm = int(0x0201);
  const payload = Buffer.concat([field(field(algorithm,field(digest))),field(field(certificate.raw)),field()]);
  const signature = sign('sha256',payload,key);
  const signers = field(field(field(payload),field(field(algorithm,field(signature))),field(publicKey)));
  const pair = Buffer.concat([long(signers.length+4),int(0x7109871a),signers]);
  const size = long(pair.length+24);
  const block = Buffer.concat([size,pair,size,Buffer.from('APK Sig Block 42')]);
  zip.writeUInt32LE(central+block.length,eocd+16);
  return {bytes:Buffer.concat([zip.subarray(0,central),block,zip.subarray(central)]),
    fingerprint:certificate.fingerprint256.toLowerCase().replaceAll(':','')};
}

test('override rejects a prior signer, a tampered payload and unprovable signatures', async () => {
  const {bytes,fingerprint} = await signedApk();
  const check = async (data,proof) => {
    const blob = new Blob([data]);
    return verifySigner(blob,await directory(blob),proof,new AbortController().signal);
  };
  const verified=await check(bytes,fingerprint);
  assert.equal(verified.signerSha256,fingerprint);
  assert.ok(verified.signerValidFrom<verified.signerValidTo);
  await assert.rejects(check(bytes,'b'.repeat(64)),{code:'SIGNING'});
  bytes[12] ^= 1;
  await assert.rejects(check(bytes,fingerprint),{code:'SIGNING'});
  await assert.rejects(check(zipSync({'classes.dex':bytes}),fingerprint),{code:'SIGNING'});
  await assert.rejects(check(zipSync({'META-INF/old.RSA':bytes}),fingerprint),{code:'SIGNING_V1'});
});
