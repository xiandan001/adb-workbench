const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createOutboundTransport } = require('../electron/lib/ai-outbound-transport.cjs');
const { prepareBatch } = require('../electron/lib/ai-outbound-policy.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate) {
  // The report picker reads a real temporary file. A fixed number of event-loop turns can end before the read.
  const deadline = performance.now() + 3000;
  while (!predicate()) {
    if (performance.now() >= deadline) assert.fail('Legacy fixture did not settle');
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}
function fixture({ map = false, status = 200, report, replies = [] } = {}) {
  const events = [], calls = [], slots = [], handlers = new Map();
  const owner = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false, send: (channel, payload) => events.push({ channel, payload }) });
  const entries = Array.from({ length: 1203 }, (_, index) => ({ id: `row-${index}`, raw: `log ${index} password=raw-private`, message: `log ${index} password=raw-private`, ts: 1, level: 'E', tag: 'Fixture' }));
  const transport = createOutboundTransport({ getOwner: () => owner,
    trustedOwner: event => event.sender === owner && event.senderFrame === owner.mainFrame ? owner : null,
    getEndpoint: () => 'https://builtin.fixture/v1/chat', membership: async () => ({ activated: true, scope: 'vip' }), prepare: async bodies => prepareBatch(bodies),
    request: (options, callback) => {
      assert.ok(Number.isInteger(options.builtinKeySlot));
      assert.ok(Object.keys(options.headers).every(key => key.toLowerCase() !== 'authorization'));
      slots.push(options.builtinKeySlot);
      const req = new EventEmitter(); req.setTimeout = () => req;
      req.destroy = error => { if (error) queueMicrotask(() => req.emit('error', error)); };
      req.end = body => {
        const payload = JSON.parse(body), reply = replies[calls.length]; calls.push(payload);
        setImmediate(() => {
          if (reply?.transportError) { req.emit('error', reply.transportError); return; }
          const response = new EventEmitter(); response.statusCode = reply?.status ?? status; response.headers = {}; response.destroy = () => {}; response.resume = () => {};
          callback(response);
          if (reply?.body) {
            response.emit('data', Buffer.from(reply.body)); response.emit('end'); return;
          }
          if (reply?.responseError) {
            response.emit('error', reply.responseError); response.emit('end'); return;
          }
          const usage = { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 };
          if (payload.stream) {
            response.emit('data', Buffer.from('data: ' + JSON.stringify({ choices: [{ delta: { content: 'fixture streamed answer' } }] }) + '\n\n'));
            response.emit('data', Buffer.from('data: ' + JSON.stringify({ usage }) + '\n\ndata: [DONE]\n\n'));
          } else {
            const content = JSON.stringify({ keywords: ['log'], matchedLines: [0], explanation: 'fixture match', summary: 'password=derived-private' });
            response.emit('data', Buffer.from(JSON.stringify({ choices: [{ message: { content } }], usage })));
          }
          response.emit('end');
        });
      };
      return req;
    } });
  const keys = { AGNES_API_URL: 'https://builtin.fixture/v1/chat', keyCount: 2, AGNES_MODEL: 'fixture-model',
    AI_MAX_LOG_LINES: 100000, AI_MAX_CONTEXT_MESSAGES: 10, AI_MAX_CONTEXT_BYTES: 2 * 1024 * 1024, AI_BYTES_PER_TOKEN: 3,
    AI_CHUNK_LINES: 2, AI_MAPREDUCE_THRESHOLD_BYTES: map ? 1 : 1024 * 1024, AI_MAPREDUCE_MAX_CHUNKS: 4,
    AI_CONTEXT_COMPRESS_THRESHOLD: 2 * 1024 * 1024, AI_COMPRESSED_MSG_MAX_BYTES: 8192, AI_MODEL_MAX_CONTEXT_TOKENS: 524288,
    getCurrentKeySlot: () => 1, getInitialKeySlot: () => 0,
    getNextKeySlot: () => assert.fail('Automatic retry must not run') };
  const modules = new Map();
  function load(name, expose = '') {
    if (modules.has(name)) return modules.get(name);
    const module = { exports: {} }; modules.set(name, module.exports);
    const file = path.join(__dirname, '../electron/lib', name);
    vm.runInNewContext(fs.readFileSync(file, 'utf8') + expose, { module, Buffer, AbortController, URL, setTimeout, clearTimeout, setInterval, clearInterval,
      console: { log() {}, warn() {}, error() {} }, require: request => {
        if (request === './ai-outbound-transport.cjs') return transport;
        if (request === './ai-keys.cjs') return keys;
        if (request === './ai-workspace-client.cjs') return require('../electron/lib/ai-workspace-client.cjs');
        if (request === './ai-analyze.cjs') return load('ai-analyze.cjs');
        if (request === './localization.cjs') return require('../electron/lib/localization.cjs');
        if (request === './analysis-language.cjs') return require('../electron/lib/analysis-language.cjs');
        if (request === './ai-legacy-request-plan.cjs') return require('../electron/lib/ai-legacy-request-plan.cjs');
        if (request === './ai-workspace-processor.cjs') return { runWorkspaceJob: async (_command, args) => require('../electron/lib/ai-workspace-request-plan.cjs').buildMarkdownPlan(args) };
        if (request.includes('/shared/filter')) return { filterEntries: rows => rows };
        if (request === './log-filter-client.cjs') return { queryLogEntries: async (rows, filter, { offset = 0, limit = 1000, tail = false } = {}) => {
          const { filterEntries, countByLevel } = require('../electron/lib/log-filter-policy.cjs');
          const matched = filterEntries(rows, filter);
          return { total: matched.length, levels: countByLevel(matched), entries: tail ? matched.slice(-limit) : matched.slice(offset, offset + limit), offset, limit };
        } };
        if (request === './log-analyzer.cjs') return { getLogStore: () => ({ realtime: entries }), getCurrentLogSource: () => 'realtime', getLogcatProc: () => null };
        if (request === './version.cjs') return { getAppVersion: () => 'fixture' };
        if (request === './vip.cjs') return { getStatusAsync: async () => ({ activated: true, scope: 'vip' }) };
        if (request === './app-context.cjs') return report ? { getMainWindow: () => ({ isDestroyed: () => false, webContents: owner }) } : {};
        if (request === 'electron') return report
          ? { app: { getPath: () => report.root }, dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [report.filename] }) } }
          : { app: { getPath: () => assert.fail('No real profile access') }, dialog: {} };
        if (report && request === './adb-runtime.cjs') return { runAdb: () => assert.fail('Legacy AI report must not collect from ADB') };
        if (report && ['./membership-entitlements.cjs', './troubleshooting-summary.cjs', './ai-workspace-redaction.cjs'].includes(request)) {
          return require('../electron/lib/' + request.slice(2));
        }
        if (request.startsWith('.')) return {};
        return require(request);
      } }, { filename: file });
    modules.set(name, module.exports); return module.exports;
  }
  const api = load('ai-analyze.cjs'); api.register({ handle: (name, fn) => handlers.set(name, fn) });
  const event = { sender: owner, senderFrame: owner.mainFrame };
  async function pending() { await until(() => transport.gate.list(owner).pending.length > 0); return transport.gate.list(owner).pending[0]; }
  async function decide(value, decision = 'send') {
    if (decision === 'send') for (let index = 0; index < value.requestCount; index++) transport.gate.get(owner, { previewId: value.id, index });
    return transport.gate.decide(owner, { previewId: value.id, decision });
  }
  return { api, load, entries, transport, owner, calls, slots, handlers, event, events, pending, decide };
}

