'use strict';
const fs = require('node:fs/promises');
const path = require('node:path').win32;

const maxDirectoryEntries = 256;
const agentDirectories = new Set(['download_agent', 'download-agent']);
const invalid = 'FIRMWARE_PRESET_PATH_INVALID';
const missing = 'FIRMWARE_PRESET_ENTRY_NOT_FOUND';
const ambiguous = 'FIRMWARE_PRESET_ENTRY_AMBIGUOUS';
const failure = code => Object.assign(new Error(code), { code });
const reservedName = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
const safeSegment = value => value && !/[<>:"|?*\x00-\x1f\x7f]|[. ]$/.test(value) && !reservedName.test(value);
const comparable = file => path.normalize(file).toLowerCase();

function localInput(value) {
  if (process.platform !== 'win32' || typeof value !== 'string' || value.length > 1024 ||
      !/^[a-z]:[\\/]/i.test(value)) throw failure(invalid);
  const segments = value.slice(3).replace(/[\\/]$/, '').split(/[\\/]/);
  if (segments.length > 64 || !segments.every(safeSegment)) throw failure(invalid);
  return path.normalize(value.slice(0, 3) + segments.join('\\'));
}

async function canonicalNode(file) {
  const info = await fs.lstat(file);
  if (info.isSymbolicLink() || !(info.isDirectory() || info.isFile())) throw failure(invalid);
  const resolved = await fs.realpath(file);
  if (comparable(resolved) !== comparable(file)) throw failure(invalid);
  return { file: resolved, info };
}

async function assertParents(file) {
  for (let parent = path.dirname(file); path.dirname(parent) !== parent; parent = path.dirname(parent)) {
    if (!(await canonicalNode(parent)).info.isDirectory()) throw failure(invalid);
  }
}

async function collect(directory, matches) {
  const candidates = [];
  let count = 0;
  for await (const item of await fs.opendir(directory)) {
    if (++count > maxDirectoryEntries) throw failure(invalid);
    if (!matches(item.name.toLowerCase())) continue;
    if (!safeSegment(item.name)) throw failure(invalid);
    candidates.push(await canonicalNode(path.join(directory, item.name)));
  }
  return candidates;
}

async function findInDirectory(platform, dir) {
  if (platform === 'rk') {
    return (await collect(dir, name => name.endsWith('.img'))).filter(node => node.info.isFile());
  }
  const entries = await collect(dir, name => name === 'flash.xml' || agentDirectories.has(name));
  const candidates = entries.filter(node => node.info.isFile() && path.basename(node.file).toLowerCase() === 'flash.xml');
  for (const node of entries) {
    if (node.info.isDirectory() && agentDirectories.has(path.basename(node.file).toLowerCase())) {
      candidates.push(...(await collect(node.file, name => name === 'flash.xml')).filter(item => item.info.isFile()));
    }
  }
  return candidates;
}

async function resolvePresetEntry(platform, input) {
  if (platform !== 'rk' && platform !== 'mtk') throw failure(invalid);
  const file = localInput(input);
  try {
    await assertParents(file);
    const source = await canonicalNode(file);
    if (source.info.isFile()) {
      if (path.extname(source.file).toLowerCase() !== (platform === 'rk' ? '.img' : '.xml')) throw failure(missing);
      return source.file;
    }
    const candidates = await findInDirectory(platform, source.file);
    if (!candidates.length) throw failure(missing);
    if (candidates.length !== 1) throw failure(ambiguous);
    return candidates[0].file;
  } catch (error) {
    if ([invalid, missing, ambiguous].includes(error.code)) throw error;
    throw failure(error.code === 'ENOENT' ? missing : invalid);
  }
}

module.exports = { resolvePresetEntry };
