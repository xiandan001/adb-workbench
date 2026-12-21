const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createBuiltinClient, createBuiltinBatchClient, LIMITS } = require('../electron/lib/ai-workspace-client.cjs');
const { withLocale } = require('../electron/lib/localization.cjs');

const input = { systemPrompt: 'Return one synthetic result.', userContent: 'Synthetic fixture only.' };
const config = { url: 'https://fixture.invalid/v1/chat/completions?route=fixture', model: 'fixture-model', slot: 2 };
const responseBody = (text = '{"ok":true}', usage) => JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }], ...(usage ? { usage } : {}) });

function harness({ status = 200, body = responseBody(), headers = {}, action, configOverride, synchronous = false, serializeBody, chatGptPlan = false } = {}) {
  const calls = [];
  const sockets = [];
  const options = { serializeBody, getConfig: () => ({ ...config, ...configOverride }), request: (options, callback) => {
    const req = new EventEmitter();
    const res = new EventEmitter();
    res.statusCode = status;
    res.chatGptPlan = chatGptPlan;
    res.headers = headers;
    res.complete = false;
    req.destroy = () => { req.destroyed = true; };
    res.destroy = () => { res.destroyed = true; };
    const call = { options, body: null };
    calls.push(call);
    sockets.push({ req, res });
    const reply = () => {
      callback(res);
      if (action) { action({ req, res }); return; }
      if (res.destroyed) return;
      res.emit('data', Buffer.from(body));
      res.complete = true;
      res.emit('end');
      res.emit('close');
    };
    req.end = sent => { call.body = sent; queueMicrotask(reply); };
    if (synchronous) reply();
    return req;
  } };
  return { client: createBuiltinClient(options), batch: createBuiltinBatchClient(options), calls, sockets };
}

const sse = value => 'data: ' + JSON.stringify(value) + '\r\n\r\n';
const frame = (delta, finish_reason = null) => sse({ choices: [{ index: 0, delta, finish_reason }] });
const done = 'data: [DONE]\n\n';

test('stream mode emits content before end across split UTF-8, CRLF and multiple events, retaining the final usage', async () => {
  const seen = [];
  const first = '{"summary":"早', last = '上好🌟"}';
  const h = harness({ serializeBody: async payload => JSON.stringify(structuredClone(payload)), action({ res }) {
    const bytes = Buffer.from('\ufeff: keepalive\r\n\r\n' + frame({ role: 'assistant', content: null })
      + frame({ reasoning_content: 'private' }) + frame({ content: first }));
    for (const byte of bytes) res.emit('data', Buffer.from([byte]));
    assert.deepEqual(seen, [first]);
    res.emit('data', Buffer.from(frame({ content: last }) + frame({}, 'stop')
      + sse({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 11 } }) + done));
    assert.deepEqual(seen, [first, last]);
    res.complete = true; res.emit('end');
  } });
  const result = await h.client({ ...input, onDelta: delta => seen.push(delta) });
  assert.deepEqual(result, { ok: true, text: first + last, usage: { inputTokens: 9, outputTokens: 11, totalTokens: 20 } });
  assert.equal(h.calls.length, 1);
  const payload = JSON.parse(h.calls[0].body);
  assert.equal(payload.stream, true);
  assert.deepEqual(payload.stream_options, { include_usage: true });
  assert.equal(h.calls[0].options.headers['Content-Length'], Buffer.byteLength(h.calls[0].body));
});

test('a provider ignoring streaming can return its usual completed JSON without an extra send', async () => {
  const seen = [];
  const h = harness({ body: responseBody('{"ok":true}', { prompt_tokens: 4, completion_tokens: 2 }) });
  const result = await h.client({ ...input, onDelta: value => seen.push(value) });
  assert.deepEqual(result, { ok: true, text: '{"ok":true}', usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } });
  assert.deepEqual(seen, []);
  assert.equal(h.calls.length, 1);
});

test('SSE errors, partial answers, tool calls and size limits fail closed without retry or leaking upstream details', async () => {
  for (const [body, code] of [
    [frame({ content: '{}' }), 'response'], [frame({ content: '{}' }, 'length') + done, 'output_limit'],
    [frame({ tool_calls: [{ function: { name: 'private' } }] }) + done, 'response'],
    [frame({ content: 'private', function_call: { name: 'private' } }) + done, 'response'],
    [frame({ content: '{}' }) + sse({ error: 'private' }) + done, 'response'],
    ['event: error\ndata: private\n\n', 'response'], [frame({ content: '{}' }) + 'data: {\n\n' + done, 'response'],
    [frame({ content: 'x'.repeat(LIMITS.outputBytes + 1) }) + done, 'output_limit'],
    [responseBody('{}') + ' '.repeat(LIMITS.responseBytes), 'output_limit'],
  ]) {
    const seen = [];
    const h = harness({ body });
    const result = await h.client({ ...input, onDelta: value => seen.push(value) });
    assert.equal(result.code, code);
    assert.doesNotMatch(JSON.stringify([result, seen]), /private/);
    assert.equal(result.text, undefined);
    assert.equal(h.calls.length, 1);
  }
});