test('actual legacy streamed analysis cannot send before consent and emits request-bound events', async t => {
  const f = fixture(); t.after(() => f.transport.cleanup());
  assert.equal((await f.handlers.get('ai:analyzeLog')({ sender: f.owner, senderFrame: {} }, { lines: ['forged'] })).ok, false);
  const result = await f.handlers.get('ai:analyzeLog')(f.event, { lines: ['password=raw-private'], customPrompt: 'token=question-private' });
  assert.equal(result.ok, true); const preview = await f.pending(); assert.equal(f.calls.length, 0);
  await f.decide(preview); await until(() => f.events.some(event => event.channel === 'ai:streamEnd'));
  assert.equal(f.calls.length, 1); assert.ok(!JSON.stringify(f.calls).includes('raw-private'));
  assert.deepEqual(f.slots, [1]);
  assert.ok(!JSON.stringify(f.calls).includes('question-private'));
  assert.ok(f.events.find(event => event.channel === 'ai:streamChunk').payload.requestId);
});

test('legacy 265 KiB snapshot reports sanitized native timeout and only sends again after fresh review', async t => {
  const transportError = Object.assign(new Error('Built-in AI transport failed. token=private-transport-data'),
    { code: 'ETIMEDOUT' });
  const f = fixture({ replies: [{ transportError }] }); t.after(() => f.transport.cleanup());
  const args = { lines: Array.from({ length: 2000 }, (_, index) => ('E UART synthesized row ' + index).padEnd(135, 'x')) };
  assert.ok(Buffer.byteLength(args.lines.join('\n')) > 256 * 1024);
  const analyze = f.handlers.get('ai:analyzeLog');
  assert.equal((await analyze(f.event, args)).ok, true);
  const first = await f.pending();
  assert.equal(first.requestCount, 1);
  assert.equal(f.calls.length, 0);
  await f.decide(first);
  await until(() => f.events.some(event => event.channel === 'ai:streamError'));
  const failures = f.events.filter(event => event.channel === 'ai:streamError');
  assert.equal(failures.length, 1);
  assert.equal(failures[0].payload.requestId, first.operationId);
  assert.equal(failures[0].payload.code, 'timeout');
  assert.match(failures[0].payload.error, /超时.*未自动重试/);
  assert.doesNotMatch(JSON.stringify(f.events), /private-transport-data|Built-in AI transport failed/);
  assert.equal(f.calls.length, 1);
  assert.equal(f.api.getAiLastResult(), '');

  assert.equal((await analyze(f.event, args)).ok, true);
  const second = await f.pending();
  assert.notEqual(second.id, first.id);
  assert.equal(f.calls.length, 1);
  await f.decide(second);
  await until(() => f.events.some(event => event.channel === 'ai:streamEnd' && event.payload.requestId === second.operationId));
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[0].messages, f.calls[1].messages);
});

