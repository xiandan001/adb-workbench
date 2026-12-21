const { tr } = require('./localization.cjs');
const { analysisMessages } = require('./analysis-language.cjs');
const { publicWireError } = require('./ai-chatgpt-wire.cjs');
const { createWorkspaceStreamDecoder } = require('./ai-workspace-stream-decoder.cjs');
const { LIMITS: wireLimits } = require('./ai-outbound-policy.cjs');

const LIMITS = Object.freeze({ timeoutMs: 90000, inputBytes: require('./ai-workspace-limits.cjs').inputBytes, responseBytes: 256 * 1024, outputBytes: 64 * 1024, maxTokens: 4096 });

function builtinConfig() {
  const keys = require('./ai-keys.cjs');
  return { url: keys.AGNES_API_URL, model: keys.AGNES_MODEL, slot: keys.getCurrentKeySlot() };
}

function failure(code, external = false) {
  const chatGptError = publicWireError({ code });
  if (chatGptError) return { ok: false, code, error: chatGptError.message };
  const externalMessages = {
    auth: () => tr('模型调用未获授权，请核对密钥、套餐类型及模型权限'),
    rate_limit: () => tr('AI 供应商当前繁忙或额度不足，未自动重试。'),
    unavailable: () => tr('AI 供应商请求未完成，未自动重试。'),
    response: () => tr('供应商返回无效或不支持的 AI 响应，未自动重试。'),
    network: () => tr('无法连接 AI 供应商，请检查网络或代理后重试。未自动重发。'),
    network_dns: () => tr('无法解析 AI 供应商域名，请检查 DNS 或代理后重试。未自动重发。'),
    network_tls: () => tr('无法验证 AI 供应商证书，请检查系统时间、证书链或代理。未自动重发。'),
    network_interrupted: () => tr('AI 供应商连接中断，请在网络恢复后重试。未自动重发。'),
  };
  const messages = {
    cancelled: () => tr('AI 请求已取消。'),
    invalid_input: () => tr('AI 请求内容无效或超过大小限制。'),
    unavailable: () => tr('内置 AI 暂不可用，请稍后重试。'),
    timeout: () => tr('AI 请求超时，未自动重试。'),
    network: () => tr('无法连接内置 AI。请检查网络或代理设置；材料已保留，未自动重试。'),
    network_dns: () => tr('内置 AI 的域名无法解析。请检查 DNS 或代理设置；材料已保留，未自动重试。'),
    network_tls: () => tr('无法验证内置 AI 的 HTTPS 证书。请检查系统时间、证书链或代理设置；未自动重试。'),
    network_interrupted: () => tr('内置 AI 连接已中断。请检查网络或代理，连接恢复后可用原材料重新核对。'),
    AI_SEND_EXPIRED: () => tr('AI 发送预览已过期，请重新准备。'),
    AI_SEND_PREVIEW_TIMEOUT: () => tr('AI 预览准备超时，未发送。'),
    AI_SEND_WORKER: () => tr('AI 预览处理器异常，未发送。'),
    AI_SEND_QUEUE: () => tr('待处理 AI 请求过多，请先取消或完成现有请求。'),
    AI_SEND_ENDPOINT: () => tr('AI 目标地址与内置服务不匹配，未发送。'),
    AI_SEND_OWNER: () => tr('AI 发送窗口已关闭，未发送。'),
    AI_SEND_CHANGED: () => tr('AI 请求批次已冻结，新增内容需要新的预览。'),
    AI_SEND_VIP: () => tr('AI 分析需要有效会员授权。'),
    AI_TOOLS_APP_MODEL_UNAVAILABLE: () => tr('应用内模型不可用，请在模型供应商中重新选择，或恢复内置模型'),
    AI_TOOLS_APP_MODEL_CHANGED: () => tr('应用内模型的供应商配置或凭据已变化，请重新审阅后发送'),
    AI_TOOLS_CHATGPT_LOCAL_ONLY: () => tr('ChatGPT 套餐仅用于本应用内手动发起的 AI 请求。'),
    AI_TOOLS_CHATGPT_SHARING_REQUIRED: () => tr('请先为此账户启用 ChatGPT 套餐用量。'),
    AI_TOOLS_CHATGPT_STORAGE: () => tr('本机安全加密不可用，无法保存 ChatGPT 授权。'),
    auth: () => tr('内置 AI 认证暂不可用，请稍后重试。'),
    rate_limit: () => tr('内置 AI 当前繁忙或额度不足，未自动重试。'),
    response: () => tr('内置 AI 返回无效结果，未自动重试。'),
    output_limit: () => tr('AI 结果超过本次大小限制，请缩小问题范围。')
  };
  return { ok: false, code, error: (external && externalMessages[code] || messages[code])() };
}

