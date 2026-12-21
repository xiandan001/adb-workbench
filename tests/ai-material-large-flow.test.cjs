'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { createEvidenceAdapter } = require('../electron/lib/ai-workspace-evidence.cjs');
const { createAiWorkspaceService } = require('../electron/lib/ai-workspace-service.cjs');
const { runWorkspaceJob, cleanupWorkspaceProcessor, createWorkerReportStore } = require('../electron/lib/ai-workspace-processor.cjs');
const { analysisMessages } = require('../electron/lib/analysis-language.cjs');
const { prepareBody } = require('../electron/lib/ai-outbound-policy.cjs');
const { validateReport } = require('../electron/lib/ai-workspace-history.cjs');

const total = 22000;
test('default selection scans the beginning of a 10,101-line input before applying keywords', async () => {
  const evidence = createEvidenceAdapter({});
  const text = Array.from({ length: 10101 }, (_, i) => i === 0 ? 'FIRSTONLY' : 'row-' + (i + 1)).join('\n');
  const [all] = (await evidence.collect({ text })).entries;
  assert.equal(all.originalLineCount, 10101);
  assert.equal(all.lineCount, 10101);
  assert.ok(all.text.startsWith('[L1] FIRSTONLY\n') && all.text.endsWith('[L10101] row-10101'));
  const [match] = (await evidence.collect({ text, selection: { keywords: 'FIRSTONLY', contextLines: 0 } })).entries;
  assert.equal(match.text, '[L1] FIRSTONLY');
  assert.deepEqual(match.originalLineNumbers, [1]);
});
const body = 'x'.repeat(1024);
const log = ['first log line', 'last log line'];
function line(n) {
  if (n === 3) return '-----BEGIN PRIVATE KEY-----';
  if (n === 4) return 'SENSITIVE_SYNTHETIC_KEY';
  if (n === 5) return '-----END PRIVATE KEY-----';
  return 'row-' + n + ' ' + body + (n % 500 === 0 ? ' 测试🔎' : '');
}

function outbound(request) {
  const messages = analysisMessages(request.systemPrompt, [], request.userContent);
  const { body } = prepareBody(JSON.stringify({ model: 'offline-fixture', messages, stream: false, max_tokens: 3000 }),
    { contentFormat: 'workspace-json' });
  assert.doesNotMatch(body, /SENSITIVE_SYNTHETIC_KEY|text\.bin|text\.idx/);
  return JSON.parse(JSON.parse(body).messages.find(message => message.role === 'user').content);
}

