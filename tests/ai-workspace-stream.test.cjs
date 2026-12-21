const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createWorkspaceStream, previewText } = require('../electron/lib/ai-workspace-stream.cjs');
const { createAiWorkspaceService } = require('../electron/lib/ai-workspace-service.cjs');
const { computeWorkspaceJob } = require('../electron/lib/ai-workspace-compute.cjs');

test('partial snapshots decode escaped strings but expose only the operation-specific fields', () => {
  const prefix = '<think>{"summary":"secret"}</think>\n```json\n{"summary":"卡顿\\n\\\"主线程\\\"';
  for (const suffix of ['\\', '\\u', '\\uD83', '\\uD83D', '\\uD83D\\uDC']) {
    assert.equal(previewText(prefix + suffix, 'analyze'), '卡顿\n"主线程"');
  }
  assert.equal(previewText(prefix + '\\uD83D\\uDCA1", "nextSteps":["private"]}\n```', 'analyze'), '卡顿\n"主线程"💡');
  for (const text of [
    '<think>{"summary":"hidden"}', 'prose {"summary":"hidden"}', '{"summary":"<think>hidden',
    '{"summary":"{\\"secret\\":1}', '{"summary":{"summary":"hidden"}}', '{"reason":"hidden"}',
    '{"untrusted":[{"summary":"hidden"}],"text":"\\"summary\\":\\"hidden\\""}', '{"summary":"bad\\q',
    '{"untrusted":' + '['.repeat(20) + '"hidden"',
  ]) assert.equal(previewText(text, 'analyze'), '');
  const task = '{"name":"检查","description":"观察","steps":[{"type":"input","text":"do not show","label":"填写"},'
    + '{"type":"tap","x":10,"command":"hidden","other":{"label":"hidden"},"label":"确认';
  assert.equal(previewText(task, 'generate'), '检查\n观察\n1. 填写\n2. 确认');
  assert.equal(previewText('{"checks":["device_info"],"reason":"先检查 --password abc', 'plan'), '先检查 --password [REDACTED]');
  assert.equal(previewText('{"summary":"' + '界'.repeat(4001), 'analyze'), '');
});

test('a burst produces bounded cumulative snapshots; abort, renderer failure and oversized streams stop updates', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController(), received = [];
  const stream = createWorkspaceStream('analyze', controller.signal, text => received.push(text));
  for (const char of '{"summary":"慢') stream.onDelta(char);
  t.mock.timers.tick(59);
  assert.deepEqual(received, []);
  t.mock.timers.tick(1);
  stream.onDelta('\\u54');
  t.mock.timers.tick(60);
  stream.onDelta('2F动');
  t.mock.timers.tick(60);
  stream.onDelta('迟到');
  controller.abort();
  stream.onDelta('再次迟到');
  t.mock.timers.tick(1000);
  assert.deepEqual(received, ['慢', '慢启动']);

  const oversized = createWorkspaceStream('generate', new AbortController().signal, text => received.push(text));
  oversized.onDelta('{"name":"private","unknown":"' + '界'.repeat(22000) + '"}');
  oversized.onDelta('{"name":"later"}');
  t.mock.timers.tick(60);
  assert.equal(received.length, 2);
  const broken = createWorkspaceStream('plan', new AbortController().signal, () => { throw new Error('closed'); });
  broken.onDelta('{"reason":"ok');
  assert.doesNotThrow(() => t.mock.timers.tick(60));
});

const answer = { summary: '结论', findings: [], hypotheses: [], nextSteps: [], limitations: [] };

test('analysis continues past the summary with only completed counts and two redacted suggestions', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const received = [];
  const stream = createWorkspaceStream('analyze', new AbortController().signal, (...packet) => received.push(packet));
  const feed = delta => { stream.onDelta(delta); t.mock.timers.tick(60); return received.at(-1)[1]; };
  feed('<think>PRIVATE REASONING</think>\n{"summary":"简要结论"');
  assert.deepEqual(received, [['简要结论']]);
  const partial = feed(',"findings":[{"title":"PRIVATE FINDING","citations":[{"evidenceId":"E99"}]');
  assert.equal(partial.section, 'findings');
  assert.equal(partial.counts.findings, 0);
  assert.equal(feed('}],"hypotheses":["PRIVATE HYPOTHESIS"]').counts.findings, 1);
  const unfinished = feed(',"nextSteps":["先检查 --password PRIVATE');
  assert.equal(unfinished.section, 'nextSteps');
  assert.deepEqual(unfinished.nextSteps, []);
  assert.equal(unfinished.counts.nextSteps, 0);
  const first = feed('-PASS 的设置","检查');
  assert.deepEqual(first.nextSteps, ['先检查 --password [REDACTED] 的设置']);
  assert.equal(first.counts.nextSteps, 1);
  const limit = feed('第二项","PRIVATE THIRD"],"limitations":["PRIVATE LIMIT"]');
  assert.equal(limit.section, 'limitations');
  assert.deepEqual(limit.nextSteps, [...first.nextSteps, '检查第二项']);
  assert.equal(feed(',"verificationChecks":[{"title":"PRIVATE CHECK"}]').section, 'verificationChecks');
  const final = feed('}');
  assert.equal(final.section, 'validating');
  assert.deepEqual(final.counts, { findings: 1, hypotheses: 1, nextSteps: 3, limitations: 1, verificationChecks: 1 });
  assert.ok(final.receivedChars > first.receivedChars);
  assert.ok(received.every(([text]) => text === '简要结论'));
  assert.doesNotMatch(JSON.stringify(received), /PRIVATE|E99|citations|evidenceId/);
});

