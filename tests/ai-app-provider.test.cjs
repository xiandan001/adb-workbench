const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { PassThrough, Readable } = require('node:stream');
const { describeAppProvider, buildProviderRequest, normalizeProviderResponse } = require('../electron/lib/ai-app-provider.cjs');
const { createAiToolsProbe } = require('../electron/lib/ai-tools-probe.cjs');

const messages = [{ role: 'system', content: 'Only use evidence.' },
  { role: 'user', content: '旧问题' }, { role: 'assistant', content: '旧回复' }, { role: 'user', content: '新问题 😀' }];
const canonical = stream => JSON.stringify({ model: 'builtin-placeholder', messages, stream, max_tokens: 42, temperature: 0.2,
  stream_options: { include_usage: true }, chat_template_kwargs: { enable_thinking: true } });
const provider = (protocol, extra = {}) => ({ protocol, name: 'Test Provider', model: 'fixture-model',
  baseUrl: 'https://model.example.test', apiKey: 'fixture-key', ...extra });
const wireUsage = { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 };
const fixtureText = '结果 😀';
const responseUsage = { input_tokens: 7, output_tokens: 2 };
const anthropicUsage = { input_tokens: 4, cache_creation_input_tokens: 1, cache_read_input_tokens: 2, output_tokens: 2 };
const geminiUsage = { promptTokenCount: 7, candidatesTokenCount: 1, thoughtsTokenCount: 1, totalTokenCount: 9 };
const responsesOutput = [{ type: 'message', content: [{ type: 'output_text', text: fixtureText }] }];

function sseEvent(data, name) {
  return (name ? 'event: ' + name + '\r\n' : '') + 'data: ' + (typeof data === 'string' ? data : JSON.stringify(data)) + '\r\n\r\n';
}

function reply(source, { status = 200, type = 'application/json' } = {}) {
  const wire = Buffer.from(source);
  const parts = Array.from({ length: Math.ceil(wire.length / 7) }, (_, index) => wire.subarray(index * 7, index * 7 + 7));
  const response = Readable.from(parts);
  response.statusCode = status;
  response.headers = { 'content-type': type };
  return response;
}

async function readAll(response) {
  const parts = [];
  for await (const part of response) parts.push(part);
  return Buffer.concat(parts).toString('utf8');
}

test('app requests preserve text roles, select the saved model, and use each native protocol', () => {
  const chat = buildProviderRequest(provider('openai-chat', { baseUrl: 'https://api.openai.com/v1', model: 'o3' }), canonical(true));
  assert.equal(chat.options.path, '/v1/chat/completions');
  assert.equal(chat.options.headers.Authorization, 'Bearer fixture-key');
  assert.equal(chat.options.headers['Content-Length'], Buffer.byteLength(chat.body));
  assert.deepEqual(JSON.parse(chat.body), { model: 'o3', messages: [{ role: 'developer', content: messages[0].content }, ...messages.slice(1)],
    stream: true, max_completion_tokens: 42, stream_options: { include_usage: true } });

  const chatGateway = buildProviderRequest(provider('openai-chat', { baseUrl: 'https://model.example.test/api/v2/' }), canonical(true));
  assert.equal(chatGateway.options.path, '/api/v2/chat/completions');
  assert.deepEqual(JSON.parse(chatGateway.body), { model: 'fixture-model', messages, stream: true, max_tokens: 42 });

  const responses = buildProviderRequest(provider('openai-responses', { cliConfig: { codex: { httpHeaders: { 'OpenAI-Project': 'fixture-project' } } } }),
    canonical(false));
  assert.equal(responses.options.path, '/v1/responses');
  assert.equal(responses.options.headers['OpenAI-Project'], 'fixture-project');
  assert.deepEqual(JSON.parse(responses.body), { model: 'fixture-model', input: messages.slice(1), stream: false, store: false,
    instructions: messages[0].content, max_output_tokens: 42 });

  const claude = provider('anthropic', { baseUrl: 'https://api.anthropic.com', model: 'sonnet',
    claudeModels: { sonnet: { model: 'claude-fixture[1m]' } } });
  const anthropic = buildProviderRequest(claude, canonical(false));
  assert.equal(anthropic.options.path, '/v1/messages');
  assert.equal(anthropic.options.headers['x-api-key'], 'fixture-key');
  assert.equal(anthropic.options.headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(JSON.parse(anthropic.body), { model: 'claude-fixture', messages: messages.slice(1), stream: false,
    max_tokens: 42, system: messages[0].content });
  const gateway = buildProviderRequest(provider('anthropic', { baseUrl: 'https://model.example.test/api/anthropic' }), canonical(true));
  assert.equal(gateway.options.path, '/api/anthropic/v1/messages');
  assert.equal(gateway.options.headers.Authorization, 'Bearer fixture-key');

  const gemini = provider('gemini', { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'models/gemini-fixture' });
  const geminiStream = buildProviderRequest(gemini, canonical(true));
  assert.equal(geminiStream.options.path, '/v1beta/models/gemini-fixture:streamGenerateContent?alt=sse');
  assert.equal(geminiStream.options.headers['x-goog-api-key'], 'fixture-key');
  assert.equal(buildProviderRequest(gemini, canonical(false)).options.path, '/v1beta/models/gemini-fixture:generateContent');
  assert.deepEqual(JSON.parse(geminiStream.body), { contents: messages.slice(1).map(({ role, content }) => ({
    role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }]
  })), systemInstruction: { parts: [{ text: messages[0].content }] }, generationConfig: { maxOutputTokens: 42 } });
});