test('legacy response termination keeps one failure even after end, and HTTP bodies stay private', async t => {
  const responseError = Object.assign(new Error('private-socket-data'), { code: 'ECONNRESET' });
  const f = fixture({ replies: [{ responseError }, { status: 503, body: 'private-provider-body' }] });
  t.after(() => f.transport.cleanup());
  const analyze = f.handlers.get('ai:analyzeLog');
  const errors = () => f.events.filter(event => event.channel === 'ai:streamError');
  for (const [index, code] of ['network_interrupted', 'unavailable'].entries()) {
    assert.equal((await analyze(f.event, { lines: ['UART synthetic data'] })).ok, true);
    await f.decide(await f.pending());
    await until(() => errors().length === index + 1);
    assert.equal(errors().at(-1).payload.code, code);
  }
  assert.equal(f.events.some(event => event.channel === 'ai:streamEnd'), false);
  assert.doesNotMatch(JSON.stringify(f.events), /private-socket-data|private-provider-body/);
  assert.equal(f.calls.length, 2);
});

test('actual legacy Map-Reduce keeps chunks but derived summary waits for its own complete preview', async t => {
  const f = fixture({ map: true }); t.after(() => f.transport.cleanup());
  const started = f.handlers.get('ai:analyzeLog')(f.event, { lines: ['one password=raw-private', 'two', 'three', 'four', 'five'] });
  const maps = await f.pending(); assert.equal(maps.requestCount, 3); assert.equal(f.calls.length, 0);
  await f.decide(maps);
  await until(() => f.transport.gate.list(f.owner).pending.some(item => item.id !== maps.id));
  const reduce = f.transport.gate.list(f.owner).pending[0];
  assert.equal(f.calls.length, 3);
  assert.ok(!JSON.stringify(f.transport.gate.get(f.owner, { previewId: reduce.id })).includes('derived-private'));
  await f.decide(reduce); await started;
  await until(() => f.events.some(event => event.channel === 'ai:streamEnd'));
  assert.equal(f.calls.length, 4);
  assert.deepEqual(f.slots, [1, 1, 1, 1]);
});

test('actual smart search separately previews keywords, then a fixed bounded concurrent chunk batch', async t => {
  const f = fixture(); t.after(() => f.transport.cleanup());
  f.load('smart-search.cjs').register({ handle: (name, fn) => f.handlers.set(name, fn) });
  const result = f.handlers.get('smart-search:search')(f.event, { query: 'log token=query-private', source: 'realtime', entryIds: f.entries.map(entry => entry.id) });
  const keywords = await f.pending(); assert.equal(f.calls.length, 0); await f.decide(keywords);
  await until(() => f.transport.gate.list(f.owner).pending.some(item => item.id !== keywords.id));
  const chunks = f.transport.gate.list(f.owner).pending[0]; assert.equal(chunks.requestCount, 3); assert.equal(f.calls.length, 1);
  await f.decide(chunks); assert.equal((await result).ok, true);
  assert.equal(f.calls.length, 4); assert.ok(!JSON.stringify(f.calls).includes('raw-private'));
  assert.deepEqual(f.slots, [1, 1, 1, 1]);
});