test('stream details are throttled while a long item arrives, and never expose unverified fields or references', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const controller = new AbortController(), packets = [];
  const stream = createWorkspaceStream('analyze', controller.signal, (...values) => packets.push(values));
  stream.onDelta('{"summary":"OK","findings":[{"detail":"');
  t.mock.timers.tick(60);
  for (let i = 0; i < 5; i++) {
    for (let n = 0; n < 250; n++) stream.onDelta('X');
    t.mock.timers.tick(60);
  }
  assert.equal(packets.length, 2);
  assert.equal(packets[1][1].receivedChars - packets[0][1].receivedChars, 1250);
  stream.onDelta('"}],"nextSteps":["查看 E12 第 88 行","<think>PRIVATE</think>"]');
  t.mock.timers.tick(60);
  assert.deepEqual(packets.at(-1)[1].nextSteps, []);
  stream.onDelta(',"limitations":[{"nextSteps":["PRIVATE"]}],"other":"PRIVATE"}');
  t.mock.timers.tick(60);
  assert.doesNotMatch(JSON.stringify(packets), /E12|PRIVATE|X{3}/);
  controller.abort();
  const count = packets.length;
  stream.onDelta('more');
  t.mock.timers.tick(1000);
  assert.equal(packets.length, count);
});
function harness(t, overrides = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [], caseId = randomUUID(), streamId = randomUUID();
  const service = createAiWorkspaceService({
    evidence: { collect: async () => ({ entries: [{ id: 'E1', text: 'fixture' }], bytes: 7, truncated: false }) },
    membership: async () => ({ activated: true, scope: 'vip' }),
    onStream: event => events.push(event), ...overrides,
  });
  t.after(() => service.dispose());
  const call = (method, args = {}) => service.call(method, { caseId, streamId, ...args });
  const collect = async () => (await call('collect', { mode: 'analysis', question: '问题', text: 'fixture' })).preview.id;
  return { service, caseId, streamId, call, collect, events };
}

test('analysis preview requires consent, is scoped to the case and never becomes a saved or cached turn', async t => {
  let late, calls = 0;
  const { events, caseId, streamId, call, collect } = harness(t, {
    client: async ({ onDelta, userContent }) => {
      calls++;
      assert.ok(!userContent.includes(streamId));
      late = onDelta;
      onDelta('{"summary":"结');
      t.mock.timers.tick(60);
      onDelta('论","findings":[');
      return { ok: true, text: JSON.stringify(answer) };
    },
  });
  const previewId = await collect();
  assert.equal((await call('analyze', { previewId })).ok, false);
  assert.equal(calls, 0);
  const args = { consent: true, previewId };
  const result = await call('analyze', args);
  assert.equal(result.ok, true);
  assert.equal(result.turn.result.summary, '结论');
  assert.ok(!JSON.stringify(result).includes(streamId));
  late('{"title":"late"}]}');
  t.mock.timers.tick(120);
  assert.equal((await call('analyze', { ...args, streamId: randomUUID() })).cached, true);
  assert.equal(calls, 1);
  assert.deepEqual(events, [{ caseId, streamId, operation: 'analyze', text: '结' }]);
});

test('the eventual response must still have valid citations, checks and draft fields', async t => {
  const replies = [
    { ...answer, findings: [{ title: 'title', detail: 'invalid', evidenceIds: ['E999'] }] },
    { reason: '原因', checks: ['invented'] },
    { name: '测试', description: '', steps: [{ type: 'screenshot', label: '截图', command: 'hidden' }] },
  ];
  const { events, call, collect } = harness(t, {
    client: async ({ onDelta }) => {
      const text = JSON.stringify(replies.shift());
      onDelta(text);
      t.mock.timers.tick(60);
      return { ok: true, text };
    },
  });
  for (const [method, args] of [
    ['analyze', { consent: true, previewId: await collect() }],
    ['plan', { question: '问题' }],
    ['generateTask', { goal: '截屏' }],
  ]) {
    const result = await call(method, args);
    assert.equal(result.ok, false);
    assert.equal(result.turn || result.plan || result.draft, undefined);
  }
  assert.deepEqual(events.map(({ operation, text }) => [operation, text]),
    [['analyze', '结论'], ['plan', '原因'], ['generate', '测试\n1. 截图']]);
});