test('app provider eligibility rejects insecure, loopback, embedded credential, and invalid protocol settings', () => {
  const chat = provider('openai-chat');
  assert.deepEqual(describeAppProvider(chat), { name: 'Test Provider', host: 'model.example.test', model: 'fixture-model',
    protocol: 'openai-chat', endpoint: 'https://model.example.test/v1/chat/completions' });
  for (const baseUrl of ['http://model.example.test', 'https://localhost', 'https://127.4.5.6', 'https://[::1]',
    'https://user:password@model.example.test', 'https://model.example.test?api_key=fixture']) {
    assert.throws(() => describeAppProvider({ ...chat, baseUrl }), { code: 'AI_TOOLS_NETWORK_URL' });
  }
  assert.throws(() => describeAppProvider({ ...chat, protocol: 'other' }), { code: 'AI_TOOLS_PROTOCOL' });
  assert.throws(() => describeAppProvider({ ...chat, apiKey: 'fixture\r\nx-header: bad' }), { code: 'AI_TOOLS_CREDENTIAL_REQUIRED' });
  assert.throws(() => buildProviderRequest(chat, '{"stream":true}'), { code: 'AI_SEND_INPUT' });
});

test('official OpenAI Chat probe uses the same output token field as the runtime', async () => {
  let request;
  const probe = createAiToolsProbe({ request: async args => {
    request = args;
    return { status: 200, body: JSON.stringify({ object: 'chat.completion',
      choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }) };
  } });
  await probe.run(provider('openai-chat', { baseUrl: 'https://api.openai.com/v1', model: 'o3' }));
  assert.equal(request.body.max_completion_tokens, 16);
  assert.equal(Object.hasOwn(request.body, 'max_tokens'), false);
});

const jsonFixtures = {
  'openai-chat': { choices: [{ message: { content: fixtureText }, finish_reason: 'stop' }], usage: wireUsage },
  'openai-responses': { status: 'completed', output: responsesOutput, usage: responseUsage },
  anthropic: { content: [{ type: 'text', text: fixtureText }], stop_reason: 'end_turn', usage: anthropicUsage },
  gemini: { candidates: [{ content: { parts: [{ text: fixtureText }] }, finishReason: 'STOP' }], usageMetadata: geminiUsage }
};
const streamFixtures = {
  'openai-chat': sseEvent({ choices: [{ delta: { content: fixtureText } }] })
    + sseEvent({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: wireUsage }) + sseEvent('[DONE]'),
  'openai-responses': sseEvent({ delta: fixtureText }, 'response.output_text.delta')
    + sseEvent({ response: jsonFixtures['openai-responses'] }, 'response.completed'),
  anthropic: sseEvent({ message: { usage: { ...anthropicUsage, output_tokens: 0 } } }, 'message_start')
    + sseEvent({ delta: { type: 'text_delta', text: fixtureText } }, 'content_block_delta')
    + sseEvent({ delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }, 'message_delta') + sseEvent({}, 'message_stop'),
  gemini: sseEvent({ candidates: [{ content: { parts: [{ text: fixtureText }] } }] })
    + sseEvent({ candidates: [{ finishReason: 'STOP' }], usageMetadata: geminiUsage })
};

for (const [protocol, nativeJson] of Object.entries(jsonFixtures)) {
  test(protocol + ' normalizes JSON with text and token usage', async () => {
    const response = normalizeProviderResponse(reply(JSON.stringify(nativeJson)), { protocol, streaming: false });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'application/json');
    const parsed = JSON.parse(await readAll(response));
    assert.deepEqual(parsed.choices, [{ index: 0, message: { role: 'assistant', content: fixtureText }, finish_reason: 'stop' }]);
    assert.deepEqual(parsed.usage, wireUsage);
    assert.equal(response.complete, true);
  });

  test(protocol + ' converts chunked SSE including terminal usage', async () => {
    const raw = ': keepalive\r\n\r\n' + streamFixtures[protocol];
    const response = normalizeProviderResponse(reply(raw, { type: 'text/event-stream' }), { protocol, streaming: true });
    assert.equal(response.headers['content-type'], 'text/event-stream');
    const result = await readAll(response);
    const rows = result.match(/^data: .+$/gm).map(line => line.slice(6));
    assert.equal(rows.pop(), '[DONE]');
    const chunks = rows.map(row => JSON.parse(row));
    assert.equal(chunks.map(chunk => chunk.choices[0].delta.content || '').join(''), fixtureText);
    assert.deepEqual(chunks.at(-1).usage, wireUsage);
    assert.equal(chunks.at(-1).choices[0].finish_reason, 'stop');
  });
}

