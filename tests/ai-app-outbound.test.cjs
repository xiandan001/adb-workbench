const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { createOutboundTransport } = require('../electron/lib/ai-outbound-transport.cjs');
const { prepareBatch } = require('../electron/lib/ai-outbound-policy.cjs');
const { createBuiltinClient } = require('../electron/lib/ai-workspace-client.cjs');

const turn = () => new Promise(resolve => setImmediate(resolve));

function fixture(activated = true, chatGptResponse = false) {
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false, send() {} });
  const calls = [];
  let selected = null;
  let available = false;
  const wire = external => (options, callback) => {
    const request = new EventEmitter();
    request.destroy = () => {};
    request.setTimeout = () => request;
    request.end = body => {
      calls.push({ external, options, body: JSON.parse(body) });
      const text = external ? {
        type: 'message', content: [{ type: 'text', text: '模型回答' }], usage: { input_tokens: 11, output_tokens: 3 }, stop_reason: 'end_turn'
      } : { choices: [{ message: { content: '内置回答' } }] };
      const responseText = external && chatGptResponse
        ? 'data: {"type":"response.reasoning_summary_text.delta","delta":"private reasoning"}\n\n'
          + 'data: {"type":"response.output_text.delta","delta":"ChatGPT answer"}\n\n'
          + 'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":12,"output_tokens":3}}}\n\n'
        : JSON.stringify(text);
      const response = Readable.from([Buffer.from(responseText)], { objectMode: false });
      response.statusCode = 200;
      response.headers = { 'content-type': external && chatGptResponse ? 'text/event-stream' : 'application/json' };
      response.complete = true;
      callback(response);
    };
    return request;
  };
  const transport = createOutboundTransport({
    request: wire(false),
    requestExternal: wire(true),
    getOwner: () => owner,
    getEndpoint: () => 'https://builtin.fixture/v1/chat/completions',
    prepare: async bodies => prepareBatch(bodies),
    getAppModelTarget: () => selected,
    builtinAvailable: () => available,
    membership: async () => ({ activated, scope: 'vip' })
  });
  const client = createBuiltinClient({
    request: transport.request,
    getConfig: () => ({ url: 'https://builtin.fixture/v1/chat/completions', model: 'builtin-model', slot: -1 }),
    requireBuiltinSlot: false,
    deferTimeoutUntilAuthorized: true
  });
  return {
    transport, calls, owner,
    select(model, validate = () => {}) {
      selected = model === null ? null : {
        provider: { name: '测试供应商', model, protocol: 'anthropic', baseUrl: 'https://provider.fixture', apiKey: 'fixture-token' },
        destination: { name: '测试供应商', model, protocol: 'anthropic', host: 'provider.fixture' }, validate
      };
    },
    selectChatGpt(getAccessToken) {
      selected = { source: 'chatgpt', providerId: 'fixture-profile-id', model: 'plan-model', getAccessToken, validate() {},
        destination: { source: 'chatgpt', name: 'ChatGPT', host: 'api.openai.com', model: 'plan-model', protocol: 'openai-responses' } };
    },
    enableBuiltin() { available = true; },
    send(onDelta) { return client({ systemPrompt: 'Review logs.', userContent: 'password=private-fixture-value', onDelta }); },
    async preview() {
      for (let retry = 0; retry < 100; retry++) {
        const [pending] = transport.gate.list(owner).pending;
        if (pending) return transport.gate.get(owner, { previewId: pending.id });
        await turn();
      }
      assert.fail('AI preview did not appear');
    },
    approve(preview) { return transport.gate.decide(owner, { previewId: preview.id, decision: 'send' }); }
  };
}

test('selected model works without built-in credentials and freezes the reviewed recipient through restore', async t => {
  const f = fixture(); t.after(() => f.transport.cleanup());
  f.select('configured-a');
  const first = f.send();
  const preview = await f.preview();
  assert.equal(preview.destination.model, 'configured-a');
  assert.equal(preview.destination.host, 'provider.fixture');
  assert.equal(preview.selectedRequest.parameters.model, 'configured-a');
  assert.doesNotMatch(JSON.stringify(preview), /fixture-token|private-fixture-value/);
  assert.equal(f.calls.length, 0);
  f.select(null);
  assert.equal((await f.approve(preview)).ok, true);
  assert.equal((await first).text, '模型回答');
  const [sent] = f.calls;
  assert.equal(sent.external, true);
  assert.equal(sent.options.hostname, preview.destination.host);
  assert.equal(sent.body.model, preview.destination.model);
  assert.equal(sent.body.messages[0].content, preview.selectedRequest.messages[1].content);
  assert.equal(Object.hasOwn(sent.options, 'builtinKeySlot'), false);

  f.enableBuiltin();
  const restored = f.send();
  const restoredPreview = await f.preview();
  assert.equal(restoredPreview.destination, null);
  assert.equal((await f.approve(restoredPreview)).ok, true);
  assert.equal((await restored).text, '内置回答');
  assert.equal(f.calls[1].external, false);
});

