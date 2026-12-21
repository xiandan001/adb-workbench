const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createEvidenceAdapter, MAX_SOURCE_BYTES } = require('../electron/lib/ai-workspace-evidence.cjs');
const { createAiWorkspaceService } = require('../electron/lib/ai-workspace-service.cjs');
const { createBuiltinClient } = require('../electron/lib/ai-workspace-client.cjs');
const { normalizeSelection } = require('../electron/lib/ai-workspace-selection.cjs');
const { parseAnalysis } = require('../electron/lib/ai-workspace-schema.cjs');
const result = { summary: 'Synthetic', findings: [{ title: 'Observed', detail: 'Only the fixture.', evidenceIds: ['E1'], citations: [{ evidenceId: 'E1', startLine: 1, endLine: 2000 }] }], hypotheses: [], nextSteps: [], limitations: [] };

test('more than 2000 long logcat rows survive a full snapshot, freeze and fake builtin-client transport unchanged', async () => {
  const rows = Array.from({ length: 2201 }, (_, i) => `10-26 10:00:00.123 123 456 I Fixture: row-${i} ${'ordinary diagnostic payload '.repeat(4)}`);
  const raw = rows.join('\n'); assert.ok(Buffer.byteLength(raw) > 128 * 1024);
  const adbCalls = [], sends = [];
  const evidence = createEvidenceAdapter({ runAdb: async (args, options) => {
    adbCalls.push({ args, options }); return { ok: true, stdout: args.includes('get-state') ? 'device' : raw };
  } });
  const client = createBuiltinClient({ getConfig: () => ({ url: 'https://fixture.invalid/chat', slot: 0, model: 'fixture' }), request: (_options, receive) => {
    const req = new EventEmitter(); req.destroy = () => {};
    req.end = body => {
      sends.push(JSON.parse(body)); queueMicrotask(() => {
        const res = new EventEmitter(); res.headers = {}; res.statusCode = 200; res.complete = false; res.destroy = () => {};
        receive(res); res.emit('data', Buffer.from(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) }, finish_reason: 'stop' }] })));
        res.complete = true; res.emit('end');
      });
    }; return req;
  } });
  const service = createAiWorkspaceService({ evidence, client, membership: async () => ({ activated: true, scope: 'vip' }) });
  const caseId = randomUUID();
  const collected = await service.call('collect', { caseId, mode: 'diagnose', deviceId: 'fixture-A', question: 'Only synthetic data.', checks: ['logcat_snapshot'] });
  assert.equal(collected.ok, true); assert.equal(sends.length, 0);
  const entry = collected.preview.entries[0];
  assert.equal(entry.lineCount, rows.length); assert.equal(entry.originalLineCount, rows.length); assert.equal(entry.retainedLineCount, rows.length);
  assert.equal(entry.truncated, false); assert.deepEqual(entry.originalLineNumbers, rows.map((_, i) => i + 1));
  assert.equal(entry.text, rows.map((row, i) => `[L${i + 1}] ${row}`).join('\n'));
  assert.equal(entry.events.length, 256); assert.equal(entry.events[0].clockBasis, 'device-local-year-unknown'); assert.ok(entry.timeWarning);
  assert.ok(adbCalls.find(call => call.args.includes('logcat')).options.maxBuffer > 128 * 1024);
  assert.deepEqual(adbCalls.find(call => call.args.includes('logcat')).args, ['-s', 'fixture-A', 'logcat', '-d', '-v', 'threadtime']);
  const analyzed = await service.call('analyze', { caseId, previewId: collected.preview.id, consent: true });
  assert.equal(analyzed.ok, true); assert.equal(sends.length, 1); assert.equal(sends[0].max_tokens, 3000);
  assert.deepEqual(JSON.parse(sends[0].messages[1].content).evidence, collected.preview.entries);
  assert.equal(analyzed.result.findings[0].citations[0].endLine, 2000);
});

test('a device snapshot beyond the old 2 MiB buffer preserves the first and final rows in verified parts', async t => {
  const { materialDir, discardMaterial } = require('../electron/lib/ai-material-freeze.cjs');
  const { readTextParts } = require('../electron/lib/ai-material-spool.cjs');
  const raw = 'first-row\n' + ('x'.repeat(1024) + '\n').repeat(3000) + 'last-row';
  const calls = [];
  const adapter = createEvidenceAdapter({ runAdb: async args => {
    calls.push(args[2]);
    return { ok: true, stdout: args.includes('get-state') ? 'device' : raw };
  } });
  const [entry] = (await adapter.collect({ deviceId: 'fixture-A', selectedChecks: ['logcat_snapshot'] })).entries;
  t.after(() => discardMaterial(entry));
  assert.deepEqual(calls, ['get-state', 'logcat', 'get-state']);
  assert.equal(entry.truncated, false);
  const metadata = JSON.parse(entry.text.split('\n')[0].slice(5));
  assert.equal(metadata.lines, 3002);
  let next = 1, first, last;
  for await (const part of readTextParts(materialDir(entry.provenance.binding), metadata)) {
    first ??= part.text;
    assert.equal(part.start, next);
    next = part.end + 1;
    last = part.text;
  }
  assert.equal(next, 3003);
  assert.match(first, /^\[L1\] first-row\n/);
  assert.match(last, /\[L3002\] last-row$/);
});