test('ordinary workspace material over 20 MiB plus a separate log reaches the reviewed requests exactly once', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'awb-material-flow-'));
  const previous = process.env.VEYLO_AI_TEST_MATERIALS;
  let workspace;
  process.env.VEYLO_AI_TEST_MATERIALS = root;
  t.after(async () => {
    await workspace?.dispose();
    await cleanupWorkspaceProcessor();
    if (previous === undefined) delete process.env.VEYLO_AI_TEST_MATERIALS;
    else process.env.VEYLO_AI_TEST_MATERIALS = previous;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const evidence = createEvidenceAdapter({
    processor: runWorkspaceJob, runAdb: assert.fail,
    getLogs: () => [{ source: 'file', identity: 'source-1', entries: log.map(raw => ({ raw })) }],
  });
  const caseId = randomUUID();
  let mode = 'cancel', calls = 0, maps = 0, merges = 0, checkpoint;
  const counts = new Map();
  const progress = [];
  const recent = createWorkerReportStore({ directory: path.join(root, 'recent'), recent: true });
  workspace = createAiWorkspaceService({
    recent,
    onProgress: value => progress.push(value),
    processor: runWorkspaceJob, evidence, membership: async () => ({ activated: true, scope: 'vip' }),
    client: assert.fail,
    batchClient: async requests => {
      calls++;
      if (mode === 'cancel') await workspace.call('cancel', { caseId });
      try {
        assert.ok(requests.length > 0 && requests.length <= 16);
        return requests.map((request, index) => {
          if (mode === 'error' && index === requests.length - 1) return { ok: false, code: 'network' };
          const data = outbound(request);
          if (mode === 'success') {
            if (data.partialResults) {
              merges++;
              assert.ok(data.partialResults.length > 1);
            } else {
              maps++;
              assert.ok(data.evidence.length);
              for (const entry of data.evidence) {
                const counter = counts.get(entry.id);
                assert.ok(counter, 'unknown evidence source ' + entry.id);
                for (const actual of entry.text.split('\n')) {
                  const n = ++counter.lines;
                  const expected = counter.log ? log[n - 1] : n >= 3 && n <= 5 ? '[REDACTED]' : line(n);
                  assert.equal(actual, '[L' + n + '] ' + expected, 'mismatch at ' + entry.id + ' line ' + n);
                }
              }
            }
          }
          const ref = request.mapping.at(-1);
          const position = mode === 'bad-reference' ? Number.MAX_SAFE_INTEGER : ref.lineEnd;
          return { ok: true, text: JSON.stringify({
            summary: 'Offline result', hypotheses: [], nextSteps: [], limitations: [],
            findings: [{ title: 'Observation', detail: 'Synthetic data only', evidenceIds: [ref.evidenceId],
              citations: [{ evidenceId: ref.evidenceId, startLine: position, endLine: position }] }],
          }) };
        });
      } catch (error) { checkpoint = error; throw error; }
    },
  });
  const collected = await workspace.call('collect', { caseId, mode: 'analysis', question: 'Review only this synthetic evidence.',
    text: Array.from({ length: total }, (_, i) => line(i + 1)).join('\n'), sourceIds: [evidence.list()[0].id] });
  assert.ok(collected.ok, collected.error);
  const { preview, materialBudget } = collected;
  assert.equal(preview.entries.length, 2);
  const batched = preview.entries.find(entry => entry.source === 'text');
  assert.equal(batched.provenance.origin, 'workspace-batches');
  assert.equal(batched.truncated, false);
  assert.ok(materialBudget.batched.bytes > 20 * 1024 ** 2);
  assert.ok(materialBudget.batched.parts > 64);
  assert.ok(materialBudget.batched.lines >= total);
  assert.ok(Buffer.byteLength(JSON.stringify(preview)) < 128 * 1024);
  const read = args => workspace.call('materialPart', { binding: batched.provenance.binding, ...args });
  const tail = await read({ line: total });
  assert.equal(tail.ok, true, tail.error);
  assert.equal(tail.part.end, total);
  assert.ok(tail.part.text.endsWith('[L' + total + '] ' + line(total)));
  assert.equal((await read({ part: 0 })).part.start, 1);
  assert.equal((await read({ line: total + 1 })).ok, false);
  assert.equal((await read({ binding: '0'.repeat(64), line: 1 })).ok, false);
  for (const entry of preview.entries) counts.set(entry.id, { lines: 0, log: entry.source === 'log' });
  const request = { caseId, previewId: preview.id };
  assert.equal((await workspace.call('analyze', request)).ok, false);
  assert.equal(calls, 0, 'nothing can leave the workspace before consent');
  request.consent = true;
  for (mode of ['cancel', 'error', 'bad-reference']) {
    const result = await workspace.call('analyze', request);
    if (checkpoint) throw checkpoint;
    assert.equal(result.ok, false, mode);
    assert.equal(result.turn, undefined, mode);
    if (mode === 'cancel') assert.equal(result.cancelled, true);
    if (mode === 'error') assert.equal(result.code, 'network');
    if (mode === 'bad-reference') assert.match(result.code, /invalid_evidence|AI_CONTEXT_REFERENCE/);
  }
  mode = 'success';
  assert.deepEqual(await recent.list(), []);
  request.streamId = randomUUID();
  const completed = await workspace.call('analyze', request);
  if (checkpoint) throw checkpoint;
  assert.ok(completed.ok, completed.error);
  assert.ok(completed.turn?.id);
  const last = completed.turn.result.findings[0].citations[0];
  assert.equal(last.evidenceId, batched.id);
  assert.equal(last.endLine, total);
  assert.equal(validateReport(completed.turn).result.findings[0].citations[0].endLine, total);
  const batches = Math.ceil(materialBudget.batched.parts / 8);
  assert.ok(progress.every(p => p.totalBatches === batches && p.caseId === caseId && p.streamId === request.streamId));
  assert.deepEqual(progress.filter(p => p.phase === 'analyzing').map(p => p.currentBatch),
    Array.from({ length: batches }, (_, i) => i + 1));
  assert.deepEqual(progress.filter(p => p.phase === 'summarizing').map(p => p.completedBatches), [5, 9]);
  assert.deepEqual(progress.slice(-2).map(p => [p.phase, p.completedBatches]), [['finalizing', batches], ['validating', batches]]);
  const history = createWorkerReportStore({ directory: path.join(root, 'reports') });
  const saved = await history.save(completed.turn, 'Long material');
  const reopened = await history.load(saved.id);
  assert.deepEqual(reopened.result.findings[0].citations[0], last);
  const exported = await runWorkspaceJob('reportText', { report: reopened });
  assert.match(exported, /"endLine": 22000/);
  const bad = structuredClone(reopened);
  bad.result.findings[0].citations[0].endLine++;
  assert.throws(() => validateReport(bad), { code: 'invalid_evidence' });
  assert.ok(maps > 64 && merges > 1);
  for (const counter of counts.values()) assert.equal(counter.lines, counter.log ? log.length : total);
  assert.ok(completed.recentItem, completed.historyWarning);
  await workspace.dispose();
  await cleanupWorkspaceProcessor();
  workspace = createAiWorkspaceService({ recent, history, evidence, client: assert.fail, confirmDelete: async () => true });
  const id = completed.recentItem.id;
  const restored = await workspace.call('historyLoad', { id });
  assert.ok(restored.ok, restored.error);
  const restoredTail = await read({ line: total });
  assert.ok(restoredTail.ok, restoredTail.error);
  assert.match(restoredTail.part.text, /row-22000 /);
  assert.equal((await workspace.call('historyDelete', { id })).ok, true);
  assert.equal((await read({ line: total })).ok, true, 'named report still references the material');
  t.diagnostic(JSON.stringify({ maps, merges, checked: Object.fromEntries(counts), ...materialBudget.batched }));
});