test('SSE envelope byte overhead does not consume the final content allowance', async () => {
  const body = frame({ reasoning_content: 'x'.repeat(1024) }).repeat(256) + frame({ content: '{}' }, 'stop') + done;
  assert.ok(Buffer.byteLength(body) > LIMITS.responseBytes);
  const h = harness({ body, headers: { 'content-length': Buffer.byteLength(body) } });
  const seen = [];
  const result = await h.client({ ...input, onDelta: value => seen.push(value) });
  assert.equal(result.text, '{}');
  assert.deepEqual(seen, ['{}']);
});

test('interruption and cancellation stop all subsequent deltas, including those buffered in the same chunk', async () => {
  for (const state of ['close', 'close-before-end', 'cancel']) {
    const cancel = state === 'cancel';
    const seen = [], controller = new AbortController();
    const h = harness({ action({ res }) {
      res.emit('data', Buffer.from(frame({ content: 'first' }) + (cancel ? frame({ content: 'next' }) : '')));
      res.complete = state === 'close-before-end';
      res.emit('close');
      res.emit('data', Buffer.from(frame({ content: 'late' }) + done));
      res.emit('end');
    } });
    const result = await h.client({ ...input, signal: controller.signal, onDelta: value => {
      seen.push(value);
      if (cancel) controller.abort();
    } });
    assert.deepEqual(seen, ['first']);
    assert.equal(result.code, cancel ? 'cancelled' : 'network');
    assert.equal(h.sockets[0].req.destroyed, true);
  }
});

test('planned client only streams an explicitly requested single final answer inside run()', async () => {
  const seen = [];
  const onDelta = value => seen.push(value);
  const h = harness();
  const maps = await h.batch([{ ...input, onDelta }, input], { onDelta, run: start => {
    assert.equal(h.calls.length, 0);
    return start();
  } });
  assert.ok(maps.every(item => item.ok));
  assert.ok(h.calls.every(call => JSON.parse(call.body).stream === false));
  assert.deepEqual(seen, []);
  const final = harness({ body: frame({ content: '{}' }) + done });
  const [result] = await final.batch([input], { onDelta, run: start => {
    assert.equal(final.calls.length, 0);
    return start();
  } });
  assert.equal(result.text, '{}');
  assert.equal(JSON.parse(final.calls[0].body).stream, true);
  assert.deepEqual(seen, ['{}']);
});

test('builtin client sends one isolated bounded request using the existing configuration contract', async () => {
  const h = harness({ body: responseBody('fixture-result', { prompt_tokens: 7, completion_tokens: 4, total_tokens: 11 }) });
  const result = await withLocale('ja-JP', () => h.client({ ...input, maxTokens: 32 }));
  assert.deepEqual(result, { ok: true, text: 'fixture-result', usage: { inputTokens: 7, outputTokens: 4, totalTokens: 11 } });
  assert.equal(h.calls.length, 1);
  const { options, body } = h.calls[0];
  assert.equal(options.protocol, 'https:');
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.path, '/v1/chat/completions?route=fixture');
  assert.equal(options.builtinKeySlot, config.slot);
  assert.equal(Object.hasOwn(options.headers, 'Authorization'), false);
  assert.equal(options.headers['Content-Length'], Buffer.byteLength(body));
  const payload = JSON.parse(body);
  assert.equal(payload.stream, false);
  assert.equal(payload.model, config.model);
  assert.equal(payload.max_tokens, 32);
  assert.equal(payload.messages.length, 2);
  assert.match(payload.messages[0].content, /日本語/);
  assert.equal(payload.messages[1].content, input.userContent);
  assert.equal(Object.hasOwn(payload, 'tools'), false);
});

test('missing or malformed token usage is unknown rather than zero', async () => {
  for (const usage of [undefined, {}, { prompt_tokens: 5 }, { prompt_tokens: -1, completion_tokens: 2 }, { prompt_tokens: 2, completion_tokens: 1, total_tokens: 50 }]) {
    const h = harness({ body: responseBody('ok', usage) });
    assert.equal((await h.client(input)).usage, null);
  }
  const h = harness({ body: responseBody('ok', { prompt_tokens: 2, completion_tokens: 1 }) });
  assert.deepEqual((await h.client(input)).usage, { inputTokens: 2, outputTokens: 1, totalTokens: 3 });
});

