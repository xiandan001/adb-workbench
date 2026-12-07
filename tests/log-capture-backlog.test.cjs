const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/log-capture-harness.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const rows = Array.from({ length: 81000 }, (_, i) => '12-07 12:30:00.001 1234 4321 I QA: 第' + i + '行\r\n');
const bytes = Buffer.from(rows.join('') + '最后一行');
const batches = h => h.events.filter(e => e.channel === 'log:appendBatch').map(e => e.payload);
const send = (child, split) => {
  for (let pos = 0; pos < bytes.length; pos += split) child.stdout.write(bytes.subarray(pos, pos + split));
};

for (const [name, split] of [['single large chunk', bytes.length], ['64 KiB chunks', 65536]]) {
  test('startup backlog: ' + name + ' publishes a small first packet and yields without losing rows', async () => {
    const h = harness(); await h.api.startLogCapture({ deviceId: 'A' });
    const last = h.children[0]; send(last, split);
    const first = batches(h)[0];
    assert.ok(first.entries.length > 0 && first.entries.length <= 256);
    assert.equal(first.entries[0].message, '第0行');
    assert.ok(h.api.getLogStore().realtime.length < 81000);
    await tick();
    // Natural close is emitted only when stdout has drained. End the mock pipe as a real child would.
    const ended = new Promise(resolve => last.stdout.once('end', resolve));
    last.stdout.end(); await ended;
    last.emit('close', 0);
    while (h.api.getLogcatProc()) await tick();
    const batchList = batches(h), seen = batchList.flatMap(b => b.entries);
    assert.equal(seen.length, 81001); assert.ok(batchList.every(b => b.entries.length <= 1024));
    assert.equal(seen.at(-1).message, '最后一行'); assert.ok(seen.slice(0, -1).every((e, i) => e.message === '第' + i + '行'));
    const final = await h.handlers.get('log:getState')();
    assert.equal(final.truncated, true); assert.equal(final.entries.length, 50000);
    assert.equal(final.entries[0].message, '第31001行');
  });
}

test('stop drains delivered and buffered bytes even when killing the child immediately destroys the pipe; archive bytes match', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'log-backlog-archive-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = harness({ userData: root });
  await h.api.startLogCapture({ deviceId: 'A', archive: { enabled: true, maxBytes: 128 * 1024 * 1024 } });
  const child = h.children[0], extra = Buffer.from(' + buffered tail');
  child.stdout.write(bytes); child.stdout.write(extra);
  assert.ok(child.stdout.isPaused()); assert.equal(child.stdout.readableLength, extra.length);
  let pendingAtKill = -1;
  child.kill = () => { pendingAtKill = child.stdout.readableLength; child.stdout.destroy(); };
  await h.api.stopLogCapture();
  assert.equal(pendingAtKill, 0);
  assert.equal(h.api.getLogStore().realtime.length, 81001);
  assert.equal(h.api.getLogStore().realtime.at(-1).message, '最后一行 + buffered tail');
  const archive = h.api.getArchiveState();
  assert.equal(archive.status, 'stopped');
  assert.deepEqual(await fs.readFile(path.join(root, 'log-archives', archive.archiveId, 'part-00001.log')), Buffer.concat([bytes, extra]));
});

test('local clear severs the old partial line at its byte boundary and keeps later rows', async () => {
  const h = harness(); const a = await h.api.startLogCapture({ deviceId: 'A' });
  const child = h.children[0];
  child.stdout.write(Buffer.from(rows.slice(0, 1500).join('') + 'old prefix'));
  child.stdout.write(' old buffered');
  const clearing = h.api.clearLogs({ source: 'realtime', deviceId: 'A' });
  child.stdout.write('new start\nnew tail');
  const cleared = await clearing;
  assert.ok(cleared.ok && cleared.sourceIdentity !== a.sourceIdentity);
  await h.api.stopLogCapture();
  assert.deepEqual(h.api.getLogStore().realtime.map(e => e.raw), ['new start', 'new tail']);
  const matching = batches(h).filter(b => b.sourceIdentity === cleared.sourceIdentity);
  assert.deepEqual(matching.flatMap(b => b.entries.map(e => e.raw)), ['new start', 'new tail']);
});

test('parser yields and explicit stop cannot release archive backpressure', async () => {
  const service = require('../electron/lib/log-archive.cjs');
  let pressure, archived = 0;
  const h = harness({ userData: os.tmpdir(), './log-archive.cjs': { ...service, createLogArchive: async options => {
    pressure = options.onPressure;
    return { info: () => ({ status: 'recording' }), stop: async () => {}, appendChunk(part) {
      if (!archived) pressure(true);
      archived += part.length;
    } };
  } } });
  await h.api.startLogCapture({ deviceId: 'A', archive: { enabled: true, maxBytes: 128 * 1024 * 1024 } });
  const input = Buffer.from(rows.slice(0, 1600).join('') + '尾行'), child = h.children[0];
  child.stdout.write(input);
  const first = archived; assert.ok(first > 0 && first < input.length); assert.ok(child.stdout.isPaused());
  let finished = false;
  const stopping = h.api.stopLogCapture().then(() => { finished = true; });
  await tick(); await tick(); assert.equal(archived, first); assert.equal(finished, false);
  pressure(false); await stopping;
  assert.equal(archived, input.length); assert.equal(h.api.getLogStore().realtime.at(-1).raw, '尾行');
});

test('a replacement waits for the prior archive and never adopts late data from the old process', async () => {
  const h = harness(); const a = await h.api.startLogCapture({ deviceId: 'A' }), old = h.children[0];
  old.stdout.write(rows.slice(0, 1800).join('') + 'prior tail');
  const b = await h.api.startLogCapture({ deviceId: 'B' });
  assert.equal(batches(h).filter(p => p.captureId === a.captureId).flatMap(p => p.entries).at(-1).raw, 'prior tail');
  old.emit('close', 1); old.stdout.write('late ignored\n');
  h.children[1].stdout.write('current\n'); h.children[1].emit('error', Error('read failed'));
  await tick();
  const state = await h.handlers.get('log:getState')();
  assert.equal(state.captureId, b.captureId); assert.equal(state.captureError, 'read failed');
  assert.deepEqual(state.entries.map(e => e.raw), ['current']);
});
