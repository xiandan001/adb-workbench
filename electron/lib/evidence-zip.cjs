// An intentionally narrow reader for the single-volume ZIP files exported by
// the workbench. It never resolves archive paths against the filesystem.
const fs = require('node:fs/promises');
const { Readable, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createInflateRaw, crc32 } = require('node:zlib');
const { tr } = require('./localization.cjs');

const KiB = 1024;
const MiB = 1024 * KiB;
const MAX_ARCHIVE = 512 * MiB;
const MAX_EXPANDED = 768 * MiB;
const MAX_ENTRY = 256 * MiB;
const MAX_ENTRIES = 1500;
const MAX_CENTRAL = 2 * MiB;
const CHUNK = 64 * KiB;
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const DESCRIPTOR = 0x08074b50;
const FLAGS = 0x080e; // UTF-8, descriptor, and deflate speed bits.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function invalid() {
  return new Error(tr('证据包格式不受支持或内容已损坏，请重新导出后打开。'));
}

function tooLarge() {
  return new Error(tr('证据包超出安全读取限额，请拆分后重新导出。'));
}

async function readExact(handle, size, position) {
  const bytes = Buffer.alloc(size);
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, position + offset);
    if (!bytesRead) throw invalid();
    offset += bytesRead;
  }
  return bytes;
}

function assetPath(name, directory = false) {
  // eslint-disable-next-line no-control-regex -- Reject invisible or Windows-unsafe archive paths.
  if (typeof name !== 'string' || !name || Buffer.byteLength(name) > 1024 || /[\\:<>'"|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufeff]/.test(name)) throw invalid();
  const parts = (directory ? name.slice(0, -1) : name).split('/');
  if (parts.length > 25 || parts.some(part => !part || part.length > 255 || /[. ]$/.test(part) ||
    /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i.test(part))) throw invalid();
  return parts;
}

function archiveName(bytes) {
  try { return utf8.decode(bytes); } catch { throw invalid(); }
}

async function readEnd(handle, size) {
  const length = Math.min(size, 0xffff + 22);
  const bytes = await readExact(handle, length, size - length);
  for (let at = length - 22; at >= 0; at -= 1) {
    if (bytes.readUInt32LE(at) !== EOCD || at + 22 + bytes.readUInt16LE(at + 20) !== length) continue;
    const count = bytes.readUInt16LE(at + 10);
    const centralBytes = bytes.readUInt32LE(at + 12), start = bytes.readUInt32LE(at + 16);
    if (bytes.readUInt16LE(at + 4) || bytes.readUInt16LE(at + 6) || count !== bytes.readUInt16LE(at + 8) ||
        !count || start + centralBytes !== size - length + at || count * 46 > centralBytes) throw invalid();
    if (count > MAX_ENTRIES || centralBytes > MAX_CENTRAL) throw tooLarge();
    return { start, centralBytes, count };
  }
  throw invalid();
}

function readCentral(bytes, count, start) {
  const paths = new Map();
  let expanded = 0;
  let at = 0;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== CENTRAL || bytes.readUInt16LE(at + 34)) throw invalid();
    const flags = bytes.readUInt16LE(at + 8), method = bytes.readUInt16LE(at + 10), crc = bytes.readUInt32LE(at + 16);
    const compressedSize = bytes.readUInt32LE(at + 20), size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const end = at + 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    const attributes = bytes.readUInt32LE(at + 38), type = (attributes >>> 16) & 0xf000;
    const offset = bytes.readUInt32LE(at + 42);
    if (!nameLength || nameLength > 1024 || end > bytes.length || offset + 30 + compressedSize > start ||
        (flags & ~FLAGS) || (method !== 0 && method !== 8) || (method === 0 && compressedSize !== size)) throw invalid();
    if (compressedSize > MAX_ENTRY || size > MAX_ENTRY || (expanded += size) > MAX_EXPANDED) throw tooLarge();
    const nameBytes = bytes.subarray(at + 46, at + 46 + nameLength);
    const storedName = archiveName(nameBytes);
    // Windows PowerShell's .NET Framework exporter records nested components
    // with backslashes. Match the outer manifest's '/' form without allowing
    // mixed separators, traversal, absolute paths or normalization collisions.
    if (storedName.includes('\\') && storedName.includes('/')) throw invalid();
    const name = storedName.replaceAll('\\', '/');
    const directory = name.endsWith('/');
    const parts = assetPath(name, directory);
    const key = parts.join('/').normalize('NFC').toLowerCase();
    if (paths.has(key) || (attributes & 0x0400) || (attributes & 0x10 && !directory) ||
        (type && type !== (directory ? 0x4000 : 0x8000)) || (directory && (size || crc))) throw invalid();
    paths.set(key, { name, nameBytes, directory, flags, method, crc, compressedSize, size, offset });
    at = end;
  }
  if (at !== bytes.length) throw invalid();
  for (const key of paths.keys()) {
    for (let split = key.lastIndexOf('/'); split > 0; split = key.lastIndexOf('/', split - 1)) {
      if (paths.get(key.slice(0, split))?.directory === false) throw invalid();
    }
  }
  return [...paths.values()].sort((left, right) => left.offset - right.offset);
}

