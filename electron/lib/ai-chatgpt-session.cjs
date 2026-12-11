const http = require('node:http');
const path = require('node:path');
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { atomicReplace, readSafe, fail } = require('./ai-tools-file-safety.cjs');
const { createChatGptWire, publicWireError } = require('./ai-chatgpt-wire.cjs');
const { tr } = require('./localization.cjs');

const FILE_NAME = 'chatgpt-sessions.v1.enc';
const FILE_LIMIT = 512 * 1024;
const PROFILE_LIMIT = 20;
const CALLBACK_PATH = '/auth/callback';
const REFRESH_TTL = 30 * 24 * 60 * 60 * 1000;
const REFRESH_MARGIN = 30000;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const tokenText = value => typeof value === 'string' && value.length <= 32768 && /^[\x21-\x7e]*$/.test(value);
const identityText = value => typeof value === 'string' && value.length <= 512 && value.trim() === value
  && !/[\x00-\x1f\x7f]/.test(value);
const issuedClient = value => typeof value === 'string' && /^[a-z0-9._~-]{1,256}$/i.test(value) && value !== 'dynamic_agent_client';
const expiry = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000;
const sharing = tokens => Boolean(tokens?.scopes.includes('chatgpt.tokens.use.direct') && tokens.scopes.includes('resource.invoke'));
const storageError = () => fail('AI_TOOLS_CHATGPT_STORAGE', tr('本机安全加密不可用，无法保存 ChatGPT 授权。'));
const authError = () => fail('AI_TOOLS_CHATGPT_AUTH', tr('ChatGPT 授权未完成，请重新发起授权。'));
const browserError = () => fail('AI_TOOLS_CHATGPT_BROWSER', tr('无法打开 ChatGPT 授权页面，请检查默认浏览器设置。'));
const callbackTimeout = () => fail('AI_TOOLS_CHATGPT_CALLBACK_TIMEOUT', tr('等待 ChatGPT 授权回调超时，请重新发起授权。'));
const missingProfile = () => fail('AI_TOOLS_CHATGPT_PROFILE_MISSING', tr('找不到此 ChatGPT 账户，请刷新后重试。'));
const needsSignIn = () => fail('AI_TOOLS_CHATGPT_REAUTH_REQUIRED', tr('ChatGPT 授权已失效，请重新登录。'));
const needsSharing = () => fail('AI_TOOLS_CHATGPT_SHARING_REQUIRED', tr('请先为此账户启用 ChatGPT 套餐用量。'));
const busy = () => fail('AI_TOOLS_CHATGPT_BUSY', tr('ChatGPT 账户操作正在进行，请稍后重试。'));
const cancelled = () => fail('AI_TOOLS_CANCELLED', tr('授权操作已取消。'));

function validTokens(tokens) {
  return tokens && tokenText(tokens.accessToken) && tokenText(tokens.refreshToken) && tokenText(tokens.idToken)
    && Array.isArray(tokens.scopes) && tokens.scopes.length <= 64
    && tokens.scopes.every(scope => typeof scope === 'string' && /^[\x21-\x7e]{1,128}$/.test(scope))
    && expiry(tokens.expiresAt) && (tokens.earliestRefreshAt === null || expiry(tokens.earliestRefreshAt))
    && (tokens.refreshToken ? expiry(tokens.refreshExpiresAt) : tokens.refreshExpiresAt === null)
    && (!sharing(tokens) || Boolean(tokens.accessToken && tokens.refreshToken));
}

function validState(state) {
  if (state?.version !== 1 || typeof state.hostId !== 'string' || !UUID.test(state.hostId)
    || !Array.isArray(state.profiles) || state.profiles.length > PROFILE_LIMIT) return false;
  const ids = new Set();
  const clients = new Set();
  for (const row of state.profiles) {
    if (!row || typeof row.id !== 'string' || !UUID.test(row.id) || ids.has(row.id)
      || !issuedClient(row.clientId) || clients.has(row.clientId)
      || !identityText(row.subject) || !row.subject || !identityText(row.email)
      || typeof row.revision !== 'string' || !UUID.test(row.revision)
      || row.tokens !== null && !validTokens(row.tokens)) return false;
    ids.add(row.id);
    clients.add(row.clientId);
  }
  return true;
}

function sameState(value, expected) {
  if (typeof value !== 'string') return false;
  const candidate = Buffer.from(value);
  const original = Buffer.from(expected);
  return candidate.length === original.length && timingSafeEqual(candidate, original);
}

