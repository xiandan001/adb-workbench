const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createAiWorkspaceService } = require('../electron/lib/ai-workspace-service.cjs');
const { computeWorkspaceJob } = require('../electron/lib/ai-workspace-compute.cjs');

const MINUTE = 60000;
const result = { summary: 'Fixture only', findings: [], hypotheses: [], nextSteps: [], limitations: [] };
function fixture(t, overrides = {}) {
  let now = 1000000;
  const calls = [], reads = [];
  const service = createAiWorkspaceService({ now: () => now,
    membership: async () => ({ activated: true, scope: 'vip' }),
    client: async args => { calls.push(args); return { ok: true, text: JSON.stringify(result), usage: null }; },
    evidence: { collect: async args => {
      reads.push(args);
      return { entries: [{ id: 'E1', source: 'text', label: 'Original frozen fixture', text: '[L1] unchanged', lineCount: 1,
        target: 'original target', capturedAt: '2026-12-02T00:00:00.000Z', provenance: { trust: 'renderer-view', origin: 'log-filter' } }], bytes: 200, truncated: false };
    } }, ...overrides });
  t.after(() => service.dispose());
  return { service, calls, reads, advance: value => { now += value; } };
}
const collect = (h, caseId, extra = {}) => h.service.call('collect', { caseId, mode: 'analysis', question: 'Original frozen question', text: 'fixture', ...extra });
const material = ({ id: _id, expiresAt: _expiresAt, ...value }) => value;

test('expired preview refresh uses only server frozen materials, mints a new ID and never restores consent', async t => {
  const h = fixture(t), caseId = randomUUID(), first = await collect(h, caseId);
  assert.equal(first.ok, true);
  h.advance(16 * MINUTE);
  const args = { caseId, previewId: first.preview.id };
  assert.equal((await h.service.call('analyze', { ...args, consent: true })).code, 'AI_PREVIEW_EXPIRED');
  const renewed = await h.service.call('refreshPreview', args);
  assert.equal(renewed.ok, true); assert.equal(renewed.recovered, true);
  assert.notEqual(renewed.preview.id, first.preview.id);
  assert.deepEqual(material(renewed.preview), material(first.preview));
  assert.equal(h.reads.length, 1); assert.equal(h.calls.length, 0);
  assert.equal((await h.service.call('analyze', { ...args, consent: true })).ok, false);
  assert.equal((await h.service.call('analyze', { caseId, previewId: renewed.preview.id })).ok, false);
  assert.equal(h.calls.length, 0);
  assert.equal((await h.service.call('analyze', { caseId, previewId: renewed.preview.id, consent: true })).ok, true);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(JSON.parse(h.calls[0].userContent), { question: first.preview.question, evidence: first.preview.entries });
});

test('recovery has a fixed original deadline and unknown, replaced or closed IDs cannot recreate materials', async t => {
  const h = fixture(t), caseId = randomUUID();
  for (let index = 0; index < 15; index++) assert.equal((await h.service.call('refreshPreview', { caseId: randomUUID(), previewId: randomUUID() })).code, 'AI_MATERIAL_UNAVAILABLE');
  const first = await collect(h, caseId);
  assert.equal(first.ok, true);
  for (const args of [{ caseId, previewId: randomUUID() }, { caseId, previewId: first.preview.id, entries: first.preview.entries }]) {
    assert.equal((await h.service.call('refreshPreview', args)).code, 'AI_MATERIAL_UNAVAILABLE');
  }
  h.advance(16 * MINUTE);
  const renewed = await h.service.call('refreshPreview', { caseId, previewId: first.preview.id });
  assert.equal(renewed.ok, true);
  const deadline = Date.parse(first.preview.expiresAt) + 15 * MINUTE;
  assert.equal(Date.parse(renewed.preview.expiresAt), deadline);
  h.advance(13 * MINUTE);
  const repeated = await h.service.call('refreshPreview', { caseId, previewId: renewed.preview.id });
  assert.equal(repeated.ok, true); assert.equal(Date.parse(repeated.preview.expiresAt), deadline);
  h.advance(2 * MINUTE);
  assert.equal((await h.service.call('refreshPreview', { caseId, previewId: repeated.preview.id })).code, 'AI_MATERIAL_UNAVAILABLE');
  assert.equal(h.calls.length, 0); assert.equal(h.reads.length, 1);
  await h.service.call('close', { caseId });
  assert.equal((await h.service.call('refreshPreview', { caseId, previewId: repeated.preview.id })).code, 'AI_MATERIAL_UNAVAILABLE');
});