test('credential or endpoint change invalidates the review before network dispatch', async t => {
  const f = fixture(); t.after(() => f.transport.cleanup());
  let changed = false;
  f.select('configured-a', () => {
    if (changed) throw Object.assign(new Error('fixture destination changed'), { code: 'AI_TOOLS_APP_MODEL_CHANGED' });
  });
  const sent = f.send();
  const preview = await f.preview();
  changed = true;
  const outcome = await f.approve(preview);
  assert.equal(outcome.code, 'AI_TOOLS_APP_MODEL_CHANGED');
  assert.equal((await sent).ok, false);
  assert.equal(f.calls.length, 0);
});

test('membership is needed for built-in inference and external inference still requires consent', async t => {
  const f = fixture(false); t.after(() => f.transport.cleanup());
  f.enableBuiltin();
  const denied = f.send();
  assert.equal((await f.approve(await f.preview())).code, 'AI_SEND_VIP');
  assert.equal((await denied).ok, false);

  f.select('configured-a');
  const cancelled = f.send();
  const preview = await f.preview();
  assert.equal((await f.transport.gate.decide(f.owner, { previewId: preview.id, decision: 'cancel' })).cancelled, true);
  assert.equal((await cancelled).code, 'cancelled');
  assert.equal(f.calls.length, 0);
  const approved = f.send();
  assert.equal((await f.approve(await f.preview())).ok, true);
  assert.equal((await approved).text, '模型回答');
  assert.equal(f.calls.length, 1);
});

test('ChatGPT plan calls use official SSE after consent and work without Workbench membership', async t => {
  const f = fixture(false, true); t.after(() => f.transport.cleanup());
  let tokens = 0;
  f.selectChatGpt(async () => { tokens++; return 'fixture-oauth-token'; });
  const pending = f.transport.withOperation({ kind: 'summary', allowChatGpt: true }, () => f.send());
  const preview = await f.preview();
  assert.equal(preview.destination.source, 'chatgpt');
  assert.equal(preview.selectedRequest.parameters.maxTokens, null);
  assert.equal(tokens, 0);
  assert.doesNotMatch(preview.selectedRequest.messages[1].content, /private-fixture-value/);
  assert.equal((await f.approve(preview)).ok, true);
  assert.equal((await pending).text, 'ChatGPT answer');
  assert.equal(tokens, 1);
  const [sent] = f.calls;
  assert.equal(sent.options.hostname, 'api.openai.com');
  assert.equal(sent.options.path, '/v1/responses');
  assert.equal(sent.options.headers.Authorization, 'Bearer fixture-oauth-token');
  assert.equal(sent.body.stream, true);
  assert.equal(sent.body.store, false);
  assert.equal(sent.body.instructions, preview.selectedRequest.messages[0].content);
  assert.deepEqual(Object.keys(sent.body).sort(), ['input', 'instructions', 'model', 'store', 'stream']);
  assert.equal(sent.body.input[0].content, preview.selectedRequest.messages[1].content);
});

test('streaming workspace client preserves ChatGPT preview, text-only deltas and one usage charge', async t => {
  const f = fixture(false, true); t.after(() => f.transport.cleanup());
  f.selectChatGpt(async () => 'fixture-oauth-token');
  const deltas = [];
  const pending = f.transport.withOperation({ kind: 'analysis', allowChatGpt: true }, () => f.send(value => deltas.push(value)));
  const preview = await f.preview();
  assert.equal(preview.selectedRequest.parameters.stream, true);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(deltas, []);
  assert.equal((await f.approve(preview)).ok, true);
  const result = await pending;
  assert.deepEqual(deltas, ['ChatGPT answer']);
  assert.equal(result.text, deltas.join(''));
  assert.deepEqual(result.usage, { inputTokens: 12, outputTokens: 3, totalTokens: 15 });
  const counter = f.transport.getChatGptUsage('fixture-profile-id');
  assert.equal(counter.requests, 1);
  assert.equal(counter.totalTokens, result.usage.totalTokens);
  assert.equal(f.calls.length, 1);
});

test('ChatGPT plan cannot be sent through implicit operations or external MCP routes', async t => {
  const f = fixture(false, true); t.after(() => f.transport.cleanup());
  f.selectChatGpt(() => assert.fail('Authorization stays at the owned local UI'));
  assert.equal((await f.send()).ok, false);
  const pending = await f.transport.withOperation({ kind: 'mcp', allowChatGpt: true }, () => f.send());
  assert.equal(pending.ok, false);
  assert.deepEqual(f.transport.gate.list(f.owner).pending, []);
  assert.equal(f.calls.length, 0);
});

test('analysis with a stale expected provider does not send to a newly selected ChatGPT account', async t => {
  const f = fixture(false, true); t.after(() => f.transport.cleanup());
  f.selectChatGpt(() => assert.fail('Saved analysis must be prepared again after source changes'));
  const oldSelection = { source: 'chatgpt', providerId: 'older-profile-id', model: 'plan-model' };
  const result = await f.transport.withOperation({ kind: 'summary', allowChatGpt: true, expectedExternalModel: oldSelection }, () => f.send());
  assert.equal(result.code, 'AI_TOOLS_APP_MODEL_CHANGED');
  const staleGrant = { ...oldSelection, providerId: 'fixture-profile-id', revision: 'prior-authorization' };
  const afterReauth = await f.transport.withOperation({ kind: 'summary', allowChatGpt: true, expectedExternalModel: staleGrant }, () => f.send());
  assert.equal(afterReauth.code, 'AI_TOOLS_APP_MODEL_CHANGED');
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.transport.gate.list(f.owner).pending, []);
});
