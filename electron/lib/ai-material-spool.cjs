'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const DATA = 'text.bin', INDEX = 'text.idx', LIMIT = 300 * 1024;
const HEADER = 104, HASH = 40, NEXT = 72, MAX_RANGES = 256;
const sha = value => createHash('sha256').update(value).digest();
const fail = (code = 'changed') => { throw Object.assign(Error(code), { code }); };
const safe = dir => typeof dir === 'string' && path.isAbsolute(dir) && path.resolve(dir) === dir && path.dirname(dir) !== dir;
const prefix = n => '[L' + n + '] ';

function write(fd, buffer, position = null) {
  for (let at = 0; at < buffer.length;) {
    const size = fs.writeSync(fd, buffer, at, buffer.length - at, position === null ? null : position + at);
    if (!size) fail('storage');
    at += size;
  }
}

// Compute the cost of JSON string escaping without allocating or splitting
// a huge source line. A supplementary code point always stays in one part.
function fragment(line, start, budget) {
  let end = start, size = 0;
  while (end < line.length) {
    const c = line.codePointAt(end);
    const cost = c > 0xffff ? 4 : c >= 0xd800 && c <= 0xdfff ? 6 : c >= 0x800 ? 3 : c >= 128 ? 2 :
      c === 34 || c === 92 || (c >= 8 && c <= 13 && c !== 11) ? 2 : c < 32 ? 6 : 1;
    if (size + cost > budget) break;
    size += cost;
    end += c > 0xffff ? 2 : 1;
  }
  return { end, size };
}

// Seal a hash chain from the last part back to the first. Only the root
// and a bounded range directory are retained in the review manifest.
function seal(fd, parts, check) {
  const span = Math.ceil(parts / MAX_RANGES), ranges = [], header = Buffer.alloc(HEADER);
  let next = Buffer.alloc(32), end, last;
  for (let i = parts - 1; i >= 0; i--) {
    check();
    if (fs.readSync(fd, header, 0, HEADER, i * HEADER) !== HEADER) fail('storage');
    next.copy(header, NEXT);
    write(fd, next, i * HEADER + NEXT);
    next = sha(header);
    if (i === parts - 1 || (i + 1) % span === 0) {
      end = header.readDoubleLE(16);
      last = header.readDoubleLE(32);
    }
    if (i % span === 0) ranges.push('L' + header.readDoubleLE(8) + '..L' + end + ' original=' + header.readDoubleLE(24) + '..' + last);
  }
  return { sha256: next.toString('hex'), ranges: ranges.reverse() };
}

// Worker-only synchronous writer. Text is already redacted before add().
// Newlines between independent parts are implicit. For a continued line
// strip its repeated "[Ln] " prefix instead of inserting a newline.
function createTextSpool(dir, check = () => {}) {
  let data, index, finished = false, bytes = 0, lines = 0, parts = 0;
  let first = 0, originalStart = 0, originalEnd = 0, size = 2;
  const rows = [];
  function close() {
    for (const fd of [data, index]) if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* Already closed. */ }
    }
    data = index = undefined;
  }
  function abort() {
    if (finished) return;
    const created = [data !== undefined && DATA, index !== undefined && INDEX].filter(Boolean);
    finished = true;
    close();
    for (const file of created) {
      try { fs.unlinkSync(path.join(dir, file)); } catch { /* Best effort during cancellation. */ }
    }
  }
  try {
    if (!safe(dir) || fs.realpathSync(dir) !== dir) fail('storage');
    data = fs.openSync(path.join(dir, DATA), 'wx', 0o600);
    index = fs.openSync(path.join(dir, INDEX), 'wx+', 0o600);
  } catch { abort(); fail('storage'); }

  function flush(before = false, after = false) {
    if (!rows.length) return;
    check();
    const text = rows.join('\n');
    const payload = Buffer.from(JSON.stringify(text));
    const disk = fs.statfsSync(dir);
    if (payload.length > LIMIT || disk.bavail * disk.bsize < 64 * 1024 ** 2 + payload.length + HEADER) fail('storage');
    const header = Buffer.alloc(HEADER);
    header.writeUInt32LE(payload.length);
    header.writeUInt32LE((before ? 1 : 0) | (after ? 2 : 0), 4);
    header.writeDoubleLE(first, 8);
    header.writeDoubleLE(lines, 16);
    header.writeDoubleLE(originalStart, 24);
    header.writeDoubleLE(originalEnd, 32);
    sha(payload).copy(header, HASH);
    write(data, payload);
    write(index, header);
    parts++;
    bytes += Buffer.byteLength(text);
    rows.length = 0;
    size = 2;
  }

  function add(line, originalLineNumber) {
    if (finished) fail();
    try {
      if (typeof line !== 'string' || line.includes('\n') || !Number.isSafeInteger(originalLineNumber)
        || originalLineNumber <= originalEnd) fail();
      const label = prefix(lines + 1);
      const budget = LIMIT - 2 - label.length;
      let piece = fragment(line, 0, budget);
      if (rows.length && (piece.end < line.length || size + 2 + label.length + piece.size > LIMIT)) flush();
      lines++;
      originalEnd = originalLineNumber;
      if (!rows.length) { first = lines; originalStart = originalLineNumber; }
      let at = 0;
      while (true) {
        size += (rows.length ? 2 : 0) + label.length + piece.size;
        rows.push(label + line.slice(at, piece.end));
        const more = piece.end < line.length;
        if (at || more) flush(at > 0, more);
        if (!more) return;
        at = piece.end;
        piece = fragment(line, at, budget);
      }
    } catch (error) { abort(); throw error; }
  }

  function finish() {
    if (finished) fail();
    try {
      flush();
      const sealed = seal(index, parts, check);
      close();
      finished = true;
      return { bytes, lines, parts, ...sealed };
    } catch (error) { abort(); throw error; }
  }
  return { add, finish, abort };
}