test('async transport serialization receives no credentials and cancelled preparation sends no request', async () => {
  let seen;
  const h = harness({ serializeBody: async payload => { seen = payload; return JSON.stringify(payload); } });
  assert.equal((await h.client(input)).ok, true);
  assert.equal(Object.hasOwn(seen, 'builtinKeySlot'), false);
  assert.equal(h.calls[0].options.headers['Content-Length'], Buffer.byteLength(h.calls[0].body));
  let finish;
  const stopped = harness({ serializeBody: payload => new Promise(resolve => { finish = () => resolve(JSON.stringify(payload)); }) });
  const controller = new AbortController(), pending = stopped.client({ ...input, signal: controller.signal });
  controller.abort(); finish();
  assert.equal((await pending).code, 'cancelled'); assert.equal(stopped.calls.length, 0);
});

test('invalid input and configuration never perform a request or expose configuration', async () => {
  for (const args of [{ ...input, userContent: '' }, { ...input, maxTokens: 99999 }, { ...input, maxTokens: 1.5 }, { ...input, userContent: 'x'.repeat(LIMITS.inputBytes) }]) {
    const h = harness();
    assert.equal((await h.client(args)).code, 'invalid_input');
    assert.equal(h.calls.length, 0);
  }
  for (const configOverride of [{ url: 'http://fixture.invalid/' }, { url: 'https://user:secret@fixture.invalid/' }, { url: 'malformed-secret-url' }, { slot: -1 }, { slot: '2' }, { slot: undefined }, { model: '' }]) {
    const h = harness({ configOverride });
    const result = await h.client(input);
    assert.equal(result.code, 'unavailable');
    assert.equal(h.calls.length, 0);
    assert.equal(JSON.stringify(result).includes('secret'), false);
  }
});

test('HTTP failures and redirects are never retried, followed, or leaked', async () => {
  for (const [status, code] of [[301, 'response'], [302, 'response'], [401, 'auth'], [403, 'auth'], [429, 'rate_limit'], [500, 'response']]) {
    const h = harness({ status, body: 'secret-upstream-body', headers: { location: 'https://other.invalid/' } });
    const result = await h.client(input);
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(h.calls.length, 1);
    assert.equal(JSON.stringify(result).includes('secret'), false);
    assert.equal(h.sockets[0].req.destroyed, true);
    assert.equal(h.sockets[0].res.destroyed, true);
  }
});

test('subscription failures identify reauthorization, account eligibility, quota and network without resending', async () => {
  for (const [status, kind] of [[401, 'REAUTH_REQUIRED'], [403, 'DENIED'], [429, 'RATE_LIMIT'], [503, 'NETWORK']]) {
    const h = harness({ status, body: 'private internal diagnostics', chatGptPlan: true });
    const result = await h.client(input);
    assert.equal(result.code, 'AI_TOOLS_CHATGPT_' + kind);
    assert.equal(result.ok, false);
    assert.equal(h.calls.length, 1);
    assert.doesNotMatch(result.error, /private/);
    if (status !== 401) assert.doesNotMatch(result.error, /重新登录|重新授权/);
  }
});

test('invalid, truncated, tool-call and oversized responses cannot become usable output', async () => {
  const cases = [
    ['<html>secret</html>', 'response'], ['{}', 'response'],
    [JSON.stringify({ choices: [{ message: { content: 'partial' }, finish_reason: 'length' }] }), 'output_limit'],
    [JSON.stringify({ choices: [{ message: { content: 'ok', tool_calls: [{ function: { name: 'unsafe' } }] } }] }), 'response'],
    [responseBody('x'.repeat(LIMITS.outputBytes + 1)), 'output_limit'],
    ['x'.repeat(LIMITS.responseBytes + 1), 'output_limit']
  ];
  for (const [body, code] of cases) {
    const h = harness({ body });
    const result = await h.client(input);
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(result.text, undefined);
    assert.equal(h.calls.length, 1);
  }
  const h = harness({ headers: { 'content-length': String(LIMITS.responseBytes + 1) } });
  assert.equal((await h.client(input)).code, 'output_limit');
});

test('UTF-8 split response chunks decode without corrupting content', async () => {
  const bytes = Buffer.from(responseBody('Unicode: 中文 日本語 한국어'));
  const h = harness({ action: ({ res }) => {
    for (const byte of bytes) res.emit('data', Buffer.of(byte));
    res.complete = true;
    res.emit('end');
  } });
  assert.equal((await h.client(input)).text, 'Unicode: 中文 日本語 한국어');
});