test('failed local renewal or replacement collection preserves the previous preview', async t => {
  let deny = false;
  const h = fixture(t, { processor: async (command, args, options) => {
    if (deny && command === 'freeze-preview') throw Object.assign(new Error('Synthetic worker failure'), { code: 'AI_WORKER_FAILED' });
    return computeWorkspaceJob(command, args, options);
  } });
  const caseId = randomUUID(), first = await collect(h, caseId);
  deny = true;
  assert.equal((await h.service.call('refreshPreview', { caseId, previewId: first.preview.id })).code, 'AI_WORKER_FAILED');
  assert.equal((await collect(h, caseId, { question: 'Replacement must not commit' })).code, 'AI_WORKER_FAILED');
  deny = false;
  const renewed = await h.service.call('refreshPreview', { caseId, previewId: first.preview.id });
  assert.equal(renewed.ok, true); assert.deepEqual(material(renewed.preview), material(first.preview));
  assert.equal(h.calls.length, 0);
});

test('cancelling local renewal prevents a late worker result from replacing the old snapshot', async t => {
  let hold = false, finish;
  const h = fixture(t, { processor: async (command, args, options) => {
    if (hold && command === 'freeze-preview') await new Promise(resolve => { finish = resolve; });
    return computeWorkspaceJob(command, args, options);
  } });
  const caseId = randomUUID(), first = await collect(h, caseId);
  hold = true;
  const pending = h.service.call('refreshPreview', { caseId, previewId: first.preview.id });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof finish, 'function');
  await h.service.call('cancel', { caseId }); finish();
  assert.equal((await pending).cancelled, true);
  hold = false;
  assert.equal((await h.service.call('refreshPreview', { caseId, previewId: first.preview.id })).ok, true);
  assert.equal(h.calls.length, 0); assert.equal(h.reads.length, 1);
});

function basketFixture(t) {
  const ids = [randomUUID(), randomUUID()];
  const items = ids.map((id, index) => ({ id, entries: [{ id: 'E1', text: `selected-material-${index + 1}`, capturedAt: '2026-12-02T00:00:00.000Z' }] }));
  let revision = 3;
  const resolutions = [];
  const h = fixture(t, { resolveBasket: async (expected, options = {}) => {
    resolutions.push({ expected, itemIds: options.itemIds });
    if (expected !== revision) throw Object.assign(new Error('Revision changed'), { code: 'AI_BASKET_CHANGED', safe: true });
    const selected = options.itemIds === undefined ? items : items.filter(item => options.itemIds.includes(item.id));
    return { revision, items: selected.map(({ id }) => ({ id })), entries: selected.flatMap(item => item.entries) };
  } });
  return { ...h, ids, resolutions, changeRevision: () => { revision++; } };
}

test('selected basket items alone enter the preview and empty selection cannot fall back to device collection', async t => {
  const h = basketFixture(t), caseId = randomUUID();
  const selected = await collect(h, caseId, { text: '', basketRevision: 3, basketItemIds: [h.ids[1]] });
  assert.equal(selected.ok, true);
  assert.deepEqual(selected.preview.entries.map(entry => entry.text), ['selected-material-2']);
  assert.deepEqual(selected.preview.basketItemIds, [h.ids[1]]);
  assert.equal(h.reads.length, 0); assert.equal(h.calls.length, 0);
  const empty = await collect(h, caseId, { text: '', basketRevision: 3, basketItemIds: [], deviceId: 'must-not-read' });
  assert.equal(empty.code, 'AI_EVIDENCE_EMPTY'); assert.equal(h.reads.length, 0);
  const refresh = await h.service.call('refreshPreview', { caseId, previewId: selected.preview.id });
  assert.equal(refresh.ok, true); assert.deepEqual(refresh.preview.entries, selected.preview.entries);
  assert.equal((await h.service.call('analyze', { caseId, previewId: refresh.preview.id, consent: true })).ok, true);
  assert.deepEqual(JSON.parse(h.calls[0].userContent).evidence, selected.preview.entries);
});

test('invalid basket subset cannot broaden scope and changed revision revokes both refresh and analysis', async t => {
  const h = basketFixture(t), caseId = randomUUID();
  for (const basketItemIds of [null, 'all', [h.ids[0], h.ids[0]], ['unknown'], [randomUUID()], Array.from({ length: 9 }, randomUUID)]) {
    assert.equal((await collect(h, caseId, { text: '', basketRevision: 3, basketItemIds })).code, 'AI_BASKET_SELECTION');
  }
  assert.equal((await collect(h, caseId, { text: '', basketItemIds: [] })).code, 'AI_BASKET_SELECTION');
  assert.equal(h.reads.length, 0); assert.equal(h.calls.length, 0);
  const first = await collect(h, caseId, { text: '', basketRevision: 3, basketItemIds: [h.ids[0]] });
  assert.equal(first.ok, true);
  h.changeRevision();
  assert.equal((await h.service.call('refreshPreview', { caseId, previewId: first.preview.id })).code, 'AI_BASKET_CHANGED');
  assert.equal((await h.service.call('analyze', { caseId, previewId: first.preview.id, consent: true })).code, 'AI_BASKET_CHANGED');
  assert.equal(h.calls.length, 0); assert.equal(h.reads.length, 0);
});
