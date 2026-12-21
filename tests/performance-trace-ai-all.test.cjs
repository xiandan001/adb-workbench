const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { field, packet } = require('./helpers/perfetto-sample.cjs');
const { createTraceService } = require('../electron/lib/performance-trace.cjs');
const { createHandoffBroker } = require('../electron/lib/ai-analysis-handoff.cjs');
const { createEvidenceBasketStore } = require('../electron/lib/ai-evidence-basket-store.cjs');
const { runWorkspaceJob, cleanupWorkspaceProcessor } = require('../electron/lib/ai-workspace-processor.cjs');
const { createAiWorkspaceService } = require('../electron/lib/ai-workspace-service.cjs');
const { analysisMessages } = require('../electron/lib/analysis-language.cjs');
const { prepareBody } = require('../electron/lib/ai-outbound-policy.cjs');

const total = 24577;
test('full anomaly encoding preserves mixed measurements and rejects missing or excess records', () => {
  const { createAnomalyEvidence } = require('../electron/lib/performance-trace-ai.cjs');
  const args = { total: 3, startMs: 123, counts: { frame: 1, io: 1, memory: 1 } };
  const data = createAnomalyEvidence(args);
  const event = { pid: 9, offset: 65, startMs: 127.125, durationMs: 4, thread: 'PRIVATE', label: 'PRIVATE' };
  data.add({ ...event, kind: 'frame', jankType: 64 });
  data.add({ ...event, kind: 'memory', deltaKiB: 65536, count: 5 });
  assert.throws(() => data.finish({}), { code: 'changed' });
  data.add({ ...event, kind: 'io', count: 87 });
  const text = data.finish({ clock: 'unknown', clipped: true, unverified: ['launch', 'PRIVATE'] });
  assert.match(text, /A1,frame,4.125,4,9,65,appDeadline/);
  assert.match(text, /A2,memory,4.125,4,9,65,memory,65536,5/);
  assert.match(text, /A3,io,4.125,4,9,65,io,87/);
  assert.doesNotMatch(text, /PRIVATE/);
  assert.throws(() => data.add({ ...event, kind: 'drop' }), { code: 'changed' });
});

function frames() {
  const chunks = [packet(1, 2, field(1, Buffer.concat([field(1, 7), field(3, 'PRIVATE-thread')])))];
  let offset = chunks[0].length;
  const expected = [];
  for (let i = 0; i < total; i++) {
    const time = 20000000 + i * 1024, drop = i === total - 1, duration = drop ? 777 : 48;
    const first = packet(time, 76, field(4, Buffer.concat([field(1, i + 1), field(4, 7), field(6, drop ? 4 : 1)])));
    const last = packet(time + duration, 76, field(5, field(1, i + 1)));
    expected.push([i + 1, drop ? 'drop' : 'frame', i * 1024, duration, 7, offset]);
    chunks.push(first, last);
    offset += first.length + last.length;
  }
  return { bytes: Buffer.concat(chunks), expected };
}

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'perfetto-ai-'));
  const traces = createTraceService({ root: path.join(temp, 'library'), device: {}, parse: assert.fail });
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false }), published = [];
  const broker = createHandoffBroker({
    getOwner: () => owner, publish: (sender, data) => { assert.equal(sender, owner); published.push(data); },
    freeze: (args, options) => runWorkspaceJob('freeze', args, options),
    readReference: (ref, options) => traces.aiContext(ref, options),
    basket: createEvidenceBasketStore({ filename: path.join(temp, 'basket.json') }),
  });
  t.after(async () => {
    broker.cleanup();
    await traces.cleanup();
    await cleanupWorkspaceProcessor();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 });
  });
  const { bytes, expected } = frames();
  const file = path.join(temp, 'PRIVATE-file.pftrace');
  await fs.writeFile(file, bytes);
  const report = await traces.importTrace('frames', () => file);
  assert.equal(report.summary.events.length, 80);
  assert.ok(report.summary.events.some(event => event.thread === 'PRIVATE-thread'));
  assert.deepEqual(report.summary.anomalyCounts, { frame: total - 1, drop: 1 });
  const reference = { kind: 'perfetto', id: report.id, digest: report.digest };
  return { broker, published, expected, reference, traces, owner };
}

function outbound(request) {
  const messages = analysisMessages(request.systemPrompt, [], request.userContent);
  const { body } = prepareBody(JSON.stringify({ model: 'fixture', stream: false, max_tokens: request.maxTokens, messages }),
    { contentFormat: 'workspace-json' });
  return JSON.parse(JSON.parse(body).messages.find(m => m.role === 'user').content);
}

