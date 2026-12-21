const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID, createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { createBuiltinClient, createBuiltinBatchClient, LIMITS } = require('../electron/lib/ai-workspace-client.cjs');
const { createOutboundTransport } = require('../electron/lib/ai-outbound-transport.cjs');
const { prepareBatch } = require('../electron/lib/ai-outbound-policy.cjs');
const { prepareOutbound } = require('../electron/lib/ai-outbound-processor.cjs');
const { computeWorkspaceJob } = require('../electron/lib/ai-workspace-compute.cjs');
const { createEvidenceAdapter } = require('../electron/lib/ai-workspace-evidence.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate) { for (let index = 0; index < 100; index++) { if (predicate()) return; await tick(); } assert.fail('Workspace consent fixture did not settle'); }
const responses = {
  plan: { checks: ['device_info'], reason: 'Only a synthetic fixture' },
  analyze: { summary: 'Synthetic observation', findings: [], hypotheses: [], nextSteps: [], limitations: [] },
  generateTask: { name: 'Synthetic draft', description: 'Observation only', steps: [{ type: 'screenshot', label: 'Observe the explicitly selected target' }] },
};

// Load the actual production register/factory. Only environment/configuration,
// devices, storage, processor scheduling and the final network socket are faked.
function fixture({ method = 'plan', holdResponse = false, serialRows, externalModel = null } = {}) {
  const calls = [], handlers = new Map(), config = { url: 'https://workspace.fixture/v1/chat', model: 'fixture', slot: 0 };
  let nextErrorCode;
  const owner = Object.assign(new EventEmitter(), { id: 7, mainFrame: {}, isDestroyed: () => false, send() {} });
  const window = { webContents: owner, isDestroyed: () => false };
  const membership = async () => externalModel ? { activated: false, scope: 'free' } : { activated: true, scope: 'vip' };
  const requestExternal = (options, callback) => {
    const req = new EventEmitter(), call = { options, body: null, req };
    calls.push(call); req.setTimeout = () => req; req.destroy = () => { req.destroyed = true; };
    req.end = body => {
      call.body = body;
      const native = 'data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(responses[method]) }) + '\n\n'
        + 'data: ' + JSON.stringify({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 12, output_tokens: 5 } } }) + '\n\n';
      queueMicrotask(() => callback(Object.assign(Readable.from([Buffer.from(native)]), {
        statusCode: 200, headers: { 'content-type': 'text/event-stream' }, complete: true,
      })));
    };
    return req;
  };
  const transport = createOutboundTransport({ getOwner: () => owner, trustedOwner: () => owner, getEndpoint: () => config.url,
    requestExternal,
    getAppModelTarget: () => externalModel && {
      ...externalModel, destination: { name: 'Fixture ChatGPT', host: 'api.openai.com', model: externalModel.model, protocol: 'openai-responses', source: 'chatgpt' },
      validate: async () => {}, getAccessToken: async () => 'fixture-token',
    },
    membership, prepare: async (bodies, options) => prepareBatch(bodies, options), request: (options, callback) => {
      const req = new EventEmitter(), call = { options, body: null, req };
      calls.push(call); req.setTimeout = () => req;
      req.destroy = error => { req.destroyed = true; if (error) queueMicrotask(() => req.emit('error', error)); };
      req.end = body => {
        call.body = body;
        if (holdResponse) { call.reply = callback; return; }
        queueMicrotask(() => {
          if (nextErrorCode) { req.emit('error', Object.assign(new Error('private fixture socket detail'), { code: nextErrorCode })); return; }
          const res = Object.assign(new EventEmitter(), { statusCode: 200, headers: {}, complete: false, destroy() { this.destroyed = true; } });
          callback(res);
          res.emit('data', Buffer.from(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(responses[method]) } }],
            usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 } })));
          res.complete = true; res.emit('end');
        });
      };
      return req;
    } });
  const filename = path.join(__dirname, '../electron/lib/ai-workspace.cjs'), module = { exports: {} };
  const overrides = {
    './ai-material-freeze.cjs': require('../electron/lib/ai-material-freeze.cjs'),
    './app-context.cjs': { getMainWindow: () => window }, './ssh.cjs': {}, './serial.cjs': {}, './log-analyzer.cjs': {}, './adb-runtime.cjs': {},
    './ai-outbound-transport.cjs': transport, './vip.cjs': { getStatusAsync: membership },
    './ai-tools.cjs': { getExternalModelSelection: () => externalModel },
    './ai-workspace-client.cjs': { createBuiltinClient: options => createBuiltinClient({ ...options, getConfig: () => config }),
      createBuiltinBatchClient: options => createBuiltinBatchClient({ ...options, getConfig: () => config }) },
    './ai-workspace-processor.cjs': { runWorkspaceJob: computeWorkspaceJob, cleanupWorkspaceProcessor() {}, createWorkerReportStore: () => ({}) },
    './ai-workspace-evidence.cjs': { createEvidenceAdapter: () => serialRows
      ? createEvidenceAdapter({ processor: computeWorkspaceJob, getSerial: () => ({ terminal: { sessionId: 'synthetic-session', path: 'COM-FIXTURE', entries: serialRows } }) })
      : { list: () => [], collect: ({ text }) => computeWorkspaceJob('freeze', { sources: [{ kind: 'text', label: 'Synthetic selected evidence', text }] }) } },
    electron: { app: { getPath: () => path.join(__dirname, 'never-created-fixture-profile') }, dialog: {} },
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, require: id => Object.hasOwn(overrides, id) ? overrides[id]
    : id === './ai-workspace-service.cjs' || id === './localization.cjs' ? require(path.join(__dirname, '../electron/lib', id))
      : id === 'node:path' ? path : assert.fail(`Unexpected runtime dependency: ${id}`) }, { filename });
  // Activity must be inert in this private fixture; no production profile/store.
  overrides['./workbench-activity.cjs'] = { begin() {}, update() {}, finish() {} };
  module.exports.register({ handle: (channel, handler) => handlers.set(channel, handler) });
  const event = { sender: owner, senderFrame: owner.mainFrame };
  const call = (name, args) => handlers.get(`ai-workspace:${name}`)(event, args);
  async function pending() { await until(() => transport.gate.list(owner).pending.length); return transport.gate.list(owner).pending[0]; }
  async function approve(preview) {
    const full = transport.gate.get(owner, { previewId: preview.id });
    assert.equal((await transport.gate.decide(owner, { previewId: preview.id, decision: 'send' })).ok, true);
    return full;
  }
  return { owner, transport, calls, call, pending, approve, setErrorCode: value => { nextErrorCode = value; },
    setModel: value => { externalModel = value; },
    cleanup: () => { module.exports.cleanup(); transport.cleanup(); } };
}

