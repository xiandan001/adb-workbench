const { Readable } = require('node:stream');
const { StringDecoder } = require('node:string_decoder');
const { tr } = require('./localization.cjs');
const { fail, LIMITS } = require('./ai-outbound-policy.cjs');

const invalidResponse = () => fail('AI_PROVIDER_RESPONSE', tr('供应商返回无效或不支持的 AI 响应，未自动重试。'));
const interrupted = () => fail('ECONNRESET', tr('供应商连接在回复完成前中断，未自动重试。'));
const outputLimit = () => fail('AI_SEND_RESPONSE_LIMIT', tr('AI 回复超过大小限制，请缩小问题范围。'));
const isCount = value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000000;

function usage(input, output) {
  return isCount(input) && isCount(output) ? { prompt_tokens: input, completion_tokens: output, total_tokens: input + output } : undefined;
}

function nativeUsage(protocol, value = {}) {
  if (!value) return undefined;
  if (protocol === 'openai-chat') return usage(value.prompt_tokens, value.completion_tokens);
  if (protocol === 'anthropic') {
    const cached = (value.cache_creation_input_tokens || 0) + (value.cache_read_input_tokens || 0);
    return usage(value.input_tokens + cached, value.output_tokens);
  }
  if (protocol === 'openai-responses') return usage(value.input_tokens, value.output_tokens);
  const output = isCount(value.totalTokenCount) && isCount(value.promptTokenCount)
    ? value.totalTokenCount - value.promptTokenCount
    : isCount(value.candidatesTokenCount) ? value.candidatesTokenCount + (value.thoughtsTokenCount || 0) : undefined;
  return usage(value.promptTokenCount, output);
}

const textParts = (parts, include) => Array.isArray(parts)
  ? parts.filter(part => part && typeof part.text === 'string' && include(part)).map(part => part.text).join('') : '';
const chatText = content => typeof content === 'string' ? content : textParts(content, part => part.type === 'text' || part.type === 'output_text');

function completionReason(reason) {
  if (!reason || ['stop', 'end_turn', 'stop_sequence', 'STOP', 'completed'].includes(reason)) return 'stop';
  if (['length', 'max_tokens', 'max_output_tokens', 'MAX_TOKENS'].includes(reason)) return 'length';
  throw invalidResponse();
}

function parseJson(value) {
  try {
    const parsed = JSON.parse(value.trimStart());
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* Upstream errors may include private evidence. */ }
  throw invalidResponse();
}

function responsesText(data) {
  if (typeof data.output_text === 'string') return data.output_text;
  if (!Array.isArray(data.output)) return '';
  return data.output.map(item => textParts(item?.content, part => part.type === 'output_text')).join('');
}

function geminiResult(data) {
  if (data.promptFeedback?.blockReason) throw invalidResponse();
  const candidate = data.candidates?.[0];
  const parts = candidate?.content?.parts;
  return { text: textParts(parts, part => !part.thought),
    reasoning: textParts(parts, part => part.thought),
    finish: candidate?.finishReason,
    usage: nativeUsage('gemini', data.usageMetadata) };
}

function completedResponse(protocol, data) {
  if (data.error || data.success === false) throw invalidResponse();
  if (protocol === 'openai-chat') {
    const choice = data.choices?.[0];
    return { text: chatText(choice?.message?.content), reasoning: choice?.message?.reasoning_content,
      finish: choice?.finish_reason, usage: nativeUsage(protocol, data.usage) };
  }
  if (protocol === 'openai-responses') {
    const finish = data.status === 'incomplete' ? data.incomplete_details?.reason : data.status;
    if (data.status === 'incomplete' && !finish) throw invalidResponse();
    return { text: responsesText(data), finish, usage: nativeUsage(protocol, data.usage) };
  }
  if (protocol === 'anthropic') {
    return { text: textParts(data.content, part => part.type === 'text'),
      finish: data.stop_reason, usage: nativeUsage(protocol, data.usage) };
  }
  return geminiResult(data);
}

function streamUpdate(protocol, data, type, state) {
  if (data.error || type === 'error' || data.success === false) throw invalidResponse();
  if (protocol === 'openai-chat') {
    const choice = data.choices?.[0];
    return { text: chatText(choice?.delta?.content), reasoning: choice?.delta?.reasoning_content,
      finish: choice?.finish_reason, usage: nativeUsage(protocol, data.usage) };
  }
  if (protocol === 'openai-responses') {
    if (type === 'response.output_text.delta') return { text: data.delta };
    if (type === 'response.reasoning_summary_text.delta') return { reasoning: data.delta };
    if (type === 'response.refusal.delta' || type === 'response.failed' || type === 'response.cancelled') throw invalidResponse();
    if (type === 'response.completed' || type === 'response.incomplete') {
      const result = completedResponse(protocol, data.response || {});
      if (type === 'response.incomplete' && !result.finish) throw invalidResponse();
      return { ...result, text: state.hasText ? '' : result.text, terminal: true };
    }
    return {};
  }
  if (protocol === 'gemini') return geminiResult(data);
  if (type === 'message_start') {
    state.anthropicUsage = data.message?.usage;
  } else if (type === 'message_delta') {
    state.anthropicUsage = { ...state.anthropicUsage, ...data.usage };
    return { finish: data.delta?.stop_reason, usage: nativeUsage(protocol, state.anthropicUsage) };
  } else if (type === 'content_block_start') {
    return data.content_block?.type === 'text' ? { text: data.content_block.text } : {};
  } else if (type === 'content_block_delta') {
    const delta = data.delta;
    if (delta?.type === 'text_delta') return { text: delta.text };
    if (delta?.type === 'thinking_delta') return { reasoning: delta.thinking };
  } else if (type === 'message_stop') {
    return { terminal: true, usage: nativeUsage(protocol, state.anthropicUsage) };
  }
  return {};
}