test('all Perfetto anomalies survive the basket, preview and every outbound map request exactly once', async t => {
  const { broker, published, expected, reference } = await fixture(t);
  const { handoffId } = await broker.createFromRenderer({ reference });
  assert.deepEqual(published, [{ handoffId }]);
  const source = broker.get(handoffId);
  assert.equal(source.origin, 'perfetto');
  assert.equal(source.truncated, false);
  assert.equal(source.entries, undefined);
  assert.match(source.title.replace(/,/g, ''), /24577/);

  const sent = [], plans = [];
  let failBatch = true;
  const workspace = createAiWorkspaceService({
    membership: async () => ({ activated: true, scope: 'vip' }),
    processor: runWorkspaceJob, resolveBasket: broker.resolveBasket, client: assert.fail,
    onMaterialBudget: value => plans.push(value),
    batchClient: async requests => {
      sent.push(...requests.map(outbound));
      const replies = requests.map(() => ({ ok: true, text: JSON.stringify({
        summary: 'Synthetic result', findings: [], hypotheses: [], nextSteps: [], limitations: [],
      }) }));
      if (failBatch) replies[1] = { ok: false, code: 'network' };
      return replies;
    },
  });
  t.after(() => workspace.dispose());
  const caseId = randomUUID();
  const collected = await workspace.call('collect', {
    caseId, mode: 'analysis', question: source.question, basketRevision: source.basketRevision, basketItemIds: [handoffId],
  });
  assert.equal(collected.ok, true, collected.error);
  const { preview } = collected;
  assert.equal(preview.truncated, false);
  assert.equal(preview.entries.length, 1);
  const entry = preview.entries[0];
  const meta = JSON.parse(entry.text.split('\n')[0].replace(/^\[L1\] /, ''));
  assert.equal(meta.scope, 'all-anomalies');
  assert.equal(meta.included, total);
  assert.equal(meta.anomalyCount, total);
  assert.equal(entry.lineCount, entry.originalLineCount);
  assert.equal(entry.targetKey, null);
  const args = { caseId, previewId: preview.id };
  assert.equal((await workspace.call('analyze', args)).ok, false);
  assert.equal(sent.length, 0);
  args.consent = true;
  const failed = await workspace.call('analyze', args);
  assert.equal(failed.code, 'network');
  assert.equal(failed.turn, undefined);
  assert.equal(sent.some(item => item.partialResults), false);
  failBatch = false;
  sent.length = 0;
  const completed = await workspace.call('analyze', args);
  assert.equal(completed.ok, true, completed.error);
  const maps = sent.slice(0, -1);
  assert.ok(maps.length > 1);
  assert.equal(sent.at(-1).partialResults.length, maps.length);
  assert.equal(plans.at(-1).requestCount, maps.length);
  const actual = [];
  for (const map of maps) {
    assert.equal(map.evidence.length, 1);
    const chunk = map.evidence[0];
    assert.match(chunk.timeBasis, /pid/i);
    assert.match(chunk.timeBasis, /byte|offset|偏移/i);
    for (const [, ordinal, kind, start, duration, pid, offset] of chunk.text.matchAll(/\bA(\d+),([\w-]+),([\d.-]+),([\d.]+),(\d+),(\d+),/g)) {
      actual.push([+ordinal, kind, +start, +duration, +pid, +offset]);
    }
  }
  assert.equal(actual.length, total);
  for (let i = 0; i < total; i++) assert.deepEqual(actual[i], expected[i], 'anomaly #' + (i + 1));
  const serialized = JSON.stringify(sent);
  for (const secret of ['PRIVATE-', reference.id, reference.digest, '.pftrace']) assert.equal(serialized.includes(secret), false, secret);
  t.diagnostic(JSON.stringify({ anomalies: actual.length, maps: maps.length, requests: sent.length,
    lines: entry.lineCount, sourceBytes: plans.at(-1).sourceBytes, last: actual.at(-1) }));
});

test('an interrupted handoff, forged reference or obsolete digest cannot publish partial trace material', async t => {
  const { broker, published, reference, traces, owner } = await fixture(t);
  await assert.rejects(broker.createFromRenderer({ reference: { ...reference, path: 'PRIVATE-file' } }), { code: 'AI_HANDOFF' });
  await assert.rejects(broker.createFromRenderer({ reference: { ...reference, digest: '0'.repeat(64) } }), { code: 'changed' });
  const bringing = broker.createFromRenderer({ reference });
  owner.emit('did-start-navigation', {}, 'fixture', false, true);
  await assert.rejects(bringing);
  assert.deepEqual(published, []);
  assert.equal((await broker.list()).items.length, 0);

  const indexed = await traces.aiContext(reference);
  await traces.cleanup();
  const cold = await traces.aiContext(reference);
  assert.ok(indexed.text === cold.text, 'valid raw reparse must match the cached index exactly');
  assert.equal((cold.text.match(/\bA\d+,/g) || []).length, total);
});