for (const method of ['plan', 'analyze', 'generateTask']) {
  test(`production workspace ${method} freezes all final messages and sends only after complete explicit review`, async t => {
    const f = fixture({ method }); t.after(f.cleanup);
    const caseId = randomUUID(), args = { caseId, ...(method === 'generateTask' ? { goal: 'Observe --password PRIVATE-QUESTION next' } : { question: 'Review --password PRIVATE-QUESTION next' }) };
    let evidencePreview;
    if (method === 'analyze') {
      const collected = await f.call('collect', { ...args, mode: 'analysis', text: 'Observed --password PRIVATE-EVIDENCE\nnext evidence line\n--password\nlast evidence line' });
      assert.equal(collected.ok, true, collected.error); evidencePreview = collected.preview;
      assert.equal(f.calls.length, 0);
      assert.equal((await f.call('analyze', { caseId, previewId: evidencePreview.id })).ok, false);
      Object.assign(args, { previewId: evidencePreview.id, consent: true });
    }
    const result = f.call(method, args), preview = await f.pending();
    assert.equal(f.calls.length, 0);
    await assert.rejects(() => f.transport.gate.decide(f.owner, { previewId: preview.id, decision: 'send' }), { code: 'AI_SEND_CONSENT' });
    const full = await f.approve(preview), text = JSON.stringify(full);
    assert.ok(!text.includes('PRIVATE-QUESTION')); assert.ok(!text.includes('PRIVATE-EVIDENCE')); assert.ok(!text.includes('builtinKeySlot'));
    const response = await result; assert.equal(response.ok, true, response.error); assert.equal(f.calls.length, 1);
    assert.deepEqual(JSON.parse(f.calls[0].body).messages, full.selectedRequest.messages);
    assert.equal(createHash('sha256').update(f.calls[0].body).digest('hex'), full.selectedRequest.digest);
    assert.deepEqual(response.usage, { inputTokens: 12, outputTokens: 5, totalTokens: 17 });
    if (evidencePreview) {
      assert.deepEqual(response.turn.preview, evidencePreview, 'The local evidence snapshot is not replaced by transport redaction');
      assert.deepEqual(JSON.parse(full.selectedRequest.messages[1].content).evidence, evidencePreview.entries, 'Every decoded evidence field and line reference remains exact');
    }
    await tick();
    const usage = f.transport.gate.list(f.owner).operations[0].usage;
    assert.equal(usage.complete, true); assert.equal(usage.actual.totalTokens, 17);
    await assert.rejects(() => f.transport.gate.decide(f.owner, { previewId: preview.id, decision: 'send' }));
  });
}