test('actual diagnostic and generic job summary cancellation perform no model call and preserve callers result flow', async t => {
  const f = fixture(); t.after(() => f.transport.cleanup());
  f.load('auto-diagnose.cjs').register({ handle: (name, fn) => f.handlers.set(name, fn) });
  await f.handlers.get('auto-diagnose:analyze')(f.event, { issues: [{ label: 'Crash', severity: 'fatal', context: 'password=raw-private' }] });
  await f.decide(await f.pending(), 'cancel'); await tick(); assert.equal(f.calls.length, 0);
  const original = { report: 'synthetic completed evidence' };
  const summary = f.api.generateAiSummary({ systemPrompt: 'fixture report summary', userContent: original.report });
  await f.decide(await f.pending(), 'cancel');
  assert.equal((await summary).cancelled, true); assert.equal(original.report, 'synthetic completed evidence'); assert.equal(f.calls.length, 0);
});

test('actual diagnostic authorizes the current built-in slot only after consent', async t => {
  const f = fixture(); t.after(() => f.transport.cleanup());
  f.load('auto-diagnose.cjs').register({ handle: (name, fn) => f.handlers.set(name, fn) });
  await f.handlers.get('auto-diagnose:analyze')(f.event, { issues: [{ label: 'Crash', severity: 'fatal', context: 'password=raw-private' }] });
  const preview = await f.pending();
  assert.deepEqual(f.slots, []);
  await f.decide(preview);
  await until(() => f.events.some(event => event.channel === 'ai:streamEnd'));
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.slots, [1]);
  assert.doesNotMatch(JSON.stringify(f.calls), /raw-private/);
});

test('actual legacy Markdown picker and retry require a fresh confirmed report preview without rewriting evidence', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veylo-response-consent-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filename = path.join(root, 'old-evidence.md');
  const evidence = '# Old report\n\nObserved a crash. password=evidence-private\nLocal path C:/private-folder';
  fs.writeFileSync(filename, evidence);
  const f = fixture({ report: { root, filename } });
  t.after(() => f.transport.cleanup());
  f.load('troubleshooting.cjs').register({ handle: (name, fn) => f.handlers.set(name, fn) });
  const choose = f.handlers.get('troubleshooting:chooseReport');
  const generate = f.handlers.get('troubleshooting:generateSummary');
  assert.equal((await choose({ sender: f.owner, senderFrame: {} })).ok, false);
  const { report } = await choose(f.event);
  assert.equal(report.legacy, true);
  assert.equal(report.evidenceSources.report, true);
  assert.equal(report.evidenceSources.logs, false);
  const cancelled = generate(f.event, report.reportRef);
  const first = await f.pending();
  assert.equal(f.calls.length, 0);
  await f.decide(first, 'cancel');
  assert.equal((await cancelled).cancelled, true);
  assert.equal(f.calls.length, 0);
  const pending = generate(f.event, report.reportRef);
  const second = await f.pending();
  assert.notEqual(second.id, first.id);
  const { selectedRequest: preview } = f.transport.gate.get(f.owner, { previewId: second.id, index: 0 });
  assert.match(JSON.stringify(preview.messages), /Observed a crash/);
  assert.doesNotMatch(JSON.stringify(preview.messages), /evidence-private|private-folder/);
  await f.decide(second);
  const completed = await pending;
  assert.equal(completed.ok, true);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.slots, [1]);
  assert.deepEqual(f.calls[0].messages, preview.messages);
  assert.equal(fs.readFileSync(filename, 'utf8'), evidence);
  assert.ok(fs.existsSync(completed.summaryPath));
});

test('actual MCP AI tool is independently gated and cannot authorize itself or retry server errors', async t => {
  const f = fixture({ status: 500 }); t.after(() => f.transport.cleanup());
  const mcp = f.load('mcp-server.cjs', '\nmodule.exports.callMcpTool = callMcpTool;');
  const response = mcp.callMcpTool('ai_analyze', { source: 'realtime' });
  const preview = await f.pending(); assert.equal(f.calls.length, 0);
  await f.decide(preview); const result = await response;
  assert.ok(result); assert.equal(f.calls.length, 1);
  assert.deepEqual(f.slots, [0]);
});
