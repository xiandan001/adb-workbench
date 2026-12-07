import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogBatchBuffer } from '../src/shared/logStream.js';

function fixture(options = {}) {
  const batches = [], timers = new Map();
  let id = 0, held = false;
  const buffer = createLogBatchBuffer((value, paced) => { batches.push(value); held = Boolean(paced); }, {
    schedule(fn, delay) { const key = ++id; timers.set(key, { fn, delay }); return key; },
    cancel(key) { timers.delete(key); }, deferDisplay: () => held, ...options,
  });
  const tick = () => { const timer = [...timers.entries()][0]; if (timer) { timers.delete(timer[0]); timer[1].fn(); } };
  return { buffer, batches, tick, paint() { held = false; }, timers };
}
const logs = (n, start = 0) => Array.from({ length: n }, (_, i) => ({ id: i + start, raw: 'record ' + (start + i) }));
test('one 50k capture packet produces a genuine prefix before catch-up, complete FIFO, with no steady-stream slow replay', () => {
  const f = fixture(), rows = logs(50000); f.buffer.beginCapture();
  f.buffer.push(rows);
  assert.equal(f.batches.length, 1);
  assert.ok(f.batches[0].entries.length > 0 && f.batches[0].entries.length <= 128);
  f.tick(); assert.equal(f.batches.length, 1, 'do not replace unpainted first snapshot');
  while (f.buffer.pendingCount) { f.paint(); f.tick(); }
  assert.deepEqual(f.batches.flatMap(b => b.entries), rows);
  assert.ok(f.batches.length >= 3 && f.batches.length <= 20);
  f.paint(); f.buffer.push(logs(30, 50000)); f.tick();
  assert.equal(f.batches.at(-1).entries.length, 30);
});
test('first small packet is immediate, warm-up does not let a second huge packet replace an unpainted prefix', () => {
  const f = fixture(); f.buffer.beginCapture(); f.buffer.push(logs(1));
  assert.equal(f.batches.length, 1);
  assert.equal(f.timers.size, 0);
  f.buffer.push(logs(49999, 1)); f.tick();
  assert.equal(f.batches.length, 1);
  f.paint(); f.tick();
  assert.ok(f.batches[1].entries.length <= 2048);
  f.buffer.flush(); assert.equal(f.batches.flatMap(b => b.entries).length, 50000);
  assert.equal(f.timers.size, 0);
});
test('a discarded unpresented prefix replaces the old display; reset discards buffered rows and pacing', () => {
  const f = fixture({ limit: 200 }); f.buffer.beginCapture(); f.buffer.push(logs(200));
  f.buffer.push(logs(200, 200));
  f.paint(); f.tick();
  assert.equal(f.batches.at(-1).replaceWindow, true);
  assert.equal(f.batches.at(-1).entries[0].id, 200);
  assert.equal(f.batches.at(-1).truncated, true);
  f.buffer.reset(); f.tick(); f.buffer.push(logs(200, 500));
  assert.equal(f.batches.length, 2, 'restored/non-live sources do not opt into first-paint pacing');
  f.paint(); f.tick(); assert.equal(f.batches.at(-1).entries[0].id, 500);
});

test('first capture slice also obeys the byte budget without splitting or dropping a valid oversized first line', () => {
  const raw = '中'.repeat(60000), f = fixture(); f.buffer.beginCapture();
  const rows = [{ id: 1, raw }, { id: 2, raw }, ...logs(256, 3)];
  f.buffer.push(rows);
  assert.deepEqual(f.batches[0].entries, [rows[0]]);
  f.paint(); f.tick();
  assert.deepEqual(f.batches.flatMap(batch => batch.entries), rows);
});
