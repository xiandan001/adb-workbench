const { createPublicKey, verify } = require('node:crypto');
const { tr } = require('./localization.cjs');
const { fail } = require('./ai-tools-file-safety.cjs');

const ISSUER = 'https://auth.openai.com';
const AUTHORIZE = ISSUER + '/api/accounts/authorize';
const TOKEN = ISSUER + '/api/accounts/oauth/token';
const JWKS = ISSUER + '/.well-known/jwks.json';
const REVOKE = ISSUER + '/api/accounts/oauth/revoke';
const RESOURCE = 'https://api.openai.com/v1';
const MODELS = RESOURCE + '/models';
const REGISTER = 'dynamic_agent_client';
const DIRECT_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = ['openid', 'profile', 'email', 'offline_access', 'resource.invoke', DIRECT_SCOPE];
const MAX_CREDENTIAL = 16 * 1024;
const MAX_AUTH_BODY = 64 * 1024;
const MAX_MODELS_BODY = 1024 * 1024;
const REQUEST_TIMEOUT = 15000;
const TERMINAL_GRANTS = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired',
  'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);

const invalidInput = () => fail('AI_TOOLS_CHATGPT_INPUT', tr('ChatGPT 授权参数无效。'));
const invalidResponse = () => fail('AI_TOOLS_CHATGPT_RESPONSE', tr('ChatGPT 返回了无效的响应。'));
const invalidIdentity = () => fail('AI_TOOLS_CHATGPT_IDENTITY', tr('无法验证 ChatGPT 账户身份。'));
const invalidGrant = () => fail('AI_TOOLS_CHATGPT_INVALID_GRANT', tr('ChatGPT 授权已失效，请重新登录。'));
const networkFailure = () => fail('AI_TOOLS_CHATGPT_NETWORK', tr('暂时无法连接 ChatGPT，请稍后重试。'));
const cancelled = () => fail('AI_TOOLS_CHATGPT_CANCELLED', tr('ChatGPT 操作已取消。'));
const denied = () => fail('AI_TOOLS_CHATGPT_DENIED', tr('当前 ChatGPT 账户无此权限，请检查套餐或切换账户。'));
const reauthorize = () => fail('AI_TOOLS_CHATGPT_REAUTH_REQUIRED', tr('ChatGPT 授权已失效，请重新登录。'));
const limited = () => fail('AI_TOOLS_CHATGPT_RATE_LIMIT', tr('当前 ChatGPT 用量受限，请查看 ChatGPT 用量设置。'));
const WIRE_ERRORS = Object.freeze({
  AI_TOOLS_CHATGPT_INPUT: invalidInput,
  AI_TOOLS_CHATGPT_RESPONSE: invalidResponse,
  AI_TOOLS_CHATGPT_IDENTITY: invalidIdentity,
  AI_TOOLS_CHATGPT_INVALID_GRANT: invalidGrant,
  AI_TOOLS_CHATGPT_NETWORK: networkFailure,
  AI_TOOLS_CHATGPT_CANCELLED: cancelled,
  AI_TOOLS_CHATGPT_DENIED: denied,
  AI_TOOLS_CHATGPT_REAUTH_REQUIRED: reauthorize,
  AI_TOOLS_CHATGPT_RATE_LIMIT: limited,
});

function publicWireError(error) {
  return typeof error?.code === 'string' && Object.hasOwn(WIRE_ERRORS, error.code) ? WIRE_ERRORS[error.code]() : null;
}

const record = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const visible = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && /^[\x21-\x7e]+$/.test(value);
const oauthId = value => visible(value, 256) && /^[A-Za-z0-9._~-]+$/.test(value) && value !== REGISTER;
const proof = value => visible(value, 128) && value.length >= 32 && /^[A-Za-z0-9_-]+$/.test(value);
const compactJwt = value => visible(value, MAX_CREDENTIAL) && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
const publicEmail = value => typeof value === 'string' && value.length <= 254 && !/[\p{C}\s]/u.test(value)
  && /^[^@]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(value) ? value : undefined;

function loopbackRedirect(value) {
  let uri;
  try { uri = new URL(value); } catch { throw invalidInput(); }
  if (typeof value !== 'string' || uri.href !== value || uri.hostname !== '127.0.0.1' || uri.port === '' || uri.port === '0'
    || uri.protocol !== 'http:' || uri.pathname !== '/auth/callback' || uri.username || uri.password || uri.search || uri.hash) throw invalidInput();
  return value;
}