function waitForBrowser({ state, clientId, signal, timeoutMs, authorizeUrl, openBrowser }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let redirectUri;
    let authority;
    let timer;

    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      server.close();
      server.closeIdleConnections?.();
      if (error) reject(error); else resolve(value);
    }

    const abort = () => finish(cancelled());
    const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 }, (request, response) => {
      const reply = status => {
        response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'", Connection: 'close' });
        response.end(status === 200 ? tr('已收到授权结果，请返回应用。') : '');
      };
      if (settled || !redirectUri || request.method !== 'GET' || request.socket.remoteAddress !== '127.0.0.1'
        || request.headers.host !== authority || typeof request.url !== 'string'
        || !request.url.startsWith(CALLBACK_PATH + '?') || request.url.length > 8192) { reply(404); return; }
      const params = new URL(request.url, redirectUri).searchParams;
      const stateValues = params.getAll('state');
      if (stateValues.length !== 1 || !sameState(stateValues[0], state)) { reply(400); return; }

      const errorValues = params.getAll('error');
      const codes = params.getAll('code');
      const clientValues = params.getAll('client_id');
      if (errorValues.length) {
        reply(200);
        finish(errorValues.length === 1 && errorValues[0] === 'access_denied' && !codes.length ? cancelled() : authError());
        return;
      }
      const issued = clientValues[0] ?? clientId;
      if (codes.length !== 1 || !tokenText(codes[0]) || !codes[0] || clientValues.length > 1
        || !issuedClient(issued) || clientId && issued !== clientId) { reply(400); finish(authError()); return; }
      reply(200);
      finish(null, { code: codes[0], clientId: issued, redirectUri });
    });

    server.on('error', () => finish(authError()));
    timer = setTimeout(() => finish(callbackTimeout()), timeoutMs);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) { abort(); return; }
    server.listen(0, '127.0.0.1', () => {
      // Cancellation can happen while the socket is binding.
      if (settled) { server.close(); return; }
      authority = '127.0.0.1:' + server.address().port;
      redirectUri = 'http://' + authority + CALLBACK_PATH;
      Promise.resolve().then(async () => {
        if (settled) return;
        const url = new URL(authorizeUrl(redirectUri));
        if (url.origin !== 'https://auth.openai.com' || url.pathname !== '/api/accounts/authorize'
          || url.username || url.password || url.hash) throw authError();
        try { await openBrowser(url.href); }
        catch { throw browserError(); }
      }).catch(error => finish(error?.code === 'AI_TOOLS_CHATGPT_BROWSER' ? browserError() : publicWireError(error) ?? authError()));
    });
  });
}