test('incremental SSE emits text before the upstream request ends', async () => {
  const raw = new PassThrough();
  raw.statusCode = 200;
  raw.headers = { 'content-type': 'text/event-stream' };
  const response = normalizeProviderResponse(raw, { protocol: 'anthropic', streaming: true });
  const next = once(response, 'data');
  response.resume();
  raw.write(sseEvent({ delta: { type: 'text_delta', text: fixtureText } }, 'content_block_delta'));
  const [first] = await next;
  assert.match(first.toString(), /结果 😀/);
  assert.equal(raw.writableEnded, false);
  const end = once(response, 'end');
  raw.end(sseEvent({}, 'message_stop'));
  await end;
});

test('a streaming request can consume an ordinary JSON reply and a full request can consume SSE', async () => {
  const streaming = normalizeProviderResponse(reply(JSON.stringify(jsonFixtures.gemini)), { protocol: 'gemini', streaming: true });
  assert.match(await readAll(streaming), /结果 😀[\s\S]*\[DONE\]/);
  const full = normalizeProviderResponse(reply(streamFixtures.anthropic, { type: 'text/event-stream' }), { protocol: 'anthropic', streaming: false });
  assert.equal(JSON.parse(await readAll(full)).choices[0].message.content, fixtureText);
});

test('errors and redirects do not expose upstream bodies or locations', async () => {
  const source = 'private upstream error including fixture-secret';
  for (const [status, exposed] of [[401, 401], [429, 429], [302, 502]]) {
    const raw = reply(source, { status });
    raw.headers.location = 'https://do-not-follow.example.test';
    const response = normalizeProviderResponse(raw, { protocol: 'openai-responses', streaming: true });
    assert.equal(response.statusCode, exposed);
    const body = await readAll(response);
    assert.doesNotMatch(body, /fixture-secret|do-not-follow/);
    assert.equal(JSON.parse(body).error.type, 'provider_http_error');
  }
  const raw = sseEvent({ type: 'error', error: { message: source } }, 'error');
  await assert.rejects(readAll(normalizeProviderResponse(reply(raw), { protocol: 'anthropic', streaming: true })),
    error => error.code === 'AI_PROVIDER_RESPONSE' && !error.message.includes('fixture-secret'));
});

test('incomplete streams fail rather than being reported as finished', async () => {
  const raw = sseEvent({ delta: fixtureText }, 'response.output_text.delta');
  await assert.rejects(readAll(normalizeProviderResponse(reply(raw), { protocol: 'openai-responses', streaming: true })), { code: 'ECONNRESET' });
  const limited = JSON.stringify({ ...jsonFixtures['openai-responses'], status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } });
  await assert.rejects(readAll(normalizeProviderResponse(reply(limited), { protocol: 'openai-responses', streaming: true })), { code: 'AI_SEND_RESPONSE_LIMIT' });
  const finite = JSON.parse(await readAll(normalizeProviderResponse(reply(limited), { protocol: 'openai-responses', streaming: false })));
  assert.equal(finite.choices[0].finish_reason, 'length');
});

test('response normalization bounds raw bytes and can cancel without reading the rest', async () => {
  const raw = new PassThrough();
  raw.statusCode = 200;
  const response = normalizeProviderResponse(raw, { protocol: 'gemini', streaming: false });
  const closed = once(response, 'close');
  response.destroy();
  await closed;
  assert.equal(raw.destroyed, true);

  const huge = Readable.from([Buffer.alloc(1024 * 1024 + 1, ' ')]);
  huge.statusCode = 200;
  await assert.rejects(readAll(normalizeProviderResponse(huge, { protocol: 'openai-chat', streaming: false })), { code: 'AI_SEND_RESPONSE_LIMIT' });
});

test('cancel an active SSE response while the upstream is waiting to send more data', { timeout: 1000 }, async () => {
  const raw = new PassThrough();
  raw.statusCode = 200;
  raw.headers = { 'content-type': 'text/event-stream' };
  const response = normalizeProviderResponse(raw, { protocol: 'openai-chat', streaming: true });
  const first = once(response, 'data');
  raw.write(sseEvent({ choices: [{ delta: { content: fixtureText } }] }));
  await first;
  await new Promise(resolve => setImmediate(resolve));
  const closed = new Promise(resolve => response.once('close', resolve));
  response.destroy();
  await closed;
  assert.equal(raw.destroyed, true);
  assert.equal(response.complete, false);
});