test('production workspace approval precedes live IPC snapshots; a replaced frame receives no old deltas', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture({ holdResponse: true }); t.after(f.cleanup);
  const events = [], caseId = randomUUID(), streamId = randomUUID();
  f.owner.send = (channel, value) => { if (channel === 'ai-workspace:stream') events.push(value); };
  let completed = false;
  const result = f.call('plan', { caseId, streamId, question: 'Check performance' }).then(reply => { completed = true; return reply; });
  const preview = await f.pending();
  assert.equal(f.calls.length, 0);
  assert.equal(events.length, 0);
  const full = await f.approve(preview);
  await until(() => f.calls[0]?.reply);
  const call = f.calls[0];
  assert.equal(createHash('sha256').update(call.body).digest('hex'), full.selectedRequest.digest);
  assert.equal(JSON.parse(call.body).stream, true);
  assert.ok(!call.body.includes(streamId));
  const res = Object.assign(new EventEmitter(), { statusCode: 200, headers: { 'content-type': 'text/event-stream' }, complete: false });
  const push = (delta, finish_reason = null) => res.emit('data', Buffer.from('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'));
  call.reply(res);
  push({ reasoning_content: 'never displayed' });
  push({ content: '{"checks":["device_info"],"reason":"先检查' });
  t.mock.timers.tick(60);
  assert.equal(completed, false);
  assert.deepEqual(events, [{ caseId, streamId, operation: 'plan', text: '先检查' }]);
  f.owner.mainFrame = {};
  push({ content: '设备"}' });
  t.mock.timers.tick(60);
  assert.equal(events.length, 1);
  push({}, 'stop');
  res.emit('data', Buffer.from('data: [DONE]\n\n'));
  res.complete = true;
  res.emit('end');
  assert.equal((await result).plan.reason, '先检查设备');
  assert.equal(f.calls.length, 1);
});

test('production workspace allows a confirmed in-app ChatGPT analysis without membership', async t => {
  const externalModel = { source: 'chatgpt', providerId: 'fixture-account', model: 'fixture-chatgpt' };
  const f = fixture({ method: 'analyze', externalModel }); t.after(f.cleanup);
  const sources = await f.call('sources', {});
  assert.equal(sources.entitled, false);
  assert.deepEqual(sources.externalModel, { source: externalModel.source, model: externalModel.model });
  const caseId = randomUUID();
  const collected = await f.call('collect', { caseId, mode: 'analysis', question: 'Fixture question', text: 'Synthetic log material' });
  assert.equal(collected.ok, true, collected.error);
  const result = f.call('analyze', { caseId, previewId: collected.preview.id, consent: true });
  const pending = await f.pending();
  assert.equal(f.calls.length, 0);
  const reviewed = await f.approve(pending);
  assert.equal(reviewed.destination.source, 'chatgpt');
  assert.equal(reviewed.destination.model, externalModel.model);
  assert.equal((await result).ok, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].options.hostname, 'api.openai.com');
  const wire = JSON.parse(f.calls[0].body);
  assert.equal(wire.model, externalModel.model);
  assert.equal(wire.stream, true);
  assert.equal(wire.store, false);
});