function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const abort = () => reject(cancelled());
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function createChatGptSession({
  directory, canEncrypt = () => false, encrypt, decrypt, openBrowser,
  wire = createChatGptWire(), now = Date.now, timeoutMs = 5 * 60 * 1000,
} = {}) {
  const file = path.join(directory, FILE_NAME);
  const refreshes = new Map();
  const signingOut = new Set();
  let pending;

  function read() {
    try {
      if (canEncrypt() !== true || typeof encrypt !== 'function' || typeof decrypt !== 'function') throw storageError();
      const source = readSafe(file, undefined, FILE_LIMIT);
      if (!source.exists) return { hash: null, state: { version: 1, hostId: null, profiles: [] } };
      const plaintext = decrypt(source.bytes);
      if (typeof plaintext !== 'string' || Buffer.byteLength(plaintext) > FILE_LIMIT) throw storageError();
      const state = JSON.parse(plaintext);
      if (!validState(state)) throw storageError();
      return { hash: source.hash, state };
    } catch { throw storageError(); }
  }

  function persist(state, hash) {
    try {
      if (!validState(state) || canEncrypt() !== true) throw storageError();
      const plaintext = JSON.stringify(state);
      if (Buffer.byteLength(plaintext) > FILE_LIMIT) throw storageError();
      const bytes = encrypt(plaintext);
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > FILE_LIMIT) throw storageError();
      atomicReplace(file, bytes, hash, undefined, FILE_LIMIT);
    } catch { throw storageError(); }
  }

  function connected(tokens) {
    return Boolean(tokens && (tokens.expiresAt > now() || tokens.refreshToken && tokens.refreshExpiresAt > now()));
  }

  function metadata(row) {
    const active = !signingOut.has(row.id) && connected(row.tokens);
    return { id: row.id, email: row.email, sharing: active && sharing(row.tokens), connected: active };
  }

  function snapshot() {
    try { return { profiles: read().state.profiles.map(metadata), pending: Boolean(pending), storageAvailable: true }; }
    catch { return { profiles: [], pending: Boolean(pending), storageAvailable: false }; }
  }

  function getProfile(id) {
    const { profiles } = read().state;
    const row = profiles.find(item => item.id === id);
    if (!row) return null;
    const profile = { ...metadata(row), revision: row.revision };
    if (row.email) {
      const group = profiles.filter(item => item.email.toLowerCase() === row.email.toLowerCase());
      if (group.length > 1) profile.registrationNumber = group.indexOf(row) + 1;
    }
    return profile;
  }

  function updateProfile(state, hash, profile) {
    const exists = state.profiles.some(row => row.id === profile.id);
    persist({ ...state, profiles: exists ? state.profiles.map(row => row.id === profile.id ? profile : row) : [...state.profiles, profile] }, hash);
  }

  function tokenRecord(value, previousIdToken = '') {
    if (!value || typeof value !== 'object') throw authError();
    const { accessToken = '', refreshToken = '', idToken = previousIdToken, scopes, expiresAt, earliestRefreshAt = null } = value;
    const record = { accessToken, refreshToken, idToken, scopes, expiresAt, earliestRefreshAt,
      refreshExpiresAt: refreshToken ? now() + REFRESH_TTL : null };
    if (!record.idToken || !validTokens(record)) throw authError();
    return record;
  }

  async function signIn({ profileId, addAccount = false, signal } = {}) {
    if (signal?.aborted) throw cancelled();
    if (pending || signingOut.has(profileId) || !profileId && signingOut.size) throw busy();
    if (typeof addAccount !== 'boolean' || addAccount && profileId !== undefined) throw authError();
    const { state, hash } = read();
    // A repeated first-login action must never create another client registration.
    if (profileId === undefined && !addAccount && state.profiles.length) return snapshot();
    const previous = profileId === undefined ? null : state.profiles.find(row => row.id === profileId);
    if (profileId !== undefined && !previous) throw missingProfile();
    if (!previous && state.profiles.length >= PROFILE_LIMIT) throw authError();
    if (!state.hostId) {
      state.hostId = randomUUID();
      persist(state, hash);
    }

    const job = { profileId, abort: new AbortController() };
    pending = job;
    const abort = () => job.abort.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();

    const stateNonce = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    let authorizedProfileId;

    try {
      const callback = await waitForBrowser({ state: stateNonce, clientId: previous?.clientId, signal: job.abort.signal,
        timeoutMs, openBrowser,
        authorizeUrl: redirectUri => wire.authorizeUrl({ hostId: 'urn:uuid:' + state.hostId, redirectUri, state: stateNonce, nonce, challenge,
          clientId: previous?.clientId, idTokenHint: previous?.tokens?.idToken, email: previous?.email }),
      });
      if (pending !== job || job.abort.signal.aborted) throw cancelled();
      const result = await wire.exchange({ ...callback, verifier, nonce, signal: job.abort.signal });
      if (pending !== job || job.abort.signal.aborted) throw cancelled();

      const current = read();
      const matched = current.state.profiles.find(row => row.clientId === callback.clientId);
      const before = state.profiles.find(row => row.clientId === callback.clientId);
      if (!identityText(result?.subject) || !result.subject || !identityText(result.email ?? '')
        || before && !matched
        || matched && (matched.subject !== result.subject || matched.revision !== before?.revision)
        || previous && (matched?.id !== previous.id || matched.revision !== previous.revision)
        || current.state.hostId !== state.hostId
        || matched && signingOut.has(matched.id)) throw authError();
      authorizedProfileId = matched?.id ?? randomUUID();
      updateProfile(current.state, current.hash, { id: authorizedProfileId, revision: randomUUID(),
        clientId: callback.clientId, subject: result.subject, email: result.email ?? matched?.email ?? '',
        tokens: tokenRecord(result) });
    } catch (error) {
      if (job.abort.signal.aborted || error?.code === 'AI_TOOLS_CANCELLED') throw cancelled();
      if (error?.code === 'AI_TOOLS_CHATGPT_STORAGE') throw storageError();
      if (error?.code === 'AI_TOOLS_CHATGPT_BROWSER') throw browserError();
      if (error?.code === 'AI_TOOLS_CHATGPT_CALLBACK_TIMEOUT') throw callbackTimeout();
      throw publicWireError(error) ?? authError();
    } finally {
      if (pending === job) pending = undefined;
      signal?.removeEventListener('abort', abort);
    }
    return { ...snapshot(), authorizedProfileId };
  }

  function cancel() {
    const job = pending;
    pending = undefined;
    job?.abort.abort();
    return snapshot();
  }

  function usableProfile(profileId, revision) {
    const row = read().state.profiles.find(item => item.id === profileId);
    if (!row) throw missingProfile();
    if (signingOut.has(profileId) || revision !== undefined && revision !== row.revision || !connected(row.tokens)) throw needsSignIn();
    if (!sharing(row.tokens)) throw needsSharing();
    return row;
  }

  async function renew(prior) {
    let result;
    try {
      result = await wire.refresh({ clientId: prior.clientId, refreshToken: prior.tokens.refreshToken, subject: prior.subject });
    } catch (error) {
      if (error?.code === 'AI_TOOLS_CHATGPT_INVALID_GRANT') {
        const { state, hash } = read();
        const row = state.profiles.find(item => item.id === prior.id && item.revision === prior.revision);
        if (row?.tokens?.refreshToken === prior.tokens.refreshToken) updateProfile(state, hash, { ...row, revision: randomUUID(), tokens: null });
        throw needsSignIn();
      }
      throw publicWireError(error) ?? publicWireError({ code: 'AI_TOOLS_CHATGPT_RESPONSE' });
    }
    const { state, hash } = read();
    const row = state.profiles.find(item => item.id === prior.id && item.revision === prior.revision);
    if (!row || row.tokens?.refreshToken !== prior.tokens.refreshToken) throw needsSignIn();
    updateProfile(state, hash, { ...row, tokens: tokenRecord(result, row.tokens.idToken) });
  }

  async function getAccessToken({ profileId, revision, signal } = {}) {
    if (signal?.aborted) throw cancelled();
    const row = usableProfile(profileId, revision);
    const tokens = row.tokens;
    const instant = now();
    if (tokens.expiresAt > instant + REFRESH_MARGIN) return tokens.accessToken;
    const canRefresh = tokens.refreshToken && tokens.refreshExpiresAt > instant
      && (tokens.earliestRefreshAt === null || tokens.earliestRefreshAt <= instant);
    if (!canRefresh) {
      if (tokens.expiresAt > instant) return tokens.accessToken;
      throw needsSignIn();
    }

    let flight = refreshes.get(row.id);
    if (!flight) {
      flight = renew(row).finally(() => { if (refreshes.get(row.id) === flight) refreshes.delete(row.id); });
      refreshes.set(row.id, flight);
    }
    await waitWithSignal(flight, signal);
    if (signal?.aborted) throw cancelled();
    const current = usableProfile(profileId, row.revision);
    if (current.tokens.expiresAt <= now()) throw needsSignIn();
    return current.tokens.accessToken;
  }

  async function models({ profileId, signal } = {}) {
    const row = usableProfile(profileId);
    const accessToken = await getAccessToken({ profileId, revision: row.revision, signal });
    let result;
    try { result = await wire.models({ accessToken, signal }); }
    catch (error) {
      if (signal?.aborted) throw cancelled();
      throw publicWireError(error) ?? publicWireError({ code: 'AI_TOOLS_CHATGPT_RESPONSE' });
    }
    if (signal?.aborted) throw cancelled();
    usableProfile(profileId, row.revision);
    return result;
  }

  async function signOut({ profileId, signal, commitRemoval } = {}) {
    if (signal?.aborted) throw cancelled();
    if (signingOut.has(profileId) || commitRemoval && pending) throw busy();
    const previous = read().state.profiles.find(row => row.id === profileId);
    if (!previous) throw missingProfile();
    if (pending?.profileId === profileId) cancel();
    signingOut.add(profileId);
    let revoked = true;
    try {
      await refreshes.get(profileId)?.catch(() => {});
      if (signal?.aborted) throw cancelled();
      const { state, hash } = read();
      const row = state.profiles.find(item => item.id === profileId);
      if (!row) throw missingProfile();
      if (commitRemoval) {
        if (row.revision !== previous.revision) throw needsSignIn();
        commitRemoval(() => persist({ ...state, profiles: state.profiles.filter(item => item.id !== profileId) }, hash));
      } else if (row.tokens) {
        updateProfile(state, hash, { ...row, revision: randomUUID(), tokens: null });
      }
      if (row.tokens?.refreshToken) {
        try { revoked = await wire.revoke({ clientId: row.clientId, refreshToken: row.tokens.refreshToken, signal }) !== false; }
        catch { revoked = false; }
      }
    } finally { signingOut.delete(profileId); }
    return { ...snapshot(), revoked };
  }

  return { snapshot, signIn, cancel, signOut, getProfile, models, getAccessToken };
}

module.exports = { createChatGptSession };
