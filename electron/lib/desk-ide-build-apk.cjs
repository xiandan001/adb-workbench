'use strict';
const fs = require('node:fs/promises');
const { createReadStream, openAsBlob } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { directory, entryData, parseManifest } = require('./desk-ide-shared.cjs');
const { verifySigner } = require('./desk-ide-build-signing.cjs');

const refuse = (code = 'APK') => { throw Object.assign(new Error(code), { code }); };
const validPackage = name => typeof name === 'string' && name.length <= 200 &&
  /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(name);

// Keep the AGP filename intact. Put the discriminator in the parent
// directory so two channels named app-release.apk never overwrite each other.
function apkFolder(slot,variant,name) {
  if (typeof name !== 'string' || name.length > 255 || !/^.+\.apk$/i.test(name) ||
      /[\\/:*?"<>|\p{Cc}]/u.test(name) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)) return '';
  const tag = createHash('sha256').update(variant+'\0'+name).digest('hex').slice(0,12);
  return slot+'-'+tag;
}

function apkName({variant,signingConfig},result,id){
  const safe = value => String(value||'').replace(/[^\p{L}\p{N}_.-]+/gu,'_').slice(0,40);
  const now = new Date();
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('');
  const signer = safe(signingConfig) || safe(result.signerSha256?.slice(0,12)) || 'default';
  return [safe(variant),'v'+(safe(result.version)||'unknown'),date,signer,id].join('-')+'.apk';
}

async function identity(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || await fs.realpath(file) !== file) refuse();
  return { stamp:[stat.dev, stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size].join(':'),
    size:stat.size, modified:stat.mtimeMs };
}

// Visit only output directories compatible with the selected flavor/buildType.
// The exact variant comes from AGP, never from guessing a filename or newest APK.
async function outputs(base, variant, signal, root, {module,flavorNames,buildType} = {}) {
  const files = new Map(), metadata = [], redirected = [];
  const dirs = [{dir:base, key:''}];
  let remaining = 1024;
  while (dirs.length) {
    if (signal.aborted) refuse('STALE');
    const {dir,key} = dirs.pop();
    const real = await fs.realpath(dir).catch(error => {
      if (error.code !== 'ENOENT') refuse();
    });
    if (!real) continue;
    if (real !== dir) refuse();
    const handle = await fs.opendir(dir);
    for await (const entry of handle) {
      if (--remaining < 0) refuse();
      const file = path.join(dir, entry.name);
      const next = key + entry.name.toLowerCase();
      if (entry.isDirectory() && variant.toLowerCase().startsWith(next)) dirs.push({dir:file,key:next});
      if (entry.name === 'output-metadata.json') metadata.push(file);
      if (/\.apk$/i.test(entry.name)) files.set(file, await identity(file));
    }
  }
  // Limit redirected outputs to the requested module, flavors and build type.
  // A signing scratch directory must never fall back to project artifacts.
  const kind = buildType || /(Release|Debug|^release|^debug)$/.exec(variant)?.[1].toLowerCase();
  let custom;
  if (root && kind && base.startsWith(root + path.sep) && /^[a-zA-Z0-9_]+$/.test(kind)) {
    const mod = module?.split(':').at(-1) || path.basename(path.resolve(base,'../../..'));
    const flavor = flavorNames?.join('_') || variant.slice(0,-kind.length) || 'default';
    const out = path.join(root,'out'), shared = path.join(out,kind);
    const candidates = [shared];
    if (/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(flavor) && !flavor.endsWith('.')) {
      if (/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(mod) && !mod.endsWith('.'))
        candidates.push(path.join(out,mod,flavor,kind));
      candidates.push(path.join(out,flavor,kind));
    }
    for (const dir of candidates) {
      if (signal.aborted) refuse('STALE');
      const real = await fs.realpath(dir).catch(() => null);
      if (real !== dir) continue;
      const handle = await fs.opendir(dir);
      for await (const entry of handle) {
        if (signal.aborted) refuse('STALE');
        if (--remaining < 0) refuse();
        if (!entry.isFile()) continue;
        const file = path.join(dir, entry.name);
        if (entry.name === 'output-metadata.json') {
          if (dir === shared) custom = file;
          redirected.push(file);
        }
        if (/\.apk$/i.test(entry.name)) files.set(file, await identity(file));
      }
    }
  }
  return {files,metadata,custom,redirected};
}

async function select({files,metadata}, variant) {
  let result;
  for (const file of metadata) {
    if ((await identity(file)).size > 256 * 1024) refuse();
    const info = JSON.parse(await fs.readFile(file, 'utf8'));
    if (info.variantName !== variant) continue;
    if (result || info.artifactType?.type !== 'APK' || !validPackage(info.applicationId) ||
      !Array.isArray(info.elements) || !info.elements.length) refuse();
    const [element] = info.elements;
    if (info.elements.length !== 1 || !['SINGLE','UNIVERSAL'].includes(element.type) || element.filters?.length) refuse('SPLIT');
    const name = element.outputFile;
    if (typeof name !== 'string' || /[\\/:\p{Cc}]/u.test(name) || !/\.apk$/i.test(name)) refuse();
    const apk = path.join(path.dirname(file), name);
    const stat = files.get(apk);
    if (!stat?.size || stat.size > 0xffffffff) refuse();
    result = {apk,stat,packageName:info.applicationId};
  }
  return result;
}

async function inspectFile(file, expectedPackage, signer, signal) {
  const before = await identity(file);
  if (!before.size || before.size > 0xffffffff) refuse();
  const blob = await openAsBlob(file);
  const metadata = await directory(blob);
  const manifest = parseManifest(await entryData(blob, metadata.entries.find(e => e.name === 'AndroidManifest.xml')));
  if (/^<manifest [^>]*\bsplit=/.test(manifest.xml)) refuse('SPLIT');
  if (manifest.packageName !== expectedPackage) refuse('PACKAGE_MISMATCH');
  const signing = await verifySigner(blob, metadata, signer, signal);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, {signal, highWaterMark:256*1024})) hash.update(chunk);
  if ((await identity(file)).stamp !== before.stamp || blob.size !== before.size) refuse();
  const version = manifest.versionName || manifest.versionCode;
  return {packageName:manifest.packageName, version:version?.slice(0,80), size:before.size, sha256:hash.digest('hex'),...signing};
}