async function checkLocal(handle, entry, boundary) {
  if (entry.offset + 30 > boundary) throw invalid();
  const local = await readExact(handle, 30, entry.offset);
  const nameLength = local.readUInt16LE(26);
  const dataOffset = entry.offset + 30 + nameLength + local.readUInt16LE(28);
  const dataEnd = dataOffset + entry.compressedSize;
  if (local.readUInt32LE(0) !== LOCAL || local.readUInt16LE(6) !== entry.flags || local.readUInt16LE(8) !== entry.method ||
      nameLength !== entry.nameBytes.length || dataEnd > boundary ||
      !(await readExact(handle, nameLength, entry.offset + 30)).equals(entry.nameBytes)) throw invalid();
  const descriptor = Boolean(entry.flags & 8);
  const expected = [entry.crc, entry.compressedSize, entry.size];
  const matches = (bytes, offset, allowZero) => expected.every((value, i) => {
    const actual = bytes.readUInt32LE(offset + i * 4);
    return actual === value || (allowZero && actual === 0);
  });
  if (!matches(local, 14, descriptor)) throw invalid();
  if (descriptor) {
    const length = boundary - dataEnd;
    if (length !== 12 && length !== 16) throw invalid();
    const bytes = await readExact(handle, length, dataEnd);
    const offset = length === 16 ? 4 : 0;
    if (offset && bytes.readUInt32LE(0) !== DESCRIPTOR || !matches(bytes, offset, false)) throw invalid();
  } else if (dataEnd !== boundary) throw invalid();
  return { ...entry, dataOffset };
}

async function readIndex(handle, size) {
  const { start, centralBytes, count } = await readEnd(handle, size);
  const entries = readCentral(await readExact(handle, centralBytes, start), count, start);
  if (entries[0].offset !== 0) throw invalid();
  const indexed = new Map();
  for (let i = 0; i < entries.length; i += 1) {
    const item = await checkLocal(handle, entries[i], entries[i + 1]?.offset ?? start);
    if (!item.directory) indexed.set(item.name, item);
  }
  return indexed;
}

function sameFile(a, b) {
  return a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

async function openEvidenceZip(filename) {
  const chosen = await fs.lstat(filename);
  if (!chosen.isFile() || chosen.isSymbolicLink()) throw invalid();
  if (chosen.size > MAX_ARCHIVE) throw tooLarge();
  if (chosen.size < 22) throw invalid();
  const handle = await fs.open(filename, 'r');
  const verify = async () => {
    const [opened, named] = await Promise.all([handle.stat(), fs.lstat(filename).catch(() => null)]);
    if (!named || !sameFile(chosen, opened) || !sameFile(chosen, named)) throw new Error(tr('证据包已变更，请关闭并重新打开。'));
  };
  try {
    await verify();
    const entries = await readIndex(handle, chosen.size);
    await verify();

    const stream = async (name, consume, signal) => {
      const entry = entries.get(name);
      if (!entry) throw invalid();
      await verify();
      const read = Readable.from((async function* () {
        for (let offset = 0; offset < entry.compressedSize; offset += CHUNK) {
          signal?.throwIfAborted();
          yield await readExact(handle, Math.min(CHUNK, entry.compressedSize - offset), entry.dataOffset + offset);
        }
      })());
      const inflater = entry.method === 8 ? createInflateRaw() : null;
      let length = 0, checksum = 0;
      const sink = new Writable({ write(chunk, _encoding, done) {
        length += chunk.length;
        if (length > entry.size) return done(invalid());
        checksum = crc32(chunk, checksum);
        Promise.resolve().then(() => consume(chunk)).then(() => done(), done);
      } });
      try { await pipeline([read, ...(inflater ? [inflater] : []), sink], { signal }); }
      catch (error) { if (signal?.aborted) throw error; throw invalid(); }
      if (length !== entry.size || checksum !== entry.crc || (inflater && inflater.bytesWritten !== entry.compressedSize)) throw invalid();
      await verify();
    };
    return { entries, stream, verify, close: () => handle.close() };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

module.exports = { openEvidenceZip, assetPath, invalid };