function authorizeUrl({ hostId, redirectUri, state, nonce, challenge, clientId, idTokenHint, email } = {}) {
  if (typeof hostId !== 'string' || !/^(?:urn:uuid:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}|urn:ietf:params:oauth:jwk-thumbprint:sha-256:[A-Za-z0-9_-]{43})$/i.test(hostId)
    || (clientId !== undefined && !oauthId(clientId)) || !proof(state) || !proof(nonce) || !proof(challenge) || challenge.length !== 43
    || (idTokenHint !== undefined && !compactJwt(idTokenHint))) throw invalidInput();
  const authorization = new URL(AUTHORIZE);
  authorization.search = new URLSearchParams({
    client_id: clientId || REGISTER,
    ...(!clientId && { agent_name_hint: '卓控台' }),
    ...(clientId && idTokenHint && { id_token_hint: idTokenHint }),
    ...(clientId && publicEmail(email) && { login_hint: email }),
    ext_agent_host_id: hostId, response_type: 'code', redirect_uri: loopbackRedirect(redirectUri),
    scope: SCOPES.join(' '), resource: RESOURCE, state, nonce, code_challenge_method: 'S256', code_challenge: challenge
  }).toString();
  return authorization.href;
}

function jsonRecord(raw) {
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    if (record(value)) return value;
  } catch { /* Never include remote bytes in a local error. */ }
  throw invalidResponse();
}

function cancelBody(response) {
  if (response?.body) void response.body.cancel().catch(() => {});
}

async function readBounded(response, limit) {
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) {
    cancelBody(response);
    throw invalidResponse();
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, bytes);
      bytes += value.byteLength;
      if (bytes > limit) {
        void reader.cancel().catch(() => {});
        throw invalidResponse();
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
}

function httpFailure(status, data, tokenEndpoint) {
  const code = typeof data?.error === 'string' ? data.error : data?.error?.code;
  if (status === 429) return limited();
  if (status === 408 || status >= 500) return networkFailure();
  if (tokenEndpoint && (status === 400 || status === 401) && TERMINAL_GRANTS.has(code)) return invalidGrant();
  if (status === 401) return reauthorize();
  if (status === 403) return denied();
  return invalidResponse();
}

function timeValue(value) {
  const epoch = typeof value === 'number' ? value * 1000 : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : null;
}

function credentialValues(data, now, { requireRotation = false, identityExpiry } = {}) {
  if (typeof data.scope !== 'string' || data.scope.length > 2048 || /[^\x20-\x7e]/.test(data.scope)) throw invalidResponse();
  const scopes = [...new Set(data.scope.trim().split(/ +/).filter(Boolean))];
  const accessToken = data.access_token ?? '';
  const refreshToken = data.refresh_token ?? '';
  const needsTokens = requireRotation || scopes.includes(DIRECT_SCOPE) || scopes.includes('offline_access');
  const validExpiry = Number.isSafeInteger(data.expires_in) && data.expires_in > 0 && data.expires_in <= 86400;
  if ((accessToken !== '' && !visible(accessToken, MAX_CREDENTIAL)) || (refreshToken !== '' && !visible(refreshToken, MAX_CREDENTIAL))
    || (accessToken && (!validExpiry || !/^bearer$/i.test(data.token_type || '')))
    || (needsTokens && (!accessToken || !refreshToken))) throw invalidResponse();
  return { accessToken, refreshToken, scopes, expiresAt: validExpiry ? now + data.expires_in * 1000 : identityExpiry,
    earliestRefreshAt: timeValue(data.earliest_refresh_at) };
}

function jwtBytes(section) {
  const bytes = Buffer.from(section, 'base64url');
  if (bytes.toString('base64url') !== section) throw invalidIdentity();
  return bytes;
}

function readJwt(token) {
  try {
    if (!compactJwt(token)) throw invalidIdentity();
    const [head, body, sig] = token.split('.');
    const header = jsonRecord(jwtBytes(head));
    if (header.alg !== 'RS256' || !visible(header.kid, 256) || header.crit !== undefined) throw invalidIdentity();
    return { kid: header.kid, signed: Buffer.from(head + '.' + body, 'ascii'), body: jwtBytes(body), signature: jwtBytes(sig) };
  } catch { throw invalidIdentity(); }
}

function checkIdentity(jwt, matchingKeys, { clientId, nonce, subject, now }) {
  try {
    if (matchingKeys.length !== 1) throw invalidIdentity();
    const [jwk] = matchingKeys;
    if (jwk.kty !== 'RSA' || (jwk.use !== undefined && jwk.use !== 'sig')
      || (jwk.alg !== undefined && jwk.alg !== 'RS256')) throw invalidIdentity();
    const key = createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' });
    if (key.asymmetricKeyDetails.modulusLength < 2048 || !verify('RSA-SHA256', jwt.signed, key, jwt.signature)) throw invalidIdentity();
    const claims = jsonRecord(jwt.body);
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== ISSUER || !audience.includes(clientId) || audience.some(item => typeof item !== 'string')
      || ((audience.length > 1 || claims.azp !== undefined) && claims.azp !== clientId)
      || !Number.isSafeInteger(claims.exp * 1000) || !Number.isSafeInteger(claims.exp) || claims.exp <= Math.floor(now / 1000)
      || (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > Math.floor(now / 1000)))
      || !visible(claims.sub, 256) || (nonce !== undefined && claims.nonce !== nonce)
      || (subject !== undefined && claims.sub !== subject)) throw invalidIdentity();
    return { subject: claims.sub, email: claims.email_verified === false ? undefined : publicEmail(claims.email), expiresAt: claims.exp * 1000 };
  } catch { throw invalidIdentity(); }
}

