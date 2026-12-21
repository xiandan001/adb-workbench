'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { statements, appliedFile, validPath } = require('./desk-ide-discovery.cjs');

const unsafe = (reason='UNSUPPORTED') => { throw Error(reason); };
const optional = file => fs.lstat(file).catch(error => error.code === 'ENOENT' ? null : unsafe());
const digest = data => createHash('sha256').update(data).digest('hex');

// Resolve the same literal scripts as discovery, including nested blocks.
// An unresolved apply-from must not silently become reusable approval.
function references(bytes,base,dir) {
  const rows = statements(new TextDecoder('utf-8',{fatal:true}).decode(bytes),null);
  if (!rows) unsafe();
  const files = new Set();
  while (rows.length) {
    const {words,children} = rows.pop();
    if (children) for (const child of children) rows.push(child);
    const index = words.indexOf('apply');
    if (index >= 0 && words[index + (words[index+1] === '(' ? 2 : 1)] === 'from') {
      const file = appliedFile(words.slice(index),base,dir);
      if (!file) unsafe('DYNAMIC');
      files.add(file);
    }
    // Custom version catalogs can reside outside the standard gradle/ folder.
    if (words[0] === 'from' && words.includes('files')) {
      for (const token of words) {
        if (!/\.toml['"]$/i.test(token)) continue;
        const name = /^(['"])([^'"$\\\r\n]+)\1$/.exec(token)?.[2];
        if (!name || !validPath(name.replace(/^(?:\.\.?\/)+/,''),'/')) unsafe();
        files.add(path.resolve(dir,name));
      }
    }
    if (words[0] === 'includeBuild') unsafe('COMPOSITE');
  }
  return files;
}

async function read(file,stat) {
  if (!stat.isFile() || stat.nlink !== 1 || await fs.realpath(file) !== file) unsafe();
  const handle = await fs.open(file,'r');
  try {
    const bytes = Buffer.alloc(stat.size);
    if ((await handle.read(bytes)).bytesRead !== stat.size) unsafe();
    const current = await handle.stat();
    if (current.dev !== stat.dev || current.ino !== stat.ino || current.nlink !== 1 ||
        current.size !== stat.size || current.ctimeMs !== stat.ctimeMs || current.mtimeMs !== stat.mtimeMs) unsafe();
    return bytes;
  } finally { await handle.close(); }
}

// Fingerprint only build configuration, never ordinary source or Gradle output.
// Missing optional inputs contribute nothing until created. All other read errors
// disable reuse of the approval, without disclosing any path or file contents.
async function buildFingerprint(root,moduleDir = '',signal,diagnostic) {
  const records = new Map(), dirs = new Map(), visited = new Set();
  let budget = 16*1024*1024, entries = 0;
  function check() {
    if (signal?.aborted || budget < 0 || entries > 2048 || visited.size > 512) unsafe();
  }
  async function directory(dir) {
    check();
    if (dirs.has(dir)) return dirs.get(dir);
    const relative = path.relative(root,dir);
    if (path.isAbsolute(relative) || relative.split(path.sep).includes('..')) unsafe();
    if (dir !== root && !await directory(path.dirname(dir))) return false;
    const stat = await optional(dir);
    if (stat && (!stat.isDirectory() || await fs.realpath(dir) !== dir)) unsafe();
    dirs.set(dir,!!stat);
    return !!stat;
  }
  async function include(file,base,dir) {
    // The same script may resolve a different relative path in each Project.
    const id = dir + '\0' + file;
    if (visited.has(id)) return;
    visited.add(id);
    if (!await directory(path.dirname(file))) return;
    const stat = await optional(file);
    if (!stat) return;
    const script = /\.gradle(?:\.kts)?$/i.test(file);
    if (stat.size > (script ? 256*1024 : 4*1024*1024)) unsafe();
    budget -= stat.size;
    check();
    const bytes = await read(file,stat);
    check();
    records.set(path.relative(root,file),digest(bytes));
    if (script) {
      for (const next of references(bytes,base,dir)) await include(next,base,dir);
    }
  }
  async function collect(folder,base,source = false,depth = 0) {
    if (depth > 24) unsafe();
    if (!await directory(folder)) return;
    for await (const entry of await fs.opendir(folder)) {
      entries++;
      check();
      const file = path.join(folder,entry.name);
      if (source && entry.isDirectory()) await collect(file,base,true,depth+1);
      else if (source || /\.(?:toml|properties)$/i.test(entry.name)) await include(file,base,base);
    }
  }
  async function project(base,dir) {
    const inputs = ['build.gradle','build.gradle.kts','gradle.properties','local.properties'];
    if (dir === base) {
      inputs.push('settings.gradle','settings.gradle.kts');
      await collect(path.join(dir,'gradle'),base);
    }
    for (const name of inputs) await include(path.join(dir,name),base,dir);
  }
  try {
    if (typeof root !== 'string' || !path.isAbsolute(root) || /^[\\/]{2}/.test(root) || path.dirname(root) === root ||
        typeof moduleDir !== 'string' || (moduleDir && !validPath(moduleDir,'/')) || !await directory(root)) return null;
    await project(root,root);
    if (moduleDir) await project(root,path.join(root,moduleDir));
    for (const name of ['gradlew','gradlew.bat','gradle/wrapper/gradle-wrapper.jar','gradle/wrapper/gradle-wrapper.properties'])
      await include(path.join(root,name),root,root);
    const buildSrc = path.join(root,'buildSrc');
    if (await directory(buildSrc)) {
      await project(buildSrc,buildSrc);
      await collect(path.join(buildSrc,'src','main'),buildSrc,true);
    }
    check();
    return digest(JSON.stringify(['gradle-inputs-v1',root,moduleDir,[...records].sort()]));
  } catch(error) { diagnostic?.(error.message);return null; }
}

module.exports = { buildFingerprint };