test('literal keyword context merges overlaps, filters locally and preserves original line positions after redaction', async () => {
  const adapter = createEvidenceAdapter({});
  const collected = await adapter.collect({ text: 'outside\nbefore\nERROR.* password=secret\nafter\nERROR.* again\nend\noutside',
    selection: { keywords: 'ERROR.*', contextLines: 1, maxLines: 2000 } });
  const entry = collected.entries[0];
  assert.deepEqual(entry.originalLineNumbers, [2, 3, 4, 5, 6]);
  assert.equal(entry.originalLineCount, 7); assert.equal(entry.selectedLineCount, 5); assert.equal(entry.lineCount, 5);
  assert.doesNotMatch(entry.text, /secret|outside/); assert.match(entry.text, /ERROR\.\*/);
  assert.equal(entry.redactions, 1);
});

test('time filters preserve local/source clock basis and reject invalid or reversed boundaries', async () => {
  const adapter = createEvidenceAdapter({});
  const text = ['2026-10-26T09:00:00Z old', '2026-10-26T10:00:00Z yes', 'unknown timestamp', '2026-10-26T11:00:00Z late'].join('\n');
  const entry = (await adapter.collect({ text, selection: { from: '2026-10-26T09:30:00Z', to: '2026-10-26T10:30:00Z', contextLines: 0 } })).entries[0];
  assert.deepEqual(entry.originalLineNumbers, [2]); assert.equal(entry.events[0].timestamp, '2026-10-26T10:00:00Z'); assert.ok(entry.timeWarning);
  assert.equal(normalizeSelection({ maxLines: 2001 }).maxLines, 2001);
  for (const selection of [{ from: 'garbage' }, { from: '2026-02-30T10:00' }, { from: '2026-10-27T10:00', to: '2026-10-26T10:00' }, { maxLines: 1.5 }, { contextLines: 21 }, { keywords: 'x'.repeat(513) }, { expression: '.*' }]) assert.throws(() => normalizeSelection(selection), { code: 'AI_SELECTION' });
});

test('yearless device times remain explicitly yearless; unknown serial receipt times are not promoted to event times', async () => {
  const adapter = createEvidenceAdapter({ getSerial: () => ({ terminal: { sessionId: 's', path: 'COM-fixture', entries: [{ sessionId: 's', time: '2026-10-26T10:00:00Z', direction: 'RX', text: 'fixture', hex: Buffer.from('fixture').toString('hex'), bytes: 7 }] } }) });
  const source = adapter.list()[0];
  const receipt = (await adapter.collect({ sourceIds: [source.id] })).entries[0];
  assert.deepEqual(receipt.events, []); assert.ok(receipt.timeWarning);
  await assert.rejects(adapter.collect({ sourceIds: [source.id], selection: { from: '2026-10-26T09:00' } }), { code: 'AI_EVIDENCE_EMPTY' });
  const yearless = (await adapter.collect({ text: '10-26 10:00:00.000 1 2 I yes\n10-26 12:00:00.000 1 2 I no', selection: { from: '2026-10-26T09:00', to: '2026-10-26T11:00' } })).entries[0];
  assert.equal(yearless.lineCount, 1); assert.equal(yearless.events[0].clockBasis, 'device-local-year-unknown');
});

test('multiline redaction retains stable numbering and large Unicode inputs do not fail the former 20 MiB budget', async t => {
  const adapter = createEvidenceAdapter({});
  const entry = (await adapter.collect({ text: 'begin\n-----BEGIN PRIVATE KEY-----\nprivate-data\n-----END PRIVATE KEY-----\nend' })).entries[0];
  assert.equal(entry.lineCount, 5); assert.deepEqual(entry.originalLineNumbers, [1, 2, 3, 4, 5]); assert.doesNotMatch(entry.text, /private-data/);
  const text = ('中'.repeat(128) + '\n').repeat(Math.ceil((MAX_SOURCE_BYTES + 1) / 385));
  const long = (await adapter.collect({ text })).entries[0];
  t.after(() => require('../electron/lib/ai-material-freeze.cjs').discardMaterial(long));
  assert.equal(long.truncated, false); assert.equal(long.provenance.origin, 'workspace-batches');
  assert.equal(long.selectedLineCount, Math.ceil((MAX_SOURCE_BYTES + 1) / 385));
  assert.equal(JSON.parse(long.text.split('\n')[0].slice(5)).lines, long.selectedLineCount);
  assert.doesNotMatch(long.text, /\ufffd/);
});