function publicModels(data) {
  if (!Array.isArray(data.models) || data.models.length > 1024) throw invalidResponse();
  const unique = new Map();
  for (const model of data.models) {
    const id = model?.slug;
    if (model?.visibility !== 'list' || !visible(id, 128) || !/^[A-Za-z0-9._:/-]+$/.test(id) || unique.has(id)) continue;
    const name = typeof model.display_name === 'string' ? model.display_name.trim() : '';
    unique.set(id, { id, displayName: name && name.length <= 160 && !/[\p{C}]/u.test(name) ? name : id });
  }
  return [...unique.values()];
}

function createChatGptWire({ fetchFn = global.fetch, now = Date.now } = {}) {
  async function request(url, init, signal, { limit = MAX_AUTH_BODY, empty = false } = {}) {
    if (signal?.aborted) throw cancelled();
    const timer = AbortSignal.timeout(REQUEST_TIMEOUT);
    const requestSignal = signal ? AbortSignal.any([signal, timer]) : timer;
    let response, raw;
    try {
      response = await fetchFn(url, { ...init, signal: requestSignal, redirect: 'manual' });
      if (signal?.aborted) { cancelBody(response); throw cancelled(); }
      if (response.redirected || (response.url && response.url !== url) || (response.status >= 300 && response.status < 400)) {
        cancelBody(response);
        throw invalidResponse();
      }
      if (empty && response.status === 200) { cancelBody(response); return; }
      raw = await readBounded(response, limit);
    } catch (error) {
      if (signal?.aborted) throw cancelled();
      if (error?.code === 'AI_TOOLS_CHATGPT_RESPONSE') throw error;
      throw networkFailure();
    }
    if (signal?.aborted) throw cancelled();
    if (response.status !== 200) {
      let data;
      try { data = jsonRecord(raw); } catch { /* Admission responses need not be JSON. */ }
      throw httpFailure(response.status, data, url === TOKEN);
    }
    return jsonRecord(raw);
  }

  const post = (url, fields, signal, options) => request(url, { method: 'POST', headers: {
    'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json'
  }, body: new URLSearchParams(fields) }, signal, options);

  async function readKeys(signal) {
    const data = await request(JWKS, { method: 'GET', headers: { Accept: 'application/json' } }, signal);
    if (!Array.isArray(data.keys) || !data.keys.length || data.keys.length > 64) throw invalidIdentity();
    return data.keys.filter(record);
  }

  async function verifyIdentity(idToken, keys, params, signal) {
    const jwt = readJwt(idToken);
    let matchingKeys = keys.filter(key => key.kid === jwt.kid);
    if (!matchingKeys.length) matchingKeys = (await readKeys(signal)).filter(key => key.kid === jwt.kid);
    return checkIdentity(jwt, matchingKeys, { ...params, now: now() });
  }

  async function exchange({ clientId, code, verifier, redirectUri, nonce, signal } = {}) {
    if (!oauthId(clientId) || !visible(code, 4096) || typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !proof(nonce)) throw invalidInput();
    const redirect = loopbackRedirect(redirectUri);
    const keys = await readKeys(signal);
    const data = await post(TOKEN, { grant_type: 'authorization_code', client_id: clientId, code,
      code_verifier: verifier, redirect_uri: redirect, resource: RESOURCE }, signal);
    const identity = await verifyIdentity(data.id_token, keys, { clientId, nonce }, signal);
    return { subject: identity.subject, email: identity.email, idToken: data.id_token,
      ...credentialValues(data, now(), { identityExpiry: identity.expiresAt }) };
  }

  async function refresh({ clientId, refreshToken, subject, signal } = {}) {
    if (!oauthId(clientId) || !visible(refreshToken, MAX_CREDENTIAL) || !visible(subject, 256)) throw invalidInput();
    // Read the verification keys before sending a request that can rotate the refresh grant.
    const keys = await readKeys(signal);
    const data = await post(TOKEN, { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken, resource: RESOURCE }, signal);
    if (data.id_token !== undefined) await verifyIdentity(data.id_token, keys, { clientId, subject }, signal);
    return { ...credentialValues(data, now(), { requireRotation: true }),
      ...(data.id_token !== undefined && { idToken: data.id_token }) };
  }

  async function revoke({ clientId, refreshToken, signal } = {}) {
    if (!oauthId(clientId) || !visible(refreshToken, MAX_CREDENTIAL)) throw invalidInput();
    await post(REVOKE, { token: refreshToken, token_type_hint: 'refresh_token', client_id: clientId }, signal, { empty: true });
  }

  async function models({ accessToken, signal } = {}) {
    if (!visible(accessToken, MAX_CREDENTIAL)) throw invalidInput();
    const data = await request(MODELS, { method: 'GET', headers: { Accept: 'application/json', Authorization: 'Bearer ' + accessToken } },
      signal, { limit: MAX_MODELS_BODY });
    return publicModels(data);
  }

  return { authorizeUrl, exchange, refresh, revoke, models };
}

module.exports = { createChatGptWire, publicWireError };
