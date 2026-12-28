'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { statements, validPath } = require('./desk-ide-discovery.cjs');

// Advisory sampling only: no recursion into generated output, tests, links or
// other flavors. A clean sample cannot attest to the compiler's own file view.
const SAMPLE = 8192, MAX_FILES = 160, MAX_ENTRIES = 2400, MAX_MS = 650;

async function directory(root, relative) {
  let dir = root;
  for (const segment of relative.split('/').filter(Boolean)) {
    dir = path.join(dir, segment);
    const stat = await fs.lstat(dir).catch(() => null);
    if (!stat?.isDirectory()) return null;
  }
  return await fs.realpath(dir).catch(() => null) === dir ? dir : null;
}

async function readPrefix(file, limit, metadata = false) {
  let handle;
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || metadata && stat.size > limit || await fs.realpath(file) !== file) return null;
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const current = await handle.stat();
    if (current.dev !== stat.dev || current.ino !== stat.ino || current.nlink !== 1 || current.size !== stat.size) return null;
    const bytes = Buffer.alloc(Math.min(limit, current.size));
    if ((await handle.read(bytes)).bytesRead !== bytes.length) return null;
    return { bytes, partial: current.size > bytes.length };
  } catch { return null; }
  finally { await handle?.close().catch(() => {}); }
}

// Follow only direct, unconditional literal project references. Do not execute
// build scripts, inspect signing inputs, or guess which sibling modules apply.
async function dependencies(dir) {
  const script = await readPrefix(path.join(dir, 'build.gradle'), 65536, true)
    || await readPrefix(path.join(dir, 'build.gradle.kts'), 65536, true);
  const names = new Set();
  if (script) {
    for (const {words, children} of statements(script.bytes.toString('utf8'))) {
      if (words[0] !== 'dependencies') continue;
      for (const row of children || []) {
        const match = /^(?:api|implementation|compileOnly|runtimeOnly)\(?project\((?:path[:=])?['"]:([^'"]+)['"]\)/.exec(row.words.join(''));
        if (match && validPath(match[1], ':')) names.add(match[1].replaceAll(':', '/'));
        if (names.size === 4) return [...names];
      }
    }
  }
  return [...names];
}

function detect(file, {bytes, partial}) {
  // A prefix can stop in the middle of a valid multibyte character.
  if (bytes.length >= 2 && [0xfeff, 0xfffe].includes(bytes.readUInt16BE())) return null;
  const text = new TextDecoder('utf8').decode(bytes, {stream:partial});
  let index = text.search(/\0|[\x01-\x08\x0e-\x1f]{3}/);
  if (index < 0) {
    index = text.indexOf('\uFFFD');
    if (index < 0) return null;
    try { new TextDecoder('utf8', {fatal:true}).decode(bytes, {stream:partial}); return null; }
    catch {
      // Legacy Chinese projects can intentionally compile non-UTF-8 sources.
      // Defer ambiguous text to Gradle rather than rejecting a valid build.
      try { new TextDecoder('gb18030', {fatal:true}).decode(bytes, {stream:partial}); return null; }
      catch { /* Neither supported encoding can read this sample. */ }
    }
  }
  return { code:'SOURCE_ENCODING', file, line:text.slice(0,index).split(/\r\n?|\n/).length,
    message:'Invalid source bytes; check file encoding and authorized access to encrypted files.' };
}

async function sample(root, moduleDir, expired) {
  if (await fs.realpath(root).catch(() => null) !== root) return null;
  const folder = await directory(root, moduleDir);
  if (!folder || expired()) return null;
  const modules = [...new Set([moduleDir, ...await dependencies(folder)])];
  const dirs = [];
  for (const lang of ['java','kotlin','aidl']) {
    for (const name of modules) {
      if (expired()) return null;
      const dir = await directory(root, [name, 'src/main', lang].filter(Boolean).join('/'));
      if (dir) dirs.push({dir, depth:0});
    }
  }
  let entries = 0, files = 0;
  const batch = [];
  async function inspect() {
    const candidates = batch.splice(0);
    const samples = await Promise.all(candidates.map(file => readPrefix(file, SAMPLE)));
    for (const [index, input] of samples.entries()) {
      if (!input) continue;
      const file = path.relative(root, candidates[index]).split(path.sep).join('/');
      const issue = detect(file, input);
      if (issue) return issue;
    }
    return null;
  }
  for (const {dir, depth} of dirs) {
    if (expired()) return null;
    const handle = await fs.opendir(dir).catch(() => null);
    if (!handle) continue;
    for await (const entry of handle) {
      if (expired()) return null;
      if (++entries > MAX_ENTRIES) return inspect();
      if (entry.name.startsWith('.') || /[\\:\x00-\x1f]/.test(entry.name)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 16 && dirs.length < 320) {
        dirs.push({dir:file, depth:depth+1});
      } else if (entry.isFile() && /\.(?:java|kt|aidl)$/.test(entry.name)) {
        batch.push(file);
        if (++files >= MAX_FILES) return inspect();
        if (batch.length >= 4) {
          const issue = await inspect();
          if (issue) return issue;
        }
      }
    }
  }
  return expired() ? null : inspect();
}

async function checkBuildSources(root, module, {signal} = {}) {
  signal?.throwIfAborted();
  const raw = typeof module === 'string' ? module : module?.dir ?? module?.path;
  if (typeof root !== 'string' || !path.isAbsolute(root) || /^[\\/]{2}/.test(root) || path.dirname(root) === root || typeof raw !== 'string') return null;
  if (raw.startsWith(':') && raw !== ':' && !validPath(raw.slice(1), ':')) return null;
  const relative = raw.startsWith(':') ? raw.slice(1).replaceAll(':','/') : raw;
  if (relative && !validPath(relative, '/')) return null;
  const deadline = performance.now() + MAX_MS;
  const expired = () => signal?.aborted || performance.now() >= deadline;
  let timer, cancel;
  const limit = new Promise((resolve,reject) => {
    timer = setTimeout(() => resolve(null), MAX_MS);
    cancel = () => reject(signal.reason);
    signal?.addEventListener('abort', cancel, {once:true});
  });
  try {
    return await Promise.race([sample(root, relative, expired).catch(() => null), limit]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

module.exports = {checkBuildSources};
