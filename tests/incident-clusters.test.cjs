const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { parseLogLine } = require('../electron/lib/log-line-parser.cjs');

const models = Promise.all([import('../src/shared/logWorkbenchModel.js'), import('../src/shared/logInlineAnalysis.js')]);
function sample(id, overrides = {}) {
  const message = 'connect failed code=404 cmd=0x6A ptr=0x' + (0xf0000000 + id).toString(16);
  return { id, source: 'file', deviceId: 'A', level: 'E', tag: 'Net', pid: 31, raw: message, message, ...overrides };
}
function fixture() {
  return Array.from({ length: 50000 }, (_, id) => {
    const failed = id >= 12 && id <= 13296;
    const clock = new Date(36000000 + id * 1000).toISOString().slice(11, 23);
    const text = failed ? sample(id).message.replace('404', id === 13295 ? '405' : '404') : 'connect succeeded status=OK';
    return { ...parseLogLine('file', '12-01 ' + clock + ' 31 32 ' + (failed ? 'E' : 'I') + ' Net: ' + text, { id, now: 1733011200000 }), deviceId: 'A' };
  });
}
test('AC-11-1/3: 50k input separates adjacent codes, preserves evidence and reduces bytes vs raw input', async t => {
  const [{ createLogViewIndex }, { prepareInlineLogAnalysis }] = await models;
  const rows = fixture(), index = createLogViewIndex(), start = performance.now();
  index.sync({ reset: true, upsertRows: rows });
  const result = index.query({}, { request: 1 });
  const indexed = performance.now();
  const analysis = prepareInlineLogAnalysis(rows, { incidents: result.issues, evidenceScopeKey: 'A' });
  const packed = performance.now(), fullBytes = Buffer.byteLength(rows.map(row => row.raw).join('\n'));
  const legacy = prepareInlineLogAnalysis(rows), legacyEnd = performance.now();
  t.diagnostic(JSON.stringify({ fullBytes, sampleBytes: analysis.scope.bytes, oldTailBytes: legacy.scope.bytes, oldFaults: legacy.selectedEntries.filter(e => e.level === 'E').length,
    indexMs: indexed - start, prepareMs: packed - indexed, rawAndTailMs: legacyEnd - packed,
    groups: result.issues.length, overflow: result.ungroupedIssueCount,
    refs: result.issues.slice(0, 3).map(item => [item.representativeId, item.lastId, item.count, item.distribution]) }));
  assert.equal(result.issues.length, 2);
  const [a, b] = result.issues;
  assert.deepEqual([a.representativeId, a.lastId, a.count, b.representativeId, b.lastId, b.count], [12,13296,13284,13295,13295,1]);
  assert.equal(a.distribution.reduce((sum, n) => sum + n), 13284);
  assert.equal(analysis.scope.incidentCount, 2);
  assert.equal(analysis.scope.originalBytes, fullBytes);
  assert.ok(analysis.scope.bytes < fullBytes * 0.4);
  assert.ok(analysis.lines.some(line => line.includes('13284')));
  assert.ok(analysis.lines.some(line => line.includes('status=OK')));
  for (const id of [12,13295,13296]) {
    const saved = analysis.evidence.find(e => e.id === id);
    assert.equal(saved.raw, rows[id].raw);
    assert.equal(saved.evidenceScopeKey, 'A');
    assert.ok(analysis.lines.some(line => line.includes('[' + analysis.references.get(id) + '] ' + saved.raw)));
  }
  const retry = prepareInlineLogAnalysis(analysis.selectedEntries, { frozenScope: analysis.scope, previousEvidence: analysis.evidence, evidenceScopeKey: 'A' });
  assert.deepEqual(retry.lines, analysis.lines);
  assert.equal(retry.scope.originalBytes, fullBytes);
});
test('AC-11-1: volatile addresses and timestamps only; process/device/tag/stack/code/command remain distinct. Split is reversible.', async () => {
  const [{ createLogViewIndex }] = await models;
  const index = createLogViewIndex();
  const rows = [sample(1), sample(2), sample(3,{ message: '2026-12-15T01:02:03.456Z ' + sample(3).message }),
    sample(4,{deviceId:'B'}), sample(5,{pid:32}), sample(6,{tag:'Sock'}), sample(7,{source:'realtime'}),
    sample(8,{message:sample(8).message.replace('0x6A','0x6B')}),
    sample(9,{stack:'at app.A.run(A.kt:7)'}), sample(10,{stack:'at app.A.run(A.kt:8)'}),
    sample(11,{message:'connect failed cmd=0x12345678'}),sample(12,{message:'connect failed cmd=0x12345679'})];
  index.sync({ reset: true, upsertRows: rows });
  const original = index.query();
  assert.equal(original.issues.length, 10);
  assert.equal(original.issues[0].count, 3);
  const split = index.query({filter:{splitIncidents:[original.issues[0].signature]}});
  assert.equal(split.issues.length, 12);
  assert.deepEqual(index.query().issues, original.issues);
  assert.equal(index.query({ filter:{disableIncidents:true} }).issues.length,12);
});
test('AC-11-2: eviction, re-open and filter have no duplicate counts; original ids remain resolvable', async () => {
  const [{ createLogViewIndex }, { prepareInlineLogAnalysis }] = await models;
  const index = createLogViewIndex({ limit: 500 }), rows = Array.from({length:500},(_,i) => sample(i));
  index.sync({reset:true, upsertRows:rows});
  const before = index.query({}, {request:1});
  index.sync({upsertRows:[sample(500)]});
  const after = index.query({}, {request:2,base:1});
  assert.equal(after.evaluatedRows, 1);
  assert.deepEqual([after.issues[0].count,after.issues[0].representativeId,after.issues[0].lastId], [500,1,500]);
  assert.equal(index.query({filter:{text:'not found'}}).issues.length,0);
  index.sync({reset:true, upsertRows:rows});
  assert.deepEqual(index.query().issues, before.issues);
  const filtered = rows.filter(row => row.id >= 450);
  const groups = index.query({filter:{text:'0xf00001c'}}).issues;
  const selected = prepareInlineLogAnalysis(filtered, { incidents: groups });
  assert.ok(!selected.selectedEntries.some(e => e.id < 450));
});
test('paging an incident returns the right eight ids across block boundaries, without rescanning the window', async () => {
  const [{ createLogViewIndex }] = await models;
  const index = createLogViewIndex(), rows = Array.from({ length: 600 }, (_, i) => sample(i));
  index.sync({ reset: true, upsertRows: rows });
  const [group] = index.query({}, { request: 1 }).issues;
  const options = { filter: { incidentPage: { signature: group.signature, offset: 252 } } };
  const response = index.query(options, { request: 2, base: 1 });
  assert.equal(response.evaluatedRows, 0);
  assert.deepEqual(response.issues[0].memberIds, [252,253,254,255,256,257,258,259]);
  assert.deepEqual(index.query(options).issues, response.issues);
});
test('AC-11-2: pausing, cancelling and retrying do not double-count or resurrect old rows', async t => {
  const { createLogViewController } = await import('../src/shared/logViewClient.js');
  const view = createLogViewController({ createWorker: () => null });
  t.after(() => view.dispose());
  const untilReady = async () => {
    for (let i = 0; i < 200 && view.getSnapshot().pending; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(view.getSnapshot().pending, false);
    return view.getSnapshot().issues[0];
  };
  const entries = Array.from({ length: 512 }, (_, i) => sample(i));
  view.update({ entries, scopeKey: 'A' });
  const first = await untilReady();
  assert.equal(first.count, 512);
  const next = [...entries.slice(1), sample(512)];
  view.update({ entries: next, scopeKey: 'A', paused: true });
  assert.equal((await untilReady()).representative.id, 0);
  view.update({ entries: next, scopeKey: 'A', paused: false });
  view.cancel();
  assert.equal(view.getSnapshot().errorCode, 'QUERY_CANCELLED');
  view.retry();
  const after = await untilReady();
  assert.deepEqual([after.count, after.representative.id, after.last.id], [512,1,512]);
});
test('AC-11-2: capture source line count survives window eviction and clears only at the new boundary', async () => {
  const h = require('./helpers/log-capture-harness.cjs')();
  await h.api.startLogCapture({ deviceId: 'A' });
  h.children[0].stdout.write('12-01 12:00:00.000 31 32 E Net: addr=0xabcd1234\n'.repeat(50017));
  await h.api.stopLogCapture();
  const state = await h.handlers.get('log:getState')();
  assert.equal(state.sourceLines, 50017);
  assert.equal(state.entries.length, 50000);
  assert.equal(state.truncated, true);
  const batches = h.events.filter(event => event.channel === 'log:appendBatch');
  assert.equal(batches.at(-1).payload.sourceLines, 50017);
  await h.api.clearLogs({ source: 'realtime', deviceId: 'A' });
  assert.equal((await h.handlers.get('log:getState')()).sourceLines, 0);
});
test('AC-11-3: cancelling a real local gate preview redacts sampled evidence and performs zero sends', async t => {
  const { createOutboundGate } = require('../electron/lib/ai-outbound-gate.cjs');
  const { prepareBatch } = require('../electron/lib/ai-outbound-policy.cjs');
  const [{ createLogViewIndex }, { prepareInlineLogAnalysis }] = await models;
  const index = createLogViewIndex(), entries = [sample(1), sample(2)];
  entries[0].raw += ' password=fixture-secret';
  index.sync({ reset:true, upsertRows:entries });
  const prepared = prepareInlineLogAnalysis(entries,{ incidents: index.query().issues });
  const owner = { isDestroyed: () => false };
  let external = 0;
  const gate = createOutboundGate({ prepare: bodies => prepareBatch(bodies) });
  t.after(() => gate.cleanup());
  const op = gate.begin(owner);
  const body = JSON.stringify({ model: 'fixture-model', messages: [{role:'user',content:prepared.lines.join('\n')}],stream:false,temperature:0.2 });
  const task = gate.submit(op, null, body, () => { external++; });
  await new Promise(resolve => setImmediate(resolve));
  const previewId = gate.list(owner).pending[0].id;
  const preview = gate.get(owner, { previewId });
  assert.doesNotMatch(JSON.stringify(preview), /fixture-secret/);
  assert.match(JSON.stringify(preview), /count=2/);
  assert.equal(external, 0);
  await gate.decide(owner, { previewId, decision:'cancel' });
  await assert.rejects(task, { code:'AI_SEND_CANCELLED' });
  assert.equal(external, 0);
});
