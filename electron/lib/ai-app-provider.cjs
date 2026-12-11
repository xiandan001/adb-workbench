const { tr } = require('./localization.cjs');
const { probePlan, providerHeaders, chatOutputTokenField } = require('./ai-tools-probe.cjs');
const { validateNetworkUrl } = require('./ai-tools-network.cjs');
const { fail, LIMITS } = require('./ai-outbound-policy.cjs');
const { normalizeProviderResponse } = require('./ai-app-provider-response.cjs');

function describeAppProvider(provider) {
  validateNetworkUrl(provider?.baseUrl);
  const { endpoint, model, protocol } = probePlan(provider);
  const url = new URL(endpoint);
  if (!/^[\x21-\x7e]+$/.test(provider.apiKey)) {
    throw fail('AI_TOOLS_CREDENTIAL_REQUIRED', tr('供应商密钥格式无效，请重新填写。'));
  }
  return { endpoint, name: provider.name, host: url.host, model, protocol };
}

function canonicalRequest(body) {
  const invalid = () => fail('AI_SEND_INPUT', tr('AI 请求内容无效，未发送。'));
  if (typeof body !== 'string' || Buffer.byteLength(body) > LIMITS.requestBytes) throw invalid();
  let parsed;
  try { parsed = JSON.parse(body); } catch { throw invalid(); }
  if (!parsed || typeof parsed.stream !== 'boolean' || !Array.isArray(parsed.messages)
    || !parsed.messages.length || parsed.messages.some(message => !['system', 'user', 'assistant'].includes(message?.role)
      || typeof message.content !== 'string')
    || (parsed.max_tokens !== undefined && (!Number.isSafeInteger(parsed.max_tokens) || parsed.max_tokens < 1 || parsed.max_tokens > 32768))) {
    throw invalid();
  }
  return { ...parsed, messages: parsed.messages.map(({ role, content }) => ({ role, content })) };
}

function payloadFor(protocol, model, hostname, { messages, stream, max_tokens: maxTokens }) {
  if (protocol === 'openai-chat') {
    const official = hostname === 'api.openai.com';
    const developerRole = official && /^(?:o[1-9](?:-|$)|gpt-[5-9](?:[.-]|$))/i.test(model);
    return { model, messages: developerRole ? messages.map(message => message.role === 'system' ? { ...message, role: 'developer' } : message) : messages, stream,
      ...(maxTokens !== undefined && { [chatOutputTokenField(hostname)]: maxTokens }),
      ...(official && stream && { stream_options: { include_usage: true } }) };
  }
  const systems = messages.filter(message => message.role === 'system');
  const history = messages.filter(message => message.role !== 'system');
  const instructions = systems.map(message => message.content).join('\n\n');
  if (protocol === 'openai-responses') {
    return { model, input: history, stream, store: false,
      ...(instructions && { instructions }), ...(maxTokens !== undefined && { max_output_tokens: maxTokens }) };
  }
  if (protocol === 'anthropic') {
    return { model, messages: history, stream, max_tokens: maxTokens ?? 4096,
      ...(instructions && { system: instructions }) };
  }
  return { contents: history.map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }] })),
    ...(systems.length && { systemInstruction: { parts: systems.map(({ content }) => ({ text: content })) } }),
    ...(maxTokens !== undefined && { generationConfig: { maxOutputTokens: maxTokens } }) };
}

function buildProviderRequest(provider, canonicalBody) {
  const destination = describeAppProvider(provider);
  const request = canonicalRequest(canonicalBody);
  const url = new URL(destination.endpoint);
  const { protocol, model } = destination;
  const streaming = request.stream;
  if (streaming && protocol === 'gemini') {
    url.pathname = url.pathname.replace(/:generateContent$/, ':streamGenerateContent');
    url.searchParams.set('alt', 'sse');
  }
  const body = JSON.stringify(payloadFor(protocol, model, url.hostname, request));
  const bytes = Buffer.byteLength(body);
  if (bytes > LIMITS.requestBytes) throw fail('AI_SEND_LIMIT', tr('AI 请求超过 1.25 MiB，请缩小筛选范围；未发送或静默截断。'));
  const headers = providerHeaders(provider, destination, streaming ? 'text/event-stream' : 'application/json');
  return { protocol, streaming, body, options: {
    protocol: 'https:', hostname: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 443),
    path: url.pathname + url.search, method: 'POST', rejectUnauthorized: true,
    headers: { ...headers, 'Accept-Encoding': 'identity', 'Content-Length': bytes }
  } };
}

function buildChatGptRequest({ model, accessToken }, canonicalBody) {
  const request = canonicalRequest(canonicalBody);
  if (typeof accessToken !== 'string' || accessToken.length > 16384 || !/^[\x21-\x7e]+$/.test(accessToken)) {
    throw fail('AI_SEND_INPUT', tr('AI 请求内容无效，未发送。'));
  }
  const instructions = request.messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n');
  const input = request.messages.filter(message => message.role !== 'system');
  const body = JSON.stringify({ model, input, ...(instructions && { instructions }), store: false, stream: true });
  const bytes = Buffer.byteLength(body);
  if (bytes > LIMITS.requestBytes) throw fail('AI_SEND_LIMIT', tr('AI 请求超过 1.25 MiB，请缩小筛选范围；未发送或静默截断。'));
  return { protocol: 'openai-responses', streaming: request.stream, body, options: {
    protocol: 'https:', hostname: 'api.openai.com', port: 443, path: '/v1/responses', method: 'POST', rejectUnauthorized: true,
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'text/event-stream',
      'Accept-Encoding': 'identity', 'Content-Length': bytes },
  } };
}

module.exports = { describeAppProvider, buildProviderRequest, buildChatGptRequest, normalizeProviderResponse };
