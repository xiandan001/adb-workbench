const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable, PassThrough } = require('node:stream');
const { createOutboundTransport, getChatGptUsage } = require('../electron/lib/ai-outbound-transport.cjs');
const { prepareBatch } = require('../electron/lib/ai-outbound-policy.cjs');

function fixture(t) {
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false, send() {} });
  let selected;
  let incoming;
  let onSend;
  const fakeRequest = (_options, callback) => {
    const child = new EventEmitter();
    child.end = () => { onSend?.(); callback(incoming); };
    child.destroy = () => {};
    return child;
  };
  const transport = createOutboundTransport({
    request: fakeRequest,
    requestExternal: fakeRequest,
    getOwner: () => owner,
    getEndpoint: () => 'https://builtin.fixture/v1/chat/completions',
    getAppModelTarget: () => selected,
    prepare: async bodies => prepareBatch(bodies),
    membership: async () => ({ activated: true, scope: 'vip' }),
  });
  t.after(() => transport.cleanup());

  function target(source, providerId) {
    if (source === 'builtin') return null;
    const destination = { name: 'Fixture', host: 'api.openai.com', protocol: 'openai-responses', model: 'fixture-model' };
    return { source, providerId, destination, validate() {}, getAccessToken: async () => 'fixture-only',
      provider: { ...destination, baseUrl: 'https://api.openai.com/v1', apiKey: 'fixture-only' } };
  }

  async function run({ source = 'chatgpt', profileId = 'profile-a', stream = false, status = 200,
    usage = { input_tokens: 12, output_tokens: 3 }, incomplete = false, cancel, switchTo, removeDuringSend } = {}) {
    selected = target(source, profileId);
    onSend = removeDuringSend ? () => transport.clearChatGptUsage(profileId) : undefined;
    const controller = new AbortController();
    const result = transport.withOperation({ kind: 'analysis', allowChatGpt: true, signal: controller.signal }, () => new Promise(resolve => {
      const request = transport.request({ hostname: 'builtin.fixture', method: 'POST', path: '/v1/chat/completions' }, response => {
        response.on('error', () => resolve({ ok: false }));
        response.on('end', () => resolve({ ok: response.statusCode === 200 }));
        response.resume();
      });
      request.on('error', () => resolve({ ok: false }));
      request.end(JSON.stringify({ model: 'fixture', messages: [{ role: 'user', content: 'fixture question' }], stream }));
    }));
    let preview;
    for (let attempt = 0; attempt < 100 && !preview; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
      const [pending] = transport.gate.list(owner).pending;
      if (pending) preview = transport.gate.get(owner, { previewId: pending.id });
    }
    assert.ok(preview);
    if (switchTo) selected = target(source, switchTo);
    const response = incomplete ? { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage }
      : { status: 'completed', usage };
    const body = source === 'builtin'
      ? JSON.stringify({ choices: [{ finish_reason: 'stop' }], usage: { prompt_tokens: 14, completion_tokens: 5, total_tokens: 19 } })
      : 'data: {"type":"response.output_text.delta","delta":"fixture answer"}\n\n'
        + 'data: ' + JSON.stringify({ type: incomplete ? 'response.incomplete' : 'response.completed', response }) + '\n\n';
    incoming = cancel === 'receiving' ? new PassThrough() : Readable.from([Buffer.from(body)], { objectMode: false });
    incoming.statusCode = status;
    incoming.headers = { 'content-type': source === 'builtin' ? 'application/json' : 'text/event-stream' };
    incoming.complete = cancel !== 'receiving';
    await transport.gate.decide(owner, { previewId: preview.id, decision: cancel === 'preview' ? 'cancel' : 'send' });
    if (cancel === 'receiving') {
      await new Promise(resolve => setImmediate(resolve));
      controller.abort();
    }
    return result;
  }

  return { run, read: transport.getChatGptUsage };
}

test('only completed ChatGPT-plan calls accrue reported usage against the reviewed profile for this launch', async t => {
  const f = fixture(t);
  assert.equal(f.read('profile-a'), null);
  assert.equal((await f.run({ switchTo: 'profile-b' })).ok, true);
  const first = f.read('profile-a');
  assert.ok(Number.isSafeInteger(first.updatedAt));
  assert.deepEqual(first, { requests: 1, inputTokens: 12, outputTokens: 3, totalTokens: 15, updatedAt: first.updatedAt });
  assert.equal(f.read('profile-b'), null);
  const timestamp = first.updatedAt;
  first.totalTokens = -1;
  assert.equal(f.read('profile-a').totalTokens, 15);

  await f.run({ profileId: 'profile-b', usage: { input_tokens: 9, output_tokens: 4 } });
  await f.run({ stream: true, usage: { input_tokens: 8, output_tokens: 5 } });
  const after = f.read('profile-a');
  assert.ok(after.updatedAt >= timestamp);
  assert.deepEqual(after, { requests: 2, inputTokens: 20, outputTokens: 8, totalTokens: 28, updatedAt: after.updatedAt });
  assert.equal(f.read('profile-b').totalTokens, 13);
  assert.equal(f.read('profile-b').requests, 1);
  assert.equal(getChatGptUsage('profile-a'), null);
  assert.equal(fixture(t).read('profile-a'), null);
});

test('API, built-in, unreported, incomplete, rejected and cancelled responses cannot accrue plan usage', async t => {
  const f = fixture(t);
  for (const input of [
    { source: 'api' }, { source: 'builtin' },
    { usage: null }, { usage: { input_tokens: 1 } }, { usage: { input_tokens: 7, output_tokens: -1 } },
    { incomplete: true }, { incomplete: true, stream: true }, { status: 403 },
    { cancel: 'preview' }, { cancel: 'receiving' },
  ]) {
    await f.run(input);
    assert.equal(f.read('profile-a'), null);
  }
});

test('forgetting a profile drops only its counters and late completed requests cannot recreate them', async t => {
  const f = fixture(t);
  await f.run();
  await f.run({ profileId: 'profile-b' });
  assert.equal(f.read('profile-a').requests, 1);
  assert.equal((await f.run({ removeDuringSend: true })).ok, true);
  assert.equal(f.read('profile-a'), null);
  assert.equal(f.read('profile-b').requests, 1);
});