async function checkedOpen(file, minimum, maximum) {
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size < minimum || stat.size > maximum ||
      await fs.promises.realpath(file) !== file) fail();
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const actual = await handle.stat();
    if (actual.dev !== stat.dev || actual.ino !== stat.ino || actual.nlink !== 1 || actual.size !== stat.size) fail();
    return { handle, size: actual.size };
  } catch (error) { await handle.close(); throw error; }
}

async function read(file, size) {
  const buffer = Buffer.allocUnsafe(size);
  for (let at = 0; at < size;) {
    const { bytesRead } = await file.handle.read(buffer, at, size - at, null);
    if (!bytesRead) fail();
    at += bytesRead;
  }
  return buffer;
}

async function* readTextParts(dir, manifest, { signal } = {}) {
  let data, table;
  const check = () => { if (signal?.aborted) fail('cancelled'); };
  try {
    check();
    const { bytes, lines, parts, sha256 } = manifest;
    if (!safe(dir) || ![bytes, lines, parts].every(n => Number.isSafeInteger(n) && n >= 0)
      || !Number.isSafeInteger(parts * LIMIT) || parts > bytes || lines > bytes
      || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) fail();
    table = await checkedOpen(path.join(dir, INDEX), parts * HEADER, parts * HEADER);
    data = await checkedOpen(path.join(dir, DATA), bytes, parts * LIMIT);
    let expected = Buffer.from(sha256, 'hex'), seen = 0, total = 0, position = 0, lastOriginal = 0, continuing = false;
    for (let index = 0; index < parts; index++) {
      check();
      const header = await read(table, HEADER);
      if (!sha(header).equals(expected)) fail();
      const length = header.readUInt32LE(), flags = header.readUInt32LE(4);
      const start = header.readDoubleLE(8), end = header.readDoubleLE(16);
      const originalStart = header.readDoubleLE(24), originalEnd = header.readDoubleLE(32);
      const continuedBefore = Boolean(flags & 1), continuedAfter = Boolean(flags & 2);
      if (!length || length > LIMIT || flags > 3 || continuedBefore !== continuing
        || ![start, end, originalStart, originalEnd].every(n => Number.isSafeInteger(n) && n > 0)
        || start !== seen + (continuedBefore ? 0 : 1) || end < start || end > lines || (flags && start !== end)
        || (continuedBefore ? originalStart !== lastOriginal : originalStart <= lastOriginal)
        || originalEnd - originalStart < end - start) fail();
      const payload = await read(data, length);
      if (!sha(payload).equals(header.subarray(HASH, NEXT))) fail();
      const text = JSON.parse(payload.toString('utf8'));
      if (typeof text !== 'string' || !text.startsWith(prefix(start))) fail();
      expected = header.subarray(NEXT);
      position += length;
      total += Buffer.byteLength(text);
      seen = end;
      lastOriginal = originalEnd;
      continuing = continuedAfter;
      if (index === parts - 1 && (seen !== lines || continuing || total !== bytes || position !== data.size || !expected.equals(Buffer.alloc(32)))) fail();
      check();
      yield { index, text, start, end, originalStart, originalEnd, continuedBefore, continuedAfter };
    }
    if (!parts && (bytes || lines || !expected.equals(Buffer.alloc(32)))) fail();
  } catch { fail(signal?.aborted ? 'cancelled' : 'changed'); }
  finally { await Promise.all([data?.handle.close(), table?.handle.close()]); }
}

async function verifyTextSpool(dir, manifest, options) {
  for await (const part of readTextParts(dir, manifest, options)) void part;
  return true;
}

async function discardTextSpool(dir) {
  if (!safe(dir)) return;
  const stat = await fs.promises.lstat(dir).catch(() => null);
  if (!stat?.isDirectory() || stat.isSymbolicLink() || await fs.promises.realpath(dir).catch(() => null) !== dir) return;
  for (const file of [DATA, INDEX]) await fs.promises.unlink(path.join(dir, file)).catch(() => {});
  await fs.promises.rmdir(dir).catch(() => {});
}

module.exports = { createTextSpool, readTextParts, verifyTextSpool, discardTextSpool };