test('cancellation before request and during response is isolated and closes only its own request', async () => {
  const aborted = new AbortController();
  aborted.abort();
  const h = harness({ action: () => {} });
  assert.equal((await h.client({ ...input, signal: aborted.signal })).code, 'cancelled');
  assert.equal(h.calls.length, 0);
  const a = new AbortController();
  const b = new AbortController();
  const first = h.client({ ...input, signal: a.signal });
  const second = h.client({ ...input, signal: b.signal });
  await Promise.resolve();
  a.abort();
  assert.equal((await first).code, 'cancelled');
  assert.equal(h.sockets[0].req.destroyed, true);
  assert.equal(h.sockets[1].req.destroyed, undefined);
  h.sockets[1].res.emit('data', Buffer.from(responseBody('second')));
  h.sockets[1].res.complete = true;
  h.sockets[1].res.emit('end');
  assert.equal((await second).text, 'second');
  assert.equal(h.calls.length, 2);
});

test('absolute 90-second timeout closes the request without retrying', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({ action: () => {} });
  const pending = h.client(input);
  await Promise.resolve();
  t.mock.timers.tick(LIMITS.timeoutMs);
  assert.equal((await pending).code, 'timeout');
  assert.equal(h.calls.length, 1);
  assert.equal(h.sockets[0].req.destroyed, true);
});

test('socket failures and synchronous failures return private safe errors once', async () => {
  for (const event of ['error', 'aborted', 'close']) {
    const h = harness({ action: ({ res }) => res.emit(event, new Error('secret')) });
    const result = await h.client(input);
    assert.equal(result.code, 'network');
    assert.equal(h.calls.length, 1);
    assert.equal(JSON.stringify(result).includes('secret'), false);
  }
  const client = createBuiltinClient({ getConfig: () => config, request: () => { throw new Error('private-key'); } });
  const result = await client(input);
  assert.equal(result.code, 'network');
  assert.equal(JSON.stringify(result).includes('private-key'), false);
  const h = harness({ status: 401, synchronous: true });
  assert.equal((await h.client(input)).code, 'auth');
  assert.equal(h.sockets[0].req.destroyed, true);
});

test('local preview and native configuration errors are never mistaken for a network failure', async () => {
  for (const [platformCode, expected, help] of [
    ['AI_SEND_TIMEOUT', 'AI_SEND_PREVIEW_TIMEOUT', /未发送/],
    ['AI_SEND_LIMIT', 'invalid_input', /大小限制/],
    ['AI_SEND_WORKER', 'AI_SEND_WORKER', /预览处理器/],
    ['AI_SEND_QUEUE', 'AI_SEND_QUEUE', /待处理/],
    ['AI_SEND_ENDPOINT', 'AI_SEND_ENDPOINT', /未发送/],
    ['AI_BUILTIN_UNAVAILABLE', 'unavailable', /内置 AI/],
    ['AI_BUILTIN_INVALID', 'unavailable', /内置 AI/],
    ['AI_SEND_RESPONSE_LIMIT', 'output_limit', /大小限制/],
  ]) {
    let calls = 0;
    const client = createBuiltinClient({ getConfig: () => config, deferTimeoutUntilAuthorized: true,
      request: () => {
        calls++;
        const req = new EventEmitter();
        req.destroy = () => {};
        req.end = () => queueMicrotask(() => req.emit('error', Object.assign(new Error('private URL or content'), { code: platformCode })));
        return req;
      },
    });
    const result = await client(input);
    assert.equal(calls, 1);
    assert.equal(result.code, expected, platformCode);
    assert.match(result.error, help);
    assert.doesNotMatch(JSON.stringify(result), /private URL/);
  }
});

test('network codes explain DNS, certificate and timeout failures without exposing socket details', async () => {
  for (const [platformCode, expected, help] of [
    ['ENOTFOUND', 'network_dns', /DNS/],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'network_tls', /证书/],
    ['ETIMEDOUT', 'timeout', /超时/],
    ['ECONNRESET', 'network_interrupted', /中断/],
  ]) {
    const f = harness({ action: ({ req }) => req.emit('error', Object.assign(new Error('private socket detail'), { code: platformCode })) });
    const result = await f.client(input);
    assert.equal(result.code, expected, platformCode);
    assert.match(result.error, help);
    assert.doesNotMatch(JSON.stringify(result), /private socket/);
    assert.equal(f.calls.length, 1);
  }
});

test('local send-preview expiry stays distinct from networking and never exposes its raw exception', async () => {
  const h = harness({ action: ({ req }) => req.emit('error', Object.assign(new Error('private-preview-exception'), { code: 'AI_SEND_EXPIRED' })) });
  const result = await h.client(input);
  assert.equal(result.ok, false); assert.equal(result.code, 'AI_SEND_EXPIRED');
  assert.equal(JSON.stringify(result).includes('private-preview-exception'), false);
  assert.equal(h.calls.length, 1);
});