function transportFailure(error, signal, authorized) {
  const external = error?.appProvider === true;
  if (signal?.aborted || error?.name === 'AbortError') return failure('cancelled');
  // Guard and native errors also arrive on the request's error event. Use
  // trusted codes only: a raw error may include endpoint, proxy or body data.
  switch (error?.code) {
    case 'ABORT_ERR': case 'AI_SEND_CANCELLED': case 'AI_TOOLS_CANCELLED': case 'AI_TOOLS_CHATGPT_CANCELLED':
      return failure('cancelled');
    case 'AI_SEND_EXPIRED': case 'AI_SEND_QUEUE': case 'AI_SEND_WORKER': case 'AI_SEND_ENDPOINT':
    case 'AI_SEND_OWNER': case 'AI_SEND_CHANGED': case 'AI_SEND_VIP':
    case 'AI_TOOLS_APP_MODEL_UNAVAILABLE': case 'AI_TOOLS_APP_MODEL_CHANGED':
    case 'AI_TOOLS_CHATGPT_LOCAL_ONLY': case 'AI_TOOLS_CHATGPT_REAUTH_REQUIRED':
    case 'AI_TOOLS_CHATGPT_SHARING_REQUIRED': case 'AI_TOOLS_CHATGPT_STORAGE': return failure(error.code);
    case 'AI_TOOLS_CHATGPT_INVALID_GRANT': return failure('AI_TOOLS_CHATGPT_REAUTH_REQUIRED');
    case 'AI_TOOLS_CHATGPT_RATE_LIMIT': case 'AI_TOOLS_CHATGPT_NETWORK': case 'AI_TOOLS_CHATGPT_DENIED':
    case 'AI_TOOLS_CHATGPT_RESPONSE': case 'AI_TOOLS_CHATGPT_IDENTITY': return failure(error.code);
    case 'AI_TOOLS_CHATGPT_AUTH': return failure('AI_TOOLS_CHATGPT_REAUTH_REQUIRED');
    case 'AI_PROVIDER_RESPONSE': return failure('response', true);
    case 'AI_SEND_INPUT': case 'AI_SEND_LIMIT': return failure('invalid_input');
    case 'AI_BUILTIN_UNAVAILABLE': case 'AI_BUILTIN_INVALID': return failure('unavailable');
    case 'AI_SEND_RESPONSE_LIMIT': return failure('output_limit');
    case 'AI_SEND_TIMEOUT': return failure(authorized ? 'timeout' : 'AI_SEND_PREVIEW_TIMEOUT');
    case 'ETIMEDOUT': case 'ESOCKETTIMEDOUT': return failure('timeout');
    case 'ENOTFOUND': case 'EAI_AGAIN': return failure('network_dns', external);
    case 'ECONNRESET': case 'EPIPE': return failure('network_interrupted', external);
    case 'CERT_HAS_EXPIRED': case 'CERT_NOT_YET_VALID': case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN': case 'UNABLE_TO_GET_ISSUER_CERT':
    case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY': case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'ERR_TLS_CERT_ALTNAME_INVALID': return failure('network_tls', external);
    default: return failure('network', external);
  }
}

function readUsage(raw) {
  const valid = value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000000;
  if (!valid(raw?.prompt_tokens) || !valid(raw?.completion_tokens)) return null;
  const total = raw.prompt_tokens + raw.completion_tokens;
  if (raw.total_tokens !== undefined && (!valid(raw.total_tokens) || raw.total_tokens !== total)) return null;
  return { inputTokens: raw.prompt_tokens, outputTokens: raw.completion_tokens, totalTokens: total };
}

