import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogBatchBuffer, appendLogWindow, boundLogWindow } from '../src/shared/logStream.js';
import { createLogViewController } from '../src/shared/logViewClient.js';

test('a saturated 50k display keeps committing under constant eviction without reviving old rows', t => {
  let sent, timer;
  const worker = { postMessage(m) { if (m.type === 'query') sent = m; }, terminate() {} };
  const client = createLogViewController({ createWorker: () => worker });
  const row = id => ({ id, level: 'I', raw: 'test' });
  let rows = boundLogWindow(Array.from({ length: 50000 }, (_, i) => row(i))).entries;
  const update = () => client.update({ entries: rows, scopeKey: 'live' });
  update();
  const buffer = createLogBatchBuffer(batch => { rows = appendLogWindow(rows, batch.entries); update(); }, {
    schedule(callback) { timer = callback; return 1; }, cancel() { timer = null; },
    deferDisplay: () => client.getSnapshot().pending,
  });
  t.after(() => { client.dispose(); buffer.reset(); });
  for (let round = 0; round < 8; round++) {
    const exact = rows;
    for (let n = 0; n < 3; n++) { buffer.push([row(50000 + round * 3 + n)]); timer(); }
    assert.equal(rows, exact);
    worker.onmessage({ data: { ...sent, type: 'result', result: { ids: exact.map(r => r.id), counts: { I: 50000 }, issues: [], total: 50000 } } });
    assert.equal(client.getSnapshot().rows, exact);
    assert.equal(client.getSnapshot().rows[0].id, round * 3);
    timer();
    assert.equal(rows.length, 50000);
    assert.equal(rows[0].id, (round + 1) * 3);
  }
});

test('explicit flush bypasses display pacing; queued rows remain bounded and truncation is disclosed', () => {
  let timer, shown;
  const buffer = createLogBatchBuffer(batch => { shown = batch; }, { limit: 2, deferDisplay: () => true,
    schedule(callback) { timer = callback; return 1; }, cancel() { timer = null; } });
  buffer.push([{ id: 1, raw: 'a' }, { id: 2, raw: 'b' }]); timer();
  buffer.push([{ id: 3, raw: 'c' }]); timer();
  assert.equal(shown, undefined); assert.equal(buffer.pendingCount, 2);
  buffer.flush();
  assert.deepEqual(shown.entries.map(r => r.id), [2, 3]); assert.equal(shown.truncated, true);
});
