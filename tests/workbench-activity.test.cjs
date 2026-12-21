const test = require('node:test');
const assert = require('node:assert/strict');
const { createActivityRegistry } = require('../electron/lib/workbench-activity.cjs');
const input = id => ({ id, kind: 'ai', title: 'Fixture', target: { page: 'ai-workspace', id } });

test('a local preview leaves no completion toast and batch progress leads to the finished turn', () => {
  const snapshots = [];
  const registry = createActivityRegistry({ broadcast: state => snapshots.push(state) });
  registry.begin(input('preparation'));
  registry.finish('preparation', { transient: true, status: 'completed' });
  assert.equal(registry.list().items.length, 0);
  registry.begin(input('analysis'));
  const batchProgress = { phase: 'analyzing', currentBatch: 3, totalBatches: 8, completedBatches: 2 };
  registry.update('analysis', { batchProgress: { ...batchProgress, text: 'PRIVATE' } });
  const [item] = registry.list().items;
  assert.deepEqual(item.batchProgress, batchProgress);
  assert.equal(item.progress, 25);
  registry.update('analysis', { batchProgress: { phase: 'finalizing', currentBatch: 8, totalBatches: 8, completedBatches: 8 } });
  const before = snapshots.length;
  registry.finish('analysis', { status: 'completed', turnId: 'actual-turn' });
  assert.equal(snapshots.length, before + 1);
  const [final] = registry.list().items;
  assert.equal(final.target.turnId, 'actual-turn');
  assert.equal(final.target.id, 'analysis');
  assert.equal(final.batchProgress, undefined);
  assert.equal(final.progress, undefined);
  assert.equal(final.stage, '');
  assert.equal(registry.update('analysis', { batchProgress }), false);
});

test('activity exposes bounded DTOs and never serializes callbacks or private fields', () => {
  const registry = createActivityRegistry();
  registry.begin({ ...input('one'), cancel: () => {}, secret: 'hidden' });
  assert.equal(registry.list().items[0].canCancel, true);
  assert.ok(!JSON.stringify(registry.list()).includes('hidden'));
  assert.ok(!Object.hasOwn(registry.list().items[0], 'cancel'));
  assert.throws(() => registry.begin(input('one')));
  assert.throws(() => registry.begin({ ...input('two'), target: { page: 'https://example.invalid' } }));
});

test('cancellation is isolated and remains pending until the owner reports terminal state', async () => {
  const registry = createActivityRegistry(); let calls = 0;
  registry.begin({ ...input('one'), cancel: async () => { calls++; } }); registry.begin(input('two'));
  assert.equal((await registry.cancel('one')).ok, true); assert.equal(calls, 1);
  assert.equal((await registry.cancel('one')).ok, false);
  assert.equal(registry.list().items.find(item => item.id === 'one').status, 'cancelling');
  assert.equal(registry.list().items.find(item => item.id === 'two').status, 'running');
  assert.equal(registry.dismiss('one'), false);
  registry.finish('one', { status: 'cancelled' }); assert.equal(registry.dismiss('one'), true);
});

test('no fabricated progress, no late overwrite and terminal retention is disclosed', () => {
  let now = 0; const registry = createActivityRegistry({ now: () => now++, limit: 2 });
  registry.begin(input('active'));
  for (let i = 0; i < 3; i++) { registry.begin(input(`done${i}`)); registry.finish(`done${i}`, { status: 'failed', detail: 'failure' }); }
  assert.equal(registry.list().items.length, 3); assert.equal(registry.list().olderCount, 1);
  assert.equal(registry.update('done2', { detail: 'late' }), false);
  assert.equal(registry.list().items.find(item => item.id === 'done2').detail, 'failure');
  assert.ok(!Object.hasOwn(registry.list().items[0], 'progress'));
  registry.update('active', { progress: 41 }); assert.equal(registry.list().items[0].progress, 41);
  registry.update('active', { progress: null }); assert.ok(!Object.hasOwn(registry.list().items[0], 'progress'));
});

test('failed cancellation restores only its activity and does not hide failure', async () => {
  const registry = createActivityRegistry();
  registry.begin({ ...input('one'), cancel: async () => ({ ok: false, error: 'not yet' }) });
  assert.equal((await registry.cancel('one')).ok, false);
  assert.equal(registry.list().items[0].status, 'running'); assert.equal(registry.list().items[0].detail, 'not yet');
});