async function* decodedBody(response) {
  const decoder = new StringDecoder('utf8');
  let bytes = 0;
  try {
    for await (const chunk of response) {
      const input = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += input.length;
      if (bytes > LIMITS.responseBytes) throw outputLimit();
      yield decoder.write(input);
    }
  } catch (error) {
    if (error?.code === 'AI_SEND_RESPONSE_LIMIT') throw error;
    throw interrupted();
  }
  yield decoder.end();
}

async function* sseEvents(chunks) {
  let pending = '', name = '', data = [];
  function readLine(line) {
    if (!line) {
      const event = data.length ? { name, data: data.join('\n') } : null;
      name = ''; data = [];
      return event;
    }
    const split = line.indexOf(':');
    const field = split === -1 ? line : line.slice(0, split);
    const value = split === -1 ? '' : line.slice(split + 1).replace(/^ /, '');
    if (field === 'event') name = value;
    if (field === 'data') data.push(value);
    return null;
  }
  for await (const chunk of chunks) {
    const scanFrom = Math.max(0, pending.length - 1);
    pending += chunk;
    const ending = /\r\n|\n|\r/g;
    ending.lastIndex = scanFrom;
    let start = 0;
    for (let lineEnd; (lineEnd = ending.exec(pending));) {
      if (lineEnd[0] === '\r' && ending.lastIndex === pending.length) break;
      const event = readLine(pending.slice(start, lineEnd.index).replace(/^\ufeff/, ''));
      if (event) yield event;
      start = ending.lastIndex;
    }
    pending = pending.slice(start);
  }
  if (pending) readLine(pending.replace(/\r$/, '').replace(/^\ufeff/, ''));
  const last = readLine('');
  if (last) yield last;
}

function sse(json) { return 'data: ' + JSON.stringify(json) + '\n\n'; }

async function* normalizedBody(response, { protocol, streaming }) {
  const input = decodedBody(response);
  let first = '';
  for (let block; !(block = await input.next()).done;) {
    first += block.value;
    if (block.value.trim()) break;
  }
  async function* chunks() { yield first; yield* input; }
  const wireIsJson = /^[\s\ufeff]*\{/.test(first);
  const wireIsSse = !wireIsJson && (streaming || String(response.headers?.['content-type'] || '').includes('event-stream')
    || /^[\s\ufeff]*[dei:r]/.test(first));
  const state = { hasText: false, terminal: false };
  let finish, tokenUsage;
  const text = [], reasoning = [];
  async function* updates() {
    if (!wireIsSse) {
      const body = [];
      for await (const chunk of chunks()) body.push(chunk);
      yield { ...completedResponse(protocol, parseJson(body.join(''))), terminal: true };
      return;
    }
    for await (const event of sseEvents(chunks())) {
      const payload = event.data.trim();
      if (!payload) continue;
      if (payload === '[DONE]') { yield { terminal: true }; continue; }
      const data = parseJson(event.data);
      yield streamUpdate(protocol, data, data.type || event.name, state);
    }
  }
  for await (const update of updates()) {
    if (update.finish) finish = completionReason(update.finish);
    if (update.usage) tokenUsage = update.usage;
    state.terminal ||= Boolean(update.terminal)
      || ((protocol === 'openai-chat' || protocol === 'gemini') && Boolean(update.finish));
    const delta = {};
    if (typeof update.text === 'string' && update.text) {
      state.hasText ||= Boolean(update.text.trim());
      delta.content = update.text;
    }
    if (typeof update.reasoning === 'string' && update.reasoning) delta.reasoning_content = update.reasoning;
    if (streaming && Object.keys(delta).length) yield Buffer.from(sse({ choices: [{ index: 0, delta }] }));
    else if (!streaming) {
      if (delta.content) text.push(delta.content);
      if (delta.reasoning_content) reasoning.push(delta.reasoning_content);
    }
  }
  if (!state.terminal) throw interrupted();
  if (streaming && finish === 'length') throw outputLimit();
  if (!state.hasText && finish !== 'length') throw invalidResponse();
  if (streaming) {
    yield Buffer.from(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      ...(tokenUsage && { usage: tokenUsage }) }) + 'data: [DONE]\n\n');
  } else {
    const message = { role: 'assistant', content: text.join(''), ...(reasoning.length && { reasoning_content: reasoning.join('') }) };
    yield Buffer.from(JSON.stringify({ choices: [{ index: 0, message, finish_reason: finish || 'stop' }], ...(tokenUsage && { usage: tokenUsage }) }));
  }
}

function normalizeProviderResponse(response, plan) {
  const status = response.statusCode;
  const success = status >= 200 && status < 300;
  const statusCode = success ? 200 : status >= 400 && status <= 599 ? status : 502;
  async function* output() {
    if (success) yield* normalizedBody(response, plan);
    else {
      response.destroy();
      yield Buffer.from(JSON.stringify({ error: { message: tr('AI 供应商请求未完成，未自动重试。'), type: 'provider_http_error' } }));
    }
    result.complete = true;
  }
  const result = Readable.from(output(), { objectMode: false });
  result.statusCode = statusCode;
  result.headers = { 'content-type': success && plan.streaming ? 'text/event-stream' : 'application/json' };
  result.complete = false;
  const destroy = result.destroy.bind(result);
  result.destroy = error => {
    // A pending iterator read needs the upstream to close before the facade can close.
    if (!response.destroyed && !response.complete) response.destroy();
    return destroy(error);
  };
  return result;
}

module.exports = { normalizeProviderResponse };