async function inspect(options) {
  const {base,variant,signal,before,started,upToDate,root,packageName,copy,signer} = options;
  try {
    const current = await outputs(base, variant, signal, root, options);
    const result = await select(current, variant) ||
      await select({files:current.files,metadata:current.redirected}, variant);
    if (!result) refuse();
    const {apk,stat} = result;
    const unchanged = before.files.get(apk)?.stamp === stat.stamp;
    if (unchanged ? !upToDate : stat.modified < started - 2000) refuse();
    if (packageName && packageName !== result.packageName) refuse('PACKAGE_MISMATCH');
    // adb may queue behind another operation. Install exactly the bytes examined
    // here, even if Android Studio rebuilds the same variant while waiting.
    if (copy) await fs.copyFile(apk, copy, fs.constants.COPYFILE_EXCL);
    const info = await inspectFile(copy || apk, result.packageName, signer, signal);
    if ((await identity(apk)).stamp !== stat.stamp || info.size !== stat.size) refuse();
    return {apk:path.relative(root,apk), ...info};
  } catch (error) {
    if (signal.aborted) refuse('STALE');
    if (['SPLIT','PACKAGE_MISMATCH','SIGNING','SIGNING_V1'].includes(error.code)) throw error;
    refuse();
  }
}

module.exports = { validPackage, outputs, inspect, inspectFile, apkName, apkFolder };