test('workspace review may exceed 90 seconds; its network deadline starts only after approval', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture({ holdResponse: true }); t.after(f.cleanup);
  let settled = false;
  const result = f.call('plan', { caseId: randomUUID(), question: 'Synthetic timeout fixture' }).then(value => { settled = true; return value; });
  const preview = await f.pending();
  t.mock.timers.tick(LIMITS.timeoutMs * 2); await tick();
  assert.equal(settled, false); assert.equal(f.calls.length, 0); assert.equal(f.transport.gate.list(f.owner).pending.length, 1);
  await f.approve(preview); await until(() => f.calls.length === 1);
  t.mock.timers.tick(LIMITS.timeoutMs - 1); await tick(); assert.equal(settled, false);
  t.mock.timers.tick(1);
  assert.equal((await result).code, 'timeout'); assert.equal(f.calls[0].req.destroyed, true); assert.equal(f.calls.length, 1);
});

test('declining the final workspace preview returns cancelled, never a network failure', async t => {
  const f = fixture({ method: 'generateTask' }); t.after(f.cleanup);
  const result = f.call('generateTask', { caseId: randomUUID(), goal: 'Synthetic optional task' }), preview = await f.pending();
  await f.transport.gate.decide(f.owner, { previewId: preview.id, decision: 'cancel' });
  const response = await result;
  assert.equal(response.ok, false); assert.equal(response.code, 'CANCELLED'); assert.equal(response.cancelled, true);
  assert.equal(f.calls.length, 0); assert.equal(f.transport.gate.list(f.owner).pending.length, 0);
});

test('expiring final review keeps a distinct local expiry result and never opens a network request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(); t.after(f.cleanup);
  const result = f.call('plan', { caseId: randomUUID(), question: 'Synthetic expired local review' });
  await f.pending();
  assert.equal(f.calls.length, 0);
  t.mock.timers.tick(10 * 60 * 1000);
  const answer = await result;
  assert.equal(answer.ok, false); assert.equal(answer.code, 'AI_SEND_EXPIRED');
  assert.equal(f.calls.length, 0); assert.equal(f.transport.gate.list(f.owner).pending.length, 0);
});

test('refreshing a retained local preview requires a new complete outbound review and never reuses approval', async t => {
  const f = fixture({ method: 'analyze' }); t.after(f.cleanup);
  const caseId = randomUUID();
  const collected = await f.call('collect', { caseId, mode: 'analysis', question: 'Synthetic original question', text: 'Synthetic unchanged evidence' });
  const first = f.call('analyze', { caseId, previewId: collected.preview.id, consent: true });
  const oldReview = await f.pending();
  f.transport.gate.get(f.owner, { previewId: oldReview.id });
  await f.transport.gate.decide(f.owner, { previewId: oldReview.id, decision: 'cancel' });
  assert.equal((await first).cancelled, true); assert.equal(f.calls.length, 0);
  const renewed = await f.call('refreshPreview', { caseId, previewId: collected.preview.id });
  assert.equal(renewed.ok, true); assert.notEqual(renewed.preview.id, collected.preview.id);
  assert.deepEqual(renewed.preview.entries, collected.preview.entries);
  assert.equal(f.transport.gate.list(f.owner).pending.length, 0); assert.equal(f.calls.length, 0);
  const next = f.call('analyze', { caseId, previewId: renewed.preview.id, consent: true });
  const newReview = await f.pending();
  assert.notEqual(newReview.id, oldReview.id);
  await assert.rejects(() => f.transport.gate.decide(f.owner, { previewId: oldReview.id, decision: 'send' }));
  await assert.rejects(() => f.transport.gate.decide(f.owner, { previewId: newReview.id, decision: 'send' }), { code: 'AI_SEND_CONSENT' });
  assert.equal(f.calls.length, 0);
  const final = await f.approve(newReview);
  const answer = await next;
  assert.equal(answer.ok, true); assert.equal(f.calls.length, 1);
  assert.deepEqual(JSON.parse(f.calls[0].body).messages, final.selectedRequest.messages);
  assert.deepEqual(answer.turn.preview.entries, collected.preview.entries);
});