test('line citations reject unknown IDs, missing source membership, reversed, fractional and out-of-bounds positions', () => {
  const evidence = [{ id: 'E1', text: '[L1] one\n[L2] two', lineCount: 2 }, { id: 'E2', text: '[L1] other', lineCount: 1 }];
  const answer = { ...result, findings: [{ ...result.findings[0], citations: [{ evidenceId: 'E1', startLine: 1, endLine: 2 }] }] };
  assert.equal(parseAnalysis(JSON.stringify(answer), evidence).findings[0].citations[0].endLine, 2);
  for (const citation of [{ evidenceId: 'E99', startLine: 1, endLine: 1 }, { evidenceId: 'E2', startLine: 1, endLine: 1 },
    { evidenceId: 'E1', startLine: 2, endLine: 1 }, { evidenceId: 'E1', startLine: 0, endLine: 1 }, { evidenceId: 'E1', startLine: 1, endLine: 3 }, { evidenceId: 'E1', startLine: 1.5, endLine: 2 }]) {
    assert.throws(() => parseAnalysis(JSON.stringify({ ...answer, findings: [{ ...answer.findings[0], citations: [citation] }] }), evidence), { code: 'invalid_evidence' });
  }
});

test('50k log records and 10k serial records stream in full while yielding to the main loop', async t => {
  const payload = 'fixture '.repeat(10), hex = Buffer.from(payload).toString('hex');
  for (const kind of ['log', 'serial']) {
    let reads = 0;
    const count = kind === 'log' ? 50000 : 10000;
    const rows = Array.from({ length: count }, (_, i) => ({ sessionId: 'fixture-session', time: i, direction: 'RX', bytes: Buffer.byteLength(payload),
      get raw() { reads++; return payload; }, get hex() { reads++; return hex; }, get text() { throw Error('AI must derive serial evidence from exact bytes, not decoded controls'); } }));
    const adapter = createEvidenceAdapter(kind === 'log'
      ? { getLogs: () => [{ source: 'file', identity: 'fixture-large', entries: rows }] }
      : { getSerial: () => ({ terminal: { sessionId: 'fixture-session', path: 'COM-fixture', entries: rows } }) });
    const source = adapter.list()[0]; assert.equal(reads, 0);
    const started = performance.now();
    let ticks = 0;
    const pulse = setInterval(() => ticks++, 1);
    t.after(() => clearInterval(pulse));
    const snapshot = await adapter.collect({ sourceIds: [source.id] });
    clearInterval(pulse);
    t.diagnostic(`${kind}: ${reads}/${count} payloads read, ${(performance.now()-started).toFixed(1)}ms, ${ticks} ticks`);
    assert.equal(reads, count); assert.ok(ticks > 0);
    const entry = snapshot.entries[0];
    t.after(() => require('../electron/lib/ai-material-freeze.cjs').discardMaterial(entry));
    assert.equal(entry.originalLineCount, count); assert.equal(entry.selectedLineCount, count);
    assert.equal(entry.truncated, false); assert.equal(entry.provenance.origin, 'workspace-batches');
    assert.ok(Buffer.byteLength(entry.text) < 128 * 1024);
  }
});

test('a cancelled retained source stops between batches before visiting its tail', async () => {
  const controller = new AbortController();
  let reads = 0;
  const entries = Array.from({ length: 10000 }, () => ({ get raw() {
    if (++reads === 100) controller.abort();
    return 'data';
  } }));
  const adapter = createEvidenceAdapter({ getLogs: () => [{ source: 'file', identity: 'cancel', entries }] });
  await assert.rejects(adapter.collect({ sourceIds: [adapter.list()[0].id], signal: controller.signal }), { code: 'CANCELLED' });
  assert.ok(reads <= 512);
});

test('a multi-line source record keeps all lines, and a truncated private-key block stays redacted', async t => {
  const adapter = createEvidenceAdapter({ getLogs: () => [{ source: 'file', identity: 'fixture-lines', entries: [{ raw: 'tiny\n'.repeat(100000) }] }] });
  const entry = (await adapter.collect({ sourceIds: [adapter.list()[0].id] })).entries[0];
  t.after(() => require('../electron/lib/ai-material-freeze.cjs').discardMaterial(entry));
  assert.equal(entry.originalLineCount, 100000); assert.equal(entry.selectedLineCount, 100000); assert.equal(entry.truncated, false);
  const hidden = createEvidenceAdapter({});
  const result = (await hidden.collect({ text: 'partial-secret-fragment\n-----END PRIVATE KEY-----\nvisible' })).entries[0];
  assert.doesNotMatch(result.text, /partial-secret-fragment/); assert.match(result.text, /visible/);
});