test('a final one-item map batch is hidden; only the final reduction receives a stream callback', async t => {
  const calls = [], progress = [];
  const { events, call, collect, caseId, streamId } = harness(t, {
    onProgress: packet => progress.push(packet),
    processor: async (command, args, options) => {
      if (command !== 'request-plan') return computeWorkspaceJob(command, args, options);
      const reduce = args.phase === 'reduce';
      const requests = Array.from({ length: reduce ? 1 : 17 }, () => ({ mapping: [], bytes: 10 }));
      return { kind: reduce ? 'single' : 'map', requests, key: 'test', sourceBytes: 1000 };
    },
    batchClient: async (requests, { onDelta }) => {
      calls.push([requests.length, Boolean(onDelta)]);
      onDelta?.('{"summary":"汇总');
      t.mock.timers.tick(60);
      return requests.map(() => ({ ok: true, text: JSON.stringify(answer) }));
    },
  });
  const result = await call('analyze', { previewId: await collect(), consent: true });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [[16, false], [1, false], [1, true]]);
  assert.deepEqual(events.map(event => event.text), ['汇总']);
  assert.deepEqual(progress, [
    ['analyzing', 1, 0], ['analyzing', 2, 1], ['finalizing', 2, 2], ['validating', 2, 2],
  ].map(([phase, currentBatch, completedBatches]) => ({
    caseId, streamId, operation: 'analyze', phase, currentBatch, totalBatches: 2, completedBatches,
  })));
});

test('extra requests within a source part cannot turn batch one of one into batch two', async () => {
  const { inferBatches } = require('../electron/lib/ai-perfetto-batches.cjs');
  const calls = [], progress = [];
  const map = { mapping: [] };
  const groups = [...Array.from({ length: 7 }, () => [map]), [map, map]];
  await inferBatches({
    payload: { question: 'mixed sources' }, check() {},
    plan: async () => ({ requests: [{ mapping: [] }] }),
    progress: (...event) => progress.push(event),
    send: async (requests, final) => {
      calls.push([requests.length, final]);
      return requests.map(() => ({ mapping: [], result: answer }));
    },
  }, groups);
  assert.deepEqual(calls, [[8, false], [1, false], [1, true]]);
  assert.deepEqual(progress, [['analyzing', 1, 0], ['analyzing', 1, 0], ['finalizing', 1, 1]]);
});

test('non-stream requests remain compatible; cancellation and disposal discard queued and late deltas', async t => {
  const pending = [];
  const { events, call, service } = harness(t, {
    client: ({ onDelta }) => {
      if (!onDelta) return { ok: true, text: '{"reason":"legacy","checks":["device_info"]}' };
      onDelta('{"reason":"partial');
      return new Promise(resolve => pending.push({ onDelta, resolve }));
    },
  });
  for (const streamId of [undefined, 'not a UUID', {}]) {
    assert.equal((await call('plan', { question: '问题', streamId })).plan.reason, 'legacy');
  }
  for (const dispose of [false, true]) {
    const answer = call('plan', { question: '问题' });
    await new Promise(resolve => setImmediate(resolve));
    if (dispose) service.dispose();
    else await call('cancel');
    const { resolve, onDelta } = pending.shift();
    onDelta('late"}');
    t.mock.timers.tick(120);
    resolve({ ok: true, text: '{"reason":"late","checks":["device_info"]}' });
    assert.equal((await answer).ok, false);
  }
  assert.deepEqual(events, []);
});

test('typed preload forwards only the snapshot and allows unsubscribing', () => {
  const ipcRenderer = new EventEmitter(), received = [];
  let api;
  const contextBridge = { exposeInMainWorld: (name, value) => { if (name === 'electronAPI') api = value; } };
  vm.runInNewContext(readFileSync(path.join(__dirname, '../electron/preload.cjs'), 'utf8'), {
    process: { argv: [] }, require: () => ({ contextBridge, ipcRenderer }), window: { addEventListener() {} },
  });
  const off = api.onAiWorkspaceStream((...args) => received.push(args));
  const value = { caseId: randomUUID(), streamId: randomUUID(), operation: 'plan', text: '分析' };
  ipcRenderer.emit('ai-workspace:stream', { frameId: 1 }, value);
  off();
  ipcRenderer.emit('ai-workspace:stream', { frameId: 1 }, value);
  assert.deepEqual(received, [[value]]);
  const stop = api.onAiWorkspaceProgress((...args) => received.push(args));
  const progress = { ...value, operation: 'analyze', phase: 'analyzing', currentBatch: 1, totalBatches: 3, completedBatches: 0 };
  ipcRenderer.emit('ai-workspace:progress', { frameId: 1 }, progress);
  stop();
  ipcRenderer.emit('ai-workspace:progress', { frameId: 1 }, progress);
  assert.deepEqual(received, [[value], [progress]]);
});