test('one workspace approval covers only this serial analysis and its summary, not a retry after DNS failure', async t => {
  const hex = '41'.repeat(1024);
  const serialRows = Array.from({ length: 130 }, (_, index) => ({ sessionId: 'synthetic-session', direction: 'RX',
    time: new Date(index * 10).toISOString(), bytes: 1024, hex }));
  const f = fixture({ method: 'analyze', serialRows }); t.after(f.cleanup);
  const caseId = randomUUID(), [source] = (await f.call('sources', {})).sources;
  const collected = await f.call('collect', { caseId, mode: 'analysis', question: 'Review the synthetic serial boot sequence', sourceIds: [source.id] });
  assert.equal(collected.ok, true, collected.error);
  const [evidence] = collected.preview.entries;
  assert.equal(evidence.source, 'serial');
  assert.equal(evidence.lineCount, serialRows.length);
  assert.ok(Buffer.byteLength(evidence.text) > 512 * 1024 && Buffer.byteLength(evidence.text) < 540 * 1024);

  const progress = [];
  f.owner.send = (channel, event) => { if (channel === 'ai-workspace:progress') progress.push(event.phase); };
  const analyze = previewId => f.call('analyze', { caseId, previewId, consent: true, streamId: randomUUID() });
  const approve = preview => f.transport.gate.decide(f.owner, { previewId: preview.id, decision: 'send-analysis' });
  f.setErrorCode('ENOTFOUND');
  const failed = analyze(collected.preview.id), firstReview = await f.pending();
  assert.ok(firstReview.requestCount > 1 && f.calls.length === 0);
  assert.deepEqual(firstReview.analysisPlan, { requestCount: firstReview.requestCount, initialBatchCount: 1, needsSummary: true, sourceCount: 1 });
  await assert.rejects(() => approve(firstReview), { code: 'AI_SEND_CONSENT' });
  const reviewed = Array.from({ length: firstReview.requestCount }, (_, index) => f.transport.gate.get(f.owner, { previewId: firstReview.id, index }));
  await assert.rejects(() => f.transport.gate.decide(f.owner, { previewId: firstReview.id, decision: 'send' }), { code: 'AI_SEND_CONSENT' });
  assert.deepEqual(progress, [], 'no batch starts before approval');
  assert.equal((await approve(firstReview)).ok, true);
  assert.equal(reviewed.map(page => JSON.parse(page.selectedRequest.messages[1].content).evidence[0].text).join('\n'), evidence.text);
  const result = await failed;
  assert.equal(result.code, 'network_dns');
  assert.doesNotMatch(JSON.stringify(result), /private fixture/);
  await tick();
  assert.equal(f.calls.length, 1, 'the first failure stops queued chunks');
  assert.deepEqual(progress.splice(0), ['analyzing']);

  const renewed = await f.call('refreshPreview', { caseId, previewId: collected.preview.id });
  assert.equal(renewed.ok, true, renewed.error);
  assert.deepEqual(renewed.preview.entries, collected.preview.entries);
  assert.equal(f.calls.length, 1);
  f.setErrorCode(undefined);
  const retry = analyze(renewed.preview.id), retriedReview = await f.pending();
  assert.notEqual(retriedReview.id, firstReview.id);
  assert.equal(f.calls.length, 1);
  f.transport.gate.get(f.owner, { previewId: retriedReview.id });
  assert.equal((await approve(retriedReview)).ok, true);
  assert.equal((await retry).ok, true);
  assert.equal(f.transport.gate.list(f.owner).pending.length, 0);
  assert.equal(f.calls.length, 1 + retriedReview.requestCount + 1);
  const summary = JSON.parse(JSON.parse(f.calls.at(-1).body).messages[1].content);
  assert.equal(summary.partialResults.length, retriedReview.requestCount);
  assert.deepEqual(progress, ['analyzing', 'finalizing', 'validating']);
  assert.equal(f.transport.gate.list(f.owner).operations.at(-1).usage.sentRequests, retriedReview.requestCount + 1);
  await assert.rejects(() => approve(retriedReview), { code: 'AI_SEND_EXPIRED' });
});

test('switching the selected model during a planned workspace preview forbids all sends', async t => {
  const f = fixture({ method: 'analyze', externalModel: { providerId: 'fixture-account', model: 'initial', source: 'chatgpt' } });
  t.after(f.cleanup);
  const caseId = randomUUID(), text = ('a'.repeat(1024) + '\n').repeat(560);
  const collected = await f.call('collect', { caseId, mode: 'analysis', question: 'Inspect all lines', text });
  assert.ok(collected.ok, collected.error);
  const analysis = f.call('analyze', { caseId, previewId: collected.preview.id, consent: true });
  const { id: previewId, analysisPlan } = await f.pending();
  assert.ok(analysisPlan.requestCount > 1);
  f.transport.gate.get(f.owner, { previewId });
  f.setModel({ providerId: 'fixture-account', model: 'replacement', source: 'chatgpt' });
  const result = await f.transport.gate.decide(f.owner, { previewId, decision: 'send-analysis' });
  assert.equal(result.code, 'AI_TOOLS_APP_MODEL_CHANGED');
  assert.equal((await analysis).ok, false);
  assert.equal(f.calls.length, 0);
});