function parseResponse(json) {
  try {
    if (json.error || !Array.isArray(json.choices) || json.choices.length !== 1) return failure('response');
    const choice = json.choices[0];
    if (choice?.finish_reason === 'length') return failure('output_limit');
    if (choice?.finish_reason && choice.finish_reason !== 'stop') return failure('response');
    const message = choice?.message;
    if (message?.tool_calls?.length || message?.function_call || typeof message?.content !== 'string' || !message.content.trim()) return failure('response');
    if (Buffer.byteLength(message.content, 'utf8') > LIMITS.outputBytes) return failure('output_limit');
    return { ok: true, text: message.content, usage: readUsage(json.usage) };
  } catch { return failure('response'); }
}

function prepareRequest({ systemPrompt, userContent, maxTokens, stream }, getConfig, { deferred, requireBuiltinSlot }) {
  if (typeof systemPrompt !== 'string' || !systemPrompt.trim() || typeof userContent !== 'string' || !userContent.trim()
    || Buffer.byteLength(systemPrompt, 'utf8') + Buffer.byteLength(userContent, 'utf8') > LIMITS.inputBytes
    || !Number.isInteger(maxTokens) || maxTokens < 16 || maxTokens > LIMITS.maxTokens) return { error: failure('invalid_input') };
  try {
    const config = getConfig();
    const url = new URL(config?.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash
      || (requireBuiltinSlot && (!Number.isSafeInteger(config.slot) || config.slot < 0))
      || typeof config.model !== 'string' || !config.model.trim()) return { error: failure('unavailable') };
    const payload = { model: config.model, messages: analysisMessages(systemPrompt, [], userContent), stream,
      ...(stream && { stream_options: { include_usage: true } }), temperature: 0.2, max_tokens: maxTokens };
    const body = deferred ? '' : JSON.stringify(payload);
    return { body, ...(deferred ? { payload } : {}), options: {
      protocol: 'https:', hostname: url.hostname, port: url.port || 443, path: `${url.pathname}${url.search}`, method: 'POST', rejectUnauthorized: true,
      builtinKeySlot: config.slot,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    } };
  } catch { return { error: failure('unavailable') }; }
}

