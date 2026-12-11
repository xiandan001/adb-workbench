const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createTaskHistoryStore } = require('../electron/lib/task-history-store.cjs');
const { atomicJson } = require('../electron/lib/task-stress-checkpoint.cjs');
const { createArchive, readArchive } = require('../electron/lib/data-migration-archive.cjs');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-history-test-'));
  t.after(() => { assert.equal(path.dirname(root), os.tmpdir()); fs.rmSync(root, { recursive: true, force: true }); });
  const file = path.join(root, 'task-center-history.json');
  const details = path.join(root, 'task-center-details');
  const store = (write = atomicJson, discard) => createTaskHistoryStore(root, write, discard);
  return { root, file, details, store };
}
const record = i => ({ id: 'task-222-' + i, scriptName: 'test ' + i, status: 'failed', mode: 'stress',
  scriptSteps: [{ id: 's', type: 'rs232Query', label: 'power' }], artifactDir: 'C:/unrelated',
  deviceRuns: [{ deviceId: 'COM fixture', steps: [{ id: 's', index: 0, output: 'SECRET-' + i, status: 'failed' }], stressRounds: [] }],
  protocolReview: { version: 1, transactions: [{ tx: 'AABB' }] }, logs: [{ message: 'private' }] });

test('history opens only the compact index, verifies the requested record and never uses script paths', t => {
  const f = setup(t), writes = [];
  const provider = f.store((file, value) => { writes.push(file); atomicJson(file, value); });
  const [a, b] = provider.write([record(1), record(2)]);
  assert.equal(a.historySummary, true);
  assert.equal(a.deviceRuns[0].steps, undefined);
  assert.equal(a.protocolReview, undefined);
  assert.equal(a.logs, undefined);
  assert.equal(fs.readFileSync(f.file, 'utf8').includes('SECRET-'), false);
  const firstDetails = JSON.parse(fs.readFileSync(f.file, 'utf8')).details;
  provider.write([record(3), a, b]);
  assert.equal(writes.length, 5, 'retaining two past summaries must not rewrite their details');
  const copy = f.store();
  fs.writeFileSync(path.join(f.details, firstDetails[0] + '.json'), JSON.stringify(record(2)));
  assert.equal(copy.load(true).length, 3);
  assert.deepEqual(copy.detail(copy.load()[2]), record(2));
  assert.throws(() => copy.detail(copy.load()[1]));
  const bad = JSON.parse(fs.readFileSync(f.file, 'utf8'));
  bad.details[0] = '../not-a-hash'; atomicJson(f.file, bad);
  assert.throws(() => { const store = f.store(); store.detail(store.load(true)[0]); });
});

test('legacy history migrates on save, safely round-trips through a portable backup, and does not expose invalid links', async t => {
  const f = setup(t);
  atomicJson(f.file, { version: 1, history: [record(3)] });
  const index = f.store();
  const [legacy] = index.load(true);
  assert.equal(fs.existsSync(f.details), false);
  assert.deepEqual(index.detail(legacy), record(3));
  index.write([record(4), legacy]);
  assert.deepEqual(f.store().load(true).map(row => row.id), ['task-222-4', 'task-222-3']);
  const data = readArchive(await createArchive(f.root, {}, '5.0.15')).payload.files.find(item => item.name === 'task-center-history.json').data;
  assert.equal(data.version, 1);
  assert.equal(data.details, undefined);
  assert.equal(data.history[1].artifactDir, undefined);
  assert.equal(data.history[1].deviceRuns[0].steps[0].output, 'SECRET-3');
  assert.equal(data.history[1].historySummary, undefined);
});

test('index write failure preserves old details and leaves no new file or accidental eviction', t => {
  const f = setup(t), evicted = [];
  f.store().write([record(1)]);
  const old = fs.readFileSync(f.file, 'utf8');
  const index = f.store((file, value) => {
    if (file === f.file) throw Error('disk full');
    atomicJson(file, value);
  }, id => evicted.push(id));
  assert.throws(() => index.write([record(2)]), /disk full/);
  assert.equal(fs.readFileSync(f.file, 'utf8'), old);
  assert.equal(index.detail(index.load()[0]).id, record(1).id);
  assert.equal(fs.readdirSync(f.details).length, 1);
  assert.deepEqual(evicted, []);
});

test('scheduled legacy migration preserves identity and cannot resurrect a cleared list', async t => {
  const f = setup(t);
  atomicJson(f.file, { version: 1, history: [record(1), record(2)] });
  const first = f.store(), [item] = first.load(true);
  assert.equal(await first.migrateLegacy(), true);
  assert.equal(first.load()[0], item);
  assert.deepEqual(first.detail(item), record(1));
  const migrated = f.store();
  assert.deepEqual(migrated.detail(migrated.load()[1]), record(2));
  atomicJson(f.file, { version: 1, history: [record(3), record(4)] });
  const next = f.store(); next.load();
  const pending = next.migrateLegacy();
  next.write([]);
  assert.equal(await pending, false);
  assert.deepEqual(f.store().load(true), []);
});

test('capacity and clear evict only committed private history files, not artifact data', t => {
  const f = setup(t), evicted = [];
  const index = f.store(atomicJson, id => evicted.push(id));
  const rows = index.write(Array.from({length: 100}, (_, i) => record(i)));
  const artifact = path.join(f.root, 'external.txt');
  fs.writeFileSync(artifact, 'unrelated');
  index.write([record(100), ...rows]);
  assert.deepEqual(evicted, [record(99).id]);
  assert.equal(fs.readdirSync(f.details).length, 100);
  index.write([]);
  assert.equal(evicted.length, 101);
  assert.equal(fs.readdirSync(f.details).length, 0);
  assert.equal(fs.readFileSync(artifact, 'utf8'), 'unrelated');
});
