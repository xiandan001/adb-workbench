'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createTextSpool, readTextParts, verifyTextSpool, discardTextSpool } = require('../electron/lib/ai-material-spool.cjs');

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'awb-text-spool-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

test('mixed UTF-8, empty and filtered lines keep original line ranges and split oversized records losslessly', async t => {
  const dir = await fixture(t), writer = createTextSpool(dir);
  const long = 'x'.repeat(300 * 1024 - 8) + '🔎' + '文😀\t"\\'.repeat(80000);
  const rows = ['', 'first sample', long, 'last sample', '', 'x'.repeat(400000), ''];
  const original = [3, 4, 9, 15, 21, 22, 32];
  rows.forEach((row, index) => writer.add(row, original[index]));
  const manifest = writer.finish();
  assert.equal(manifest.lines, rows.length);
  assert.ok(manifest.parts > 4);
  assert.equal(await verifyTextSpool(dir, manifest), true);
  const output = [];
  let seq = 0, length = 0, after = false;
  for await (const part of readTextParts(dir, manifest)) {
    assert.equal(part.index, seq++);
    assert.ok(Buffer.byteLength(JSON.stringify(part.text)) <= 300 * 1024);
    assert.ok(part.text.isWellFormed());
    assert.equal(part.originalStart, original[part.start - 1]);
    assert.equal(part.originalEnd, original[part.end - 1]);
    assert.equal(part.continuedBefore, after);
    const prefix = '[L' + part.start + '] ';
    assert.ok(part.text.startsWith(prefix));
    output.push(part.continuedBefore ? part.text.slice(prefix.length) : (part.index ? '\n' : '') + part.text);
    after = part.continuedAfter;
    length += Buffer.byteLength(part.text);
  }
  assert.ok(!after);
  assert.equal(length, manifest.bytes);
  assert.equal(seq, manifest.parts);
  assert.ok(output.join('') === rows.map((row, i) => '[L' + (i + 1) + '] ' + row).join('\n'));
  assert.match(manifest.ranges[0], /L1\.\.L2 original=3\.\.4/);
});

test('numbering continues across pages well beyond the old 2,000 and 8,000 line windows', async t => {
  const dir = await fixture(t), writer = createTextSpool(dir);
  const total = 50101;
  for (let i = 1; i <= total; i++) writer.add('row-' + i, 2 * i);
  const manifest = writer.finish();
  assert.equal(manifest.lines, total);
  assert.ok(manifest.parts > 1);
  let n = 0;
  for await (const part of readTextParts(dir, manifest)) {
    assert.equal(part.start, n + 1);
    assert.equal(part.originalStart, (n + 1) * 2);
    for (const line of part.text.split('\n')) {
      n++;
      assert.equal(line, '[L' + n + '] row-' + n);
    }
    assert.equal(part.end, n);
    assert.equal(part.originalEnd, n * 2);
  }
  assert.equal(n, total);
});

test('over 20 MiB and 256 parts cover every retained line once; the range preview remains bounded', async t => {
  const dir = await fixture(t), writer = createTextSpool(dir);
  const text = '"'.repeat(78000);
  for (let i = 1; i <= 280; i++) writer.add(text + i, i * 2);
  const manifest = writer.finish();
  assert.ok(manifest.bytes > 20 * 1024 * 1024);
  assert.equal(manifest.parts, 280);
  assert.equal(manifest.ranges.length, 140);
  assert.match(manifest.ranges.at(-1), /L279\.\.L280 original=558\.\.560/);
  let n = 0;
  for await (const part of readTextParts(dir, manifest)) {
    n++;
    assert.equal(part.start, n);
    assert.equal(part.end, n);
    assert.ok(part.text === '[L' + n + '] ' + text + n);
  }
  assert.equal(n, manifest.lines);
  t.diagnostic(JSON.stringify({ bytes: manifest.bytes, parts: manifest.parts, ranges: manifest.ranges.length }));
});

test('tampering before or after initial verification rejects the changed part; no sibling file is removed', async t => {
  const dir = await fixture(t), writer = createTextSpool(dir);
  writer.add('begin', 1);
  writer.add('x'.repeat(720000), 2);
  const manifest = writer.finish();
  const file = path.join(dir, 'text.bin');
  await verifyTextSpool(dir, manifest);
  await assert.rejects(verifyTextSpool(dir, { ...manifest, sha256: '0'.repeat(64) }), { code: 'changed' });
  await assert.rejects(verifyTextSpool(dir, { ...manifest, lines: 3 }), { code: 'changed' });
  const iterator = readTextParts(dir, manifest);
  assert.equal((await iterator.next()).value.text, '[L1] begin');
  const handle = await fs.open(file, 'r+');
  try { await handle.write(Buffer.from('Y'), 0, 1, 64); } finally { await handle.close(); }
  await assert.rejects(iterator.next(), { code: 'changed' });
  await fs.truncate(path.join(dir, 'text.idx'), 2);
  await assert.rejects(verifyTextSpool(dir, manifest), { code: 'changed' });
  await fs.writeFile(path.join(dir, 'other'), 'retain');
  await discardTextSpool(dir);
  assert.deepEqual(await fs.readdir(dir), ['other']);
});

test('cancellation closes streams and deletes only the writer-owned partial files', async t => {
  const dir = await fixture(t);
  const abort = new AbortController();
  const cancelled = createTextSpool(dir, () => {
    if (abort.signal.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
  });
  cancelled.add('abc', 12);
  abort.abort();
  assert.throws(() => cancelled.finish(), { code: 'cancelled' });
  cancelled.abort();
  assert.deepEqual(await fs.readdir(dir), []);
  const writer = createTextSpool(dir);
  writer.add('a'.repeat(400000), 1);
  const manifest = writer.finish();
  const signal = new AbortController();
  const it = readTextParts(dir, manifest, { signal: signal.signal });
  assert.ok((await it.next()).value.continuedAfter);
  signal.abort();
  await assert.rejects(it.next(), { code: 'cancelled' });
  await assert.rejects(verifyTextSpool(dir, manifest, { signal: signal.signal }), { code: 'cancelled' });
  assert.throws(() => createTextSpool(dir), { code: 'storage' });
  assert.equal(await verifyTextSpool(dir, manifest), true);
  await discardTextSpool(dir);
  await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
});