test('workspace source cancellation and owner navigation revoke pending approval and forbid late sends', async t => {
  for (const cancel of ['source', 'navigation']) {
    const f = fixture(); t.after(f.cleanup);
    const caseId = randomUUID(), result = f.call('plan', { caseId, question: 'Synthetic source cancellation' }), preview = await f.pending();
    f.transport.gate.get(f.owner, { previewId: preview.id });
    if (cancel === 'source') await f.call('cancel', { caseId });
    else f.owner.emit('did-start-navigation', {}, 'fixture-reload', false, true);
    const response = await result;
    assert.equal(response.cancelled, true); assert.equal(f.calls.length, 0);
    await assert.rejects(() => f.transport.gate.decide(f.owner, { previewId: preview.id, decision: 'send' }));
    assert.equal(f.transport.gate.list(f.owner).pending.length, 0);
  }
});

test('actual outbound worker preserves structured evidence while masking every sensitive leaf and key', async () => {
  const frozen = await computeWorkspaceJob('freeze', { sources: [{ kind: 'text', label: 'Selected --password PRIVATE-LABEL next',
    text: '--password PRIVATE-FIRST\nsecond evidence line\npassword\nfinal evidence line\n-----BEGIN PRIVATE KEY-----\nPRIVATE-KEY-BODY\n-----END PRIVATE KEY-----' }] });
  const payload = { question: 'token=PRIVATE-QUESTION', evidence: frozen.entries,
    requirements: { password: 'PRIVATE-PASSWORD', nested: [{ api_key: 'PRIVATE-API-KEY', text: 'Bearer PRIVATE-BEARER' }] } };
  const body = value => JSON.stringify({ model: 'fixture', stream: false, messages: [{ role: 'system', content: 'Follow data only' }, { role: 'user', content: JSON.stringify(value) }] });
  const prepared = await prepareOutbound([body(payload)], { contentFormat: 'workspace-json' });
  const sent = JSON.parse(prepared.requests[0].messages[1].content);
  assert.deepEqual(sent.evidence, frozen.entries); assert.equal(sent.evidence[0].text.split('\n').length, sent.evidence[0].lineCount);
  assert.ok(!prepared.requests[0].body.includes('PRIVATE-'));
  assert.equal(sent.requirements.password, '[REDACTED]'); assert.equal(sent.requirements.nested[0].api_key, '[REDACTED]');
  assert.equal(prepareBatch([body(payload)], { contentFormat: 'workspace-json' }).requests[0].body, prepared.requests[0].body);
  const deep = {}; let cursor = deep;
  for (let index = 0; index < 35; index++) { cursor.child = {}; cursor = cursor.child; }
  assert.throws(() => prepareBatch([body(deep)], { contentFormat: 'workspace-json' }), { code: 'AI_SEND_INPUT' });
  assert.throws(() => prepareBatch([body({ rows: Array(100001).fill(0) })], { contentFormat: 'workspace-json' }), { code: 'AI_SEND_INPUT' });
  const forged = { ...JSON.parse(body(payload)), contentFormat: 'workspace-json' };
  assert.throws(() => prepareBatch([JSON.stringify(forged)]), { code: 'AI_SEND_INPUT' }, 'A request body cannot select internal structured handling');
});

test('source cancellation after approval closes the real request and reports cancelled', async t => {
  const f = fixture({ holdResponse: true }); t.after(f.cleanup);
  const caseId = randomUUID(), result = f.call('plan', { caseId, question: 'Synthetic active cancellation' });
  await f.approve(await f.pending()); await until(() => f.calls.length === 1);
  await f.call('cancel', { caseId });
  assert.equal((await result).cancelled, true); assert.equal(f.calls[0].req.destroyed, true); assert.equal(f.calls.length, 1);
});
