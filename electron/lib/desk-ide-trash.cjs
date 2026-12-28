'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { apkFolder } = require('./desk-ide-build-apk.cjs');
const { createHash } = require('node:crypto');

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const skip = state => ({ state, bytes:0 });
const validParts = parts => parts.length <= 8 && parts.join('/').length <= 240 &&
  parts.every(part => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(part) &&
    !/\.$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part));

// Only snapshot() and publishSigned() own these paths. Gradle may map a
// module to a directory different from its logical name.
function target({ id, root, module, variant, apk, size, sha256, externalAlias }) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || /^[\\/]{2}|\p{Cc}/u.test(root) ||
      path.dirname(root) === root || path.resolve(root) !== root ||
      (process.platform === 'win32' && !/^[a-z]:\\[^:]*$/i.test(root)) ||
      typeof module !== 'string' || !module.startsWith(':') || (module !== ':' && !validParts(module.slice(1).split(':'))) ||
      typeof variant !== 'string' || !/^[A-Za-z]\w{0,99}$/.test(variant) ||
      typeof id !== 'string' || !uuid.test(id.slice(0,36)) || !/^:(?:0|[1-9]\d{0,3})$/.test(id.slice(36)) ||
      Number(id.slice(37)) >= 1024 || typeof apk !== 'string' || apk.length > 1024 || (path.sep === '/' && apk.includes('\\')) ||
      !Number.isSafeInteger(size) || size < 1 || size > 0xffffffff ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) return;
  const parts = apk.split(/[\\/]/);
  const name = parts.pop();
  const job = id.slice(0,36), slot = Number(id.slice(37))+1;
  const leaf = parts.at(-1);
  if (parts.at(-3)==='veylo-batch' && parts.at(-2)===job) {
    if (!leaf || leaf!==apkFolder(slot,variant,name)) return;
    parts.splice(-2);
  } else if (parts.at(-2)==='veylo-signed') {
    const unique = leaf.slice(0,36);
    if (typeof externalAlias!=='string'||!externalAlias.trim()||!uuid.test(unique)||
        leaf!==apkFolder(unique,variant,name)) return;
    parts.pop();
  } else {
    // Old flat snapshots remain removable only under their original strict names.
    const prefix = variant.slice(0,40) + '-v';
    if (!name.startsWith(prefix) || !name.endsWith('.apk')) return;
    let suffix;
    if (leaf === 'veylo-signed') {
      if (typeof externalAlias !== 'string' || !externalAlias.trim() || !uuid.test(name.slice(-40,-4))) return;
      suffix = '-' + name.slice(-40);
    } else {
      if (parts.pop() !== job || parts.at(-1) !== 'veylo-batch') return;
      suffix = '-' + slot + '-' + job.slice(0,8) + '.apk';
    }
    if (!name.endsWith(suffix) || !/^[\p{L}\p{N}_.-]{1,40}-\d{8}-[\w-]{1,40}$/u.test(name.slice(prefix.length,-suffix.length))) return;
  }
  if (parts.at(-2) !== 'outputs' || parts.at(-3) !== 'build' || !validParts(parts.slice(0,-3))) return;
  return path.join(root,apk);
}

function check(signal) {
  if (signal?.aborted) throw Object.assign(Error('STALE'), {code:'STALE'});
}

function identity(stat) {
  if (!stat.isFile() || stat.nlink !== 1n) return;
  return [stat.dev,stat.ino,stat.size,stat.ctimeNs,stat.mtimeNs].join(':');
}

async function inspectFile(file, { root, size, sha256 }, signal, verify, stamp) {
  if (!file) return skip('unsafe');
  try {
    let dir = root;
    for (const part of ['',...path.relative(root,path.dirname(file)).split(path.sep)]) {
      dir = path.join(dir,part);
      if (!(await fs.lstat(dir)).isDirectory()) return skip('unsafe');
    }
    const stat = await fs.lstat(file,{bigint:true});
    const current = identity(stat);
    if (!current || await fs.realpath(file) !== file) return skip('unsafe');
    if (stat.size !== BigInt(size) || (stamp !== undefined && current !== stamp)) return skip('changed');
    if (verify) {
      check(signal);
      const handle = await fs.open(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try {
        if (identity(await handle.stat({bigint:true})) !== current) return skip('changed');
        const hash = createHash('sha256');
        const stream = handle.createReadStream({ signal, highWaterMark:256*1024, end:size-1 });
        for await (const chunk of stream) hash.update(chunk);
        if (hash.digest('hex') !== sha256) return skip('changed');
      } finally { await handle.close(); }
      return inspectFile(file,{root,size,sha256},signal,false,current);
    }
    return { state:'ready', bytes:size, stamp:current };
  } catch (error) {
    check(signal);
    return skip(error.code === 'ENOENT' ? 'missing' : 'unsafe');
  }
}

async function inspectApk(row, { signal, verify = false } = {}) {
  check(signal);
  const result = await inspectFile(target(row),row,signal,verify);
  check(signal);
  return result;
}

async function trashApk(row, { signal, guard, trash, stamp, beforeTrash } = {}) {
  check(signal);
  guard?.();
  const file = target(row);
  const result = await inspectFile(file,row,signal,true,stamp);
  check(signal);
  if (result.state !== 'ready') return result;
  if (beforeTrash) {
    // A duplicate's keeper may disappear while hashing. The candidate may
    // also change while the caller verifies that keeper.
    const keep = await beforeTrash();
    check(signal);
    guard?.();
    if (keep === false) return skip('changed');
    const current = await inspectFile(file,row,signal,false,result.stamp);
    check(signal);
    if (current.state !== 'ready') return current;
  }
  guard?.();
  // Windows may report a late shell error even after moving the file.
  // Observe only this path: never retry trash, unlink, or touch a replacement.
  let accepted = true;
  try { await trash(file); } catch { accepted = false; }
  const remaining = await fs.lstat(file).catch(error => error.code === 'ENOENT' ? null : error);
  if (remaining !== null) return skip('failed');
  return accepted ? { state:'trashed', bytes:result.bytes } : skip('missing');
}

module.exports = { inspectApk, trashApk };
