'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { setImmediate:yieldTurn } = require('node:timers/promises');
const { Zip, ZipDeflate, ZipPassThrough } = require('fflate');
const { statements, projectSettings } = require('./desk-ide-discovery.cjs');

const MiB = 1024 * 1024, chunkSize = 64 * 1024;
const unsafeName = /^[. ]|[. ]$|[\\/:"*?<>|\p{Cc}]|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu;
const excluded = /^(?:java|kotlin|aidl|cpp|jni|test|androidTest|testFixtures|fixtures|generated|build|node_modules)$/i;
const sensitive = /(?:secret|password|passwd|credential|keystore|private[-_]?key|api[-_]?key|access[-_]?key|service[-_]?account|google[-_]?services|(?:^|[-_.])(?:auth|token|signing|keys?|jks|p12|pfx|pem|crt|cer|der|env)(?:[-_.]|$))/i;
const media = /\.(?:png|jpe?g|gif|webp|bmp|avif|ttf|otf|woff2?|ogg|opus|mp3|wav|aac|flac|m4a|mp4|webm|3gp)$/i;
const document = /\.(?:xml|json|txt|csv)$/i;
const privateData = /\0|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:password|passwd|api[-_]?key|private[-_]?key|secret|access[-_]?token|auth[-_]?token|client[-_]?secret|token)["']?\s{0,30}[:=>]|(?:^|\n)\s{0,40}(?:package|import)\s+[\w.]+[.;]/i;

function fail(code='FSCP_RESOURCES') { throw Object.assign(Error(code),{code}); }
function check(signal) { if (signal?.aborted) fail('STALE'); }

async function stat(file) {
  return fs.lstat(file).catch(error=>{ if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error; });
}

// Recheck the file behind the open handle. A project may be rebuilding or
// replacing resources during packaging; never publish an inconsistent read.
async function read(file,limit,signal) {
  check(signal);
  const before = await stat(file);
  if (!before?.isFile() || before.nlink !== 1 || await fs.realpath(file) !== file) return;
  if (before.size > limit) fail();
  const same = value => value?.isFile() && value.nlink === 1 && value.dev === before.dev &&
    value.ino === before.ino && value.size === before.size && value.ctimeMs === before.ctimeMs && value.mtimeMs === before.mtimeMs;
  const handle = await fs.open(file,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (!same(await handle.stat())) fail();
    const bytes = Buffer.allocUnsafe(before.size);
    for (let at=0; at<bytes.length;) {
      check(signal);
      const {bytesRead} = await handle.read(bytes,at,Math.min(chunkSize,bytes.length-at),at);
      if (!bytesRead) fail();
      at += bytesRead;
    }
    if (!same(await handle.stat()) || !same(await stat(file)) || await fs.realpath(file) !== file) fail();
    return bytes;
  } finally { await handle.close(); }
}

async function sources(root,signal) {
  const settings = await read(path.join(root,'settings.gradle'),128*1024,signal)
    ?? await read(path.join(root,'settings.gradle.kts'),128*1024,signal);
  const {modules} = projectSettings(statements(settings?.toString('utf8') || ''));
  const roots = [];
  for (const relative of new Set(modules.values())) {
    check(signal);
    let dir = root;
    const name = path.basename(path.join(root,relative));
    if (unsafeName.test(name) || relative.split('/').some(part=>sensitive.test(part))) continue;
    for (const part of [...relative.split('/').filter(Boolean),'src']) {
      dir = path.join(dir,part);
      if (!(await stat(dir))?.isDirectory()) { dir=null; break; }
    }
    if (dir && await fs.realpath(dir) === dir) roots.push({dir,prefix:name+'/src'});
  }
  return roots;
}

function batchSourceSets(channel,variant) {
  if (channel===undefined && variant===undefined) return;
  if (![channel,variant].every(value=>typeof value==='string' && /^[A-Za-z]\w{0,99}$/.test(value))) fail();
  const sets = new Set(['main',channel,variant]);
  const type = /(?:release|debug)$/i.exec(variant)?.[0];
  if (type) sets.add(type.toLowerCase());
  return sets;
}

async function collect(root,systemUI,signal,sets) {
  const targets = new Map();
  let entries = 0;
  async function walk(dir,prefix,depth) {
    if (depth>24 || prefix.length>900) fail();
    check(signal);
    for await (const entry of await fs.opendir(dir)) {
      check(signal);
      if (++entries>60000) fail();
      const {name} = entry;
      if (!depth && sets && (!entry.isDirectory() || !sets.has(name))) continue;
      if (unsafeName.test(name) || sensitive.test(name)) continue;
      const file = path.join(dir,name), archivePath = prefix+'/'+name;
      if (entry.isDirectory()) {
        if (excluded.test(name) || !depth && /^(?:androidTest|test)(?:[A-Z]|$)|Test$/.test(name)) continue;
        if (systemUI && depth===1 && !['res','assets'].includes(name)) continue;
        if ((await stat(file))?.isDirectory() && await fs.realpath(file)===file) await walk(file,archivePath,depth+1);
      } else if (entry.isFile()) {
        const include = systemUI ? depth===1 && name==='AndroidManifest.xml' ||
          depth>=2 && (media.test(name) || document.test(name)) : name==='custom_config.xml';
        if (!include) continue;
        const key = archivePath.normalize('NFC').toLowerCase();
        if (targets.has(key) || targets.size>=8192) fail();
        targets.set(key,{file,archivePath});
      }
    }
  }
  for (const {dir,prefix} of await sources(root,signal)) await walk(dir,prefix,0);
  return [...targets.values()].sort((a,b)=>a.archivePath<b.archivePath ? -1 : 1);
}

async function containsPrivateData(bytes,signal) {
  for (let at=0; at<bytes.length; at+=chunkSize) {
    check(signal);
    if (privateData.test(bytes.toString('latin1',Math.max(0,at-256),at+chunkSize))) return true;
    if (at+chunkSize<bytes.length) await yieldTurn();
  }
  return false;
}

async function prepareResources({root,packageName,signal,channel,variant}={}) {
  try {
    check(signal);
    if (typeof root!=='string' || !path.isAbsolute(root) || path.dirname(root)===root ||
      /^[\\/]{2}|\p{Cc}/u.test(root) || path.resolve(root)!==root || !(await stat(root))?.isDirectory() ||
      await fs.realpath(root)!==root) fail();
    const targets = await collect(root,packageName==='com.xbh.systemui',signal,batchSourceSets(channel,variant));
    const files = [], parts = [];
    let bytes = 0, budget = 128*MiB;
    const zip = new Zip((error,chunk)=>{
      if (error) fail();
      // Blob snapshots each small piece; avoid copying the full ZIP at end.
      parts.push(new Blob([chunk]));
    });
    for (const {file,archivePath} of targets) {
      const data = await read(file,Math.min(budget,32*MiB),signal);
      if (!data) continue;
      budget -= data.length;
      const text = document.test(file);
      if (text && await containsPrivateData(data,signal)) continue;
      // Zip retains each stream until its directory is written. Reserve a
      // compression window only for larger documents, not thousands of icons/XMLs.
      const stream = text && data.length>=MiB/2 ? new ZipDeflate(archivePath,{level:1}) : new ZipPassThrough(archivePath);
      zip.add(stream);
      for (let at=0;;at+=chunkSize) {
        check(signal);
        const final = at+chunkSize>=data.length;
        stream.push(data.subarray(at,at+chunkSize),final);
        if (final) break;
        await yieldTurn();
      }
      files.push(archivePath);
      bytes += data.length;
    }
    check(signal);
    if (files.length) zip.end();
    return {files,bytes,archive:files.length ? new Blob(parts,{type:'application/zip'}) : null,
      name:'xbhApp-'+Date.now()+'.zip'};
  } catch {
    check(signal);
    fail();
  }
}

module.exports = { prepareResources };