function createClientMethods({ request = (...args) => require('./ai-outbound-transport.cjs').request(...args), getConfig = builtinConfig,
  serializeBody, deferTimeoutUntilAuthorized = false, requireBuiltinSlot = true } = {}) {
  async function prepare({ systemPrompt, userContent, signal, maxTokens = 2200, onDelta } = {}) {
    if (signal?.aborted) return { error: failure('cancelled') };
    const stream = typeof onDelta === 'function';
    const prepared = prepareRequest({ systemPrompt, userContent, maxTokens, stream }, getConfig, { deferred: Boolean(serializeBody), requireBuiltinSlot });
    if (prepared.error) return { error: prepared.error };
    if (serializeBody) {
      try {
        prepared.body = await serializeBody(prepared.payload, { signal });
        if (signal?.aborted) return { error: failure('cancelled') };
        if (typeof prepared.body !== 'string' || Buffer.byteLength(prepared.body) > LIMITS.inputBytes) return { error: failure('invalid_input') };
        prepared.options.headers['Content-Length'] = Buffer.byteLength(prepared.body);
      } catch { return { error: failure(signal?.aborted ? 'cancelled' : 'invalid_input') }; }
    }
    if (stream) prepared.onDelta = onDelta;
    return prepared;
  }
  function send(prepared, signal) {
    if (signal?.aborted) return Promise.resolve(failure('cancelled'));
    return new Promise(resolve => {
      let settled = false;
      let req;
      let response;
      let timer;
      let authorized = false;
      const stop = () => {
        try { response?.destroy(); } catch { /* Cleanup must not expose transport errors. */ }
        try { req?.destroy(); } catch { /* Cleanup must not expose transport errors. */ }
      };
      const finish = (result, abort = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        req?.removeListener('ai:authorized', startTimer);
        if (abort) stop();
        resolve(result);
      };
      const onAbort = () => finish(failure('cancelled'), true);
      const onError = error => finish(transportFailure(error, signal, authorized), true);
      const startTimer = () => {
        authorized = true;
        if (!settled && !timer) timer = setTimeout(() => finish(failure('timeout'), true), LIMITS.timeoutMs);
      };
      if (!deferTimeoutUntilAuthorized) startTimer();
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) { onAbort(); return; }
      try {
        req = request({ ...prepared.options, signal }, res => {
          response = res;
          res.on('error', onError);
          const interrupted = () => finish(failure(res.appProvider ? 'network_interrupted' : 'network', res.appProvider === true), true);
          res.on('aborted', interrupted);
          res.on('close', () => { if (!settled) interrupted(); });
          if (settled) { stop(); return; }
          if (res.statusCode !== 200) {
            const code = [401, 403].includes(res.statusCode) ? 'auth' : res.statusCode === 429 ? 'rate_limit'
              : res.statusCode === 413 ? 'invalid_input' : [408, 504].includes(res.statusCode) ? 'timeout'
                : [502, 503].includes(res.statusCode) ? 'unavailable' : 'response';
            finish(failure(res.chatGptPlan ? chatGptHttpCode(res.statusCode, code) : code, res.appProvider === true), true);
            return;
          }
          const stream = prepared.onDelta && createWorkspaceStreamDecoder(delta => {
            if (!settled && !signal?.aborted) prepared.onDelta(delta);
          }, LIMITS);
          // SSE repeats the envelope for each token. Cap its wire overhead separately
          // from the assembled answer, which retains the normal workspace limit.
          const maxBytes = stream ? wireLimits.responseBytes : LIMITS.responseBytes;
          const invalid = error => failure(error instanceof RangeError ? 'output_limit' : 'response', res.appProvider === true);
          const declaredLength = Number(res.headers?.['content-length']);
          if (declaredLength > maxBytes) { finish(failure('output_limit'), true); return; }
          const chunks = [];
          let size = 0;
          res.on('data', chunk => {
            if (settled) return;
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.length;
            if (size > maxBytes) { finish(failure('output_limit'), true); return; }
            if (!stream) { chunks.push(bytes); return; }
            try { stream.write(bytes, size); } catch (error) { finish(invalid(error), true); }
          });
          res.on('end', () => {
            if (settled) return;
            try { finish(parseResponse(stream ? stream.end() : JSON.parse(Buffer.concat(chunks).toString('utf8')))); }
            catch (error) { finish(invalid(error)); }
          });
        });
        req.on('error', onError);
        if (deferTimeoutUntilAuthorized) req.once('ai:authorized', startTimer);
        if (settled) { stop(); return; }
        req.end(prepared.body);
      } catch (error) { onError(error); }
    });
  }
  return { prepare, send };
}

function createBuiltinClient(options) {
  const { prepare, send } = createClientMethods(options);
  return async args => {
    const prepared = await prepare(args);
    return prepared.error || send(prepared, args?.signal);
  };
}

function createBuiltinBatchClient(options) {
  const { prepare, send } = createClientMethods(options);
  return async (requests, { signal, run, onDelta, onAnswer }) => {
    // Finish all asynchronous worker serialization before the gate freezes this
    // immutable batch. No partially prepared batch can authorize a first send.
    const prepared = [];
    for (const value of requests) {
      const item = await prepare({ ...value, signal, onDelta: requests.length === 1 ? onDelta : undefined }); prepared.push(item);
      if (item.error) break;
    }
    const failed = prepared.find(value => value.error);
    if (failed || signal?.aborted) return requests.map(() => failed?.error || failure('cancelled'));
    return run(() => Promise.all(prepared.map(async (value, index) => {
      const answer = await send(value, signal);
      if (onAnswer && answer.ok) await onAnswer(index, answer);
      return answer;
    })));
  };
}

function chatGptHttpCode(status, fallback) {
  if (status === 401) return 'AI_TOOLS_CHATGPT_REAUTH_REQUIRED';
  if (status === 403) return 'AI_TOOLS_CHATGPT_DENIED';
  if (status === 429) return 'AI_TOOLS_CHATGPT_RATE_LIMIT';
  if (status >= 500) return 'AI_TOOLS_CHATGPT_NETWORK';
  return fallback;
}

module.exports = { createBuiltinClient, createBuiltinBatchClient, LIMITS, chatGptHttpCode,
  classifyBuiltinTransportError: transportFailure, createBuiltinFailure: failure };