test('a multi-part single evidence line still permits only [L1] in saved reports', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'awb-single-line-'));
  const previous = process.env.VEYLO_AI_TEST_MATERIALS;
  process.env.VEYLO_AI_TEST_MATERIALS = root;
  t.after(async () => {
    await cleanupWorkspaceProcessor();
    if (previous === undefined) delete process.env.VEYLO_AI_TEST_MATERIALS;
    else process.env.VEYLO_AI_TEST_MATERIALS = previous;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const adapter = createEvidenceAdapter({ processor: runWorkspaceJob });
  const { entries } = await adapter.collect({ text: 'x'.repeat(131071) + '🌷文'.repeat(180000) });
  assert.equal(entries[0].originalLineCount, 1);
  assert.ok(entries[0].lineCount > 2);
  const report = { id: randomUUID(), kind: 'analysis', createdAt: new Date().toISOString(),
    preview: { id: randomUUID(), question: 'Synthetic', entries },
    result: { summary: 'Synthetic', findings: [{ title: 'Fact', detail: 'Sample', evidenceIds: ['E1'],
      citations: [{ evidenceId: 'E1', startLine: 1, endLine: 1 }] }], hypotheses: [], nextSteps: [], limitations: [] } };
  const history = createWorkerReportStore({ directory: path.join(root, 'reports') });
  const saved = await history.save(report, 'One line');
  assert.equal((await history.load(saved.id)).result.findings[0].citations[0].endLine, 1);
  report.result.findings[0].citations[0].endLine = 2;
  assert.throws(() => validateReport(report), { code: 'invalid_evidence' });
  report.preview.entries[0].provenance.trust = 'renderer-view';
  assert.throws(() => validateReport(report), { code: 'AI_REPORT' });
});
