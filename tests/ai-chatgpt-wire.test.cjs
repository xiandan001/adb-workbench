const assert = require('node:assert/strict');
const { generateKeyPairSync, sign } = require('node:crypto');
const test = require('node:test');
const { createChatGptWire } = require('../electron/lib/ai-chatgpt-wire.cjs');

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const authorize = issuer + '/api/accounts/authorize';
const jwks = issuer + '/.well-known/jwks.json';
const tokenEndpoint = issuer + '/api/accounts/oauth/token';
const revocation = issuer + '/api/accounts/oauth/revoke';
const models = resource + '/models';
const now = Date.UTC(2026, 11, 10, 9);
const state = 'a'.repeat(43);
const nonce = 'b'.repeat(43);
const challenge = 'c'.repeat(43);
const verifier = 'd'.repeat(43);
const redirectUri = 'http://127.0.0.1:42721/auth/callback';
const hostId = 'urn:uuid:13a0f8b0-67b5-463a-97cc-87a30f34487d';
const clientId = 'oaiapp_fixture';
const subject = 'fixture-subject';
const email = 'fixture@example.test';
const scopes = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'fixture-key', use: 'sig', alg: 'RS256' };

function idToken(claimOverrides = {}, headerOverrides = {}) {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', kid: jwk.kid, ...headerOverrides })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ iss: issuer, aud: clientId, sub: subject, nonce, email,
    email_verified: true, exp: now / 1000 + 3600, ...claimOverrides })).toString('base64url');
  const packet = head + '.' + body;
  return packet + '.' + sign('RSA-SHA256', Buffer.from(packet), keys.privateKey).toString('base64url');
}

function tokens(overrides = {}) {
  return { token_type: 'Bearer', access_token: 'fixture-access', refresh_token: 'fixture-refresh',
    expires_in: 3600, scope: scopes, id_token: idToken(), ...overrides };
}

function fixture(routes) {
  const calls = [];
  const wire = createChatGptWire({ now: () => now, fetchFn: async (url, options) => {
    calls.push({ url, options });
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    if (url === jwks) return Response.json({ keys: [jwk] });
    assert.ok(Object.hasOwn(routes, url), 'Unexpected transport destination');
    return routes[url](options);
  } });
  return { calls, wire };
}

const attempt = { clientId, code: 'fixture+authorization/code', verifier, redirectUri, nonce };
const refresh = { clientId, refreshToken: 'fixture-old-refresh', subject };

test('new sign-in binds PKCE and loopback callback; reauthorization uses the same app registration', () => {
  const { wire } = fixture({});
  const parameters = { hostId, redirectUri, state, nonce, challenge };
  const created = new URL(wire.authorizeUrl(parameters));
  assert.equal(created.origin + created.pathname, authorize);
  assert.deepEqual(Object.fromEntries(created.searchParams), {
    client_id: 'dynamic_agent_client', agent_name_hint: '卓控台', ext_agent_host_id: hostId,
    response_type: 'code', redirect_uri: redirectUri, scope: scopes, resource, state, nonce,
    code_challenge_method: 'S256', code_challenge: challenge
  });
  const picked = new URL(wire.authorizeUrl({ ...parameters, clientId, idTokenHint: idToken(), email }));
  assert.equal(picked.searchParams.get('client_id'), clientId);
  assert.equal(picked.searchParams.get('login_hint'), email);
  assert.equal(picked.searchParams.get('id_token_hint'), idToken());
  assert.equal(picked.searchParams.has('agent_name_hint'), false);
  assert.throws(() => wire.authorizeUrl({ ...parameters, redirectUri: 'http://localhost:42721/auth/callback' }), { code: 'AI_TOOLS_CHATGPT_INPUT' });
  assert.throws(() => wire.authorizeUrl({ ...parameters, redirectUri: redirectUri + '?returnTo=remote' }), { code: 'AI_TOOLS_CHATGPT_INPUT' });
  assert.throws(() => wire.authorizeUrl({ ...parameters, clientId: 'dynamic_agent_client' }), { code: 'AI_TOOLS_CHATGPT_INPUT' });
});

test('code exchange uses the issued client, exact callback, and validates the OIDC signature and claims', async () => {
  const issued = tokens({ earliest_refresh_at: now / 1000 + 60 });
  const { wire, calls } = fixture({ [tokenEndpoint]: () => Response.json(issued) });
  assert.deepEqual(await wire.exchange(attempt), { subject, email, idToken: issued.id_token,
    accessToken: 'fixture-access', refreshToken: 'fixture-refresh', scopes: scopes.split(' '),
    expiresAt: now + 3600000, earliestRefreshAt: now + 60000 });
  assert.deepEqual(calls.map(call => call.url), [jwks, tokenEndpoint]);
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[1].options.method, 'POST');
  assert.deepEqual(Object.fromEntries(calls[1].options.body), { grant_type: 'authorization_code',
    client_id: clientId, code: attempt.code, code_verifier: verifier, redirect_uri: redirectUri, resource });
});

test('valid identity without plan consent is preserved without manufacturing access or refresh tokens', async () => {
  const { wire } = fixture({ [tokenEndpoint]: () => Response.json({ scope: 'openid profile email', id_token: idToken({ email_verified: false }) }) });
  const value = await wire.exchange(attempt);
  assert.equal(value.subject, subject);
  assert.equal(value.email, undefined);
  assert.equal(value.accessToken, '');
  assert.equal(value.refreshToken, '');
  assert.equal(value.expiresAt, now + 3600000);
  assert.equal(value.scopes.includes('chatgpt.tokens.use.direct'), false);
});

test('exchange rejects invalid issuer, audience, expiry, nonce, signing algorithm and signature', async () => {
  const signed = idToken().split('.');
  const changed = signed[0] + '.' + Buffer.from(JSON.stringify({ iss: issuer, aud: clientId, sub: 'tampered',
    nonce, exp: now / 1000 + 3600 })).toString('base64url') + '.' + signed[2];
  for (const jwt of [idToken({ iss: 'https://issuer.example.test', sub: 'remote diagnostic' }), idToken({ aud: 'other' }),
    idToken({ exp: now / 1000 }), idToken({ nonce: 'mismatch' }), idToken({}, { alg: 'none' }), changed]) {
    const { wire } = fixture({ [tokenEndpoint]: () => Response.json(tokens({ id_token: jwt })) });
    await assert.rejects(wire.exchange(attempt), error => error.code === 'AI_TOOLS_CHATGPT_IDENTITY'
      && !error.message.includes('remote diagnostic'));
  }
});

test('refresh forbids identity substitution, supports omitted ID token and uses replacement credentials', async () => {
  const replacement = tokens({ access_token: 'fixture-new-access', refresh_token: 'fixture-new-refresh',
    earliest_refresh_at: new Date(now + 30000).toISOString(), id_token: undefined });
  const { wire, calls } = fixture({ [tokenEndpoint]: () => Response.json(replacement) });
  assert.deepEqual(await wire.refresh(refresh), { accessToken: 'fixture-new-access', refreshToken: 'fixture-new-refresh',
    scopes: scopes.split(' '), expiresAt: now + 3600000, earliestRefreshAt: now + 30000 });
  assert.deepEqual(Object.fromEntries(calls[1].options.body), {
    grant_type: 'refresh_token', client_id: clientId, refresh_token: 'fixture-old-refresh', resource
  });
  const refreshedId = idToken({ nonce: undefined });
  const same = fixture({ [tokenEndpoint]: () => Response.json({ ...replacement, id_token: refreshedId }) });
  assert.equal((await same.wire.refresh(refresh)).idToken, refreshedId);
  const other = fixture({ [tokenEndpoint]: () => Response.json({ ...replacement, id_token: idToken({ sub: 'another-user' }) }) });
  await assert.rejects(other.wire.refresh(refresh), { code: 'AI_TOOLS_CHATGPT_IDENTITY' });
});

test('terminal grants and transient failures are distinguished without exposing provider content', async () => {
  for (const [status, kind] of [[401, 'REAUTH_REQUIRED'], [403, 'DENIED'], [429, 'RATE_LIMIT'], [503, 'NETWORK']]) {
    const { wire, calls } = fixture({ [models]: () => new Response('private response', { status }) });
    await assert.rejects(wire.models({ accessToken: 'fixture' }), error =>
      error.code === 'AI_TOOLS_CHATGPT_' + kind && !error.message.includes('private response'));
    assert.equal(calls.length, 1);
  }
  for (const [status, code] of [[400, 'AI_TOOLS_CHATGPT_INVALID_GRANT'], [503, 'AI_TOOLS_CHATGPT_NETWORK'], [429, 'AI_TOOLS_CHATGPT_RATE_LIMIT']]) {
    const { wire } = fixture({ [tokenEndpoint]: () => Response.json({ error: 'invalid_grant', error_description: 'private raw error' }, { status }) });
    await assert.rejects(wire.refresh(refresh), error => error.code === code && !error.message.includes('private raw error'));
  }
  const interrupted = fixture({ [tokenEndpoint]: () => { throw Error('private proxy detail'); } });
  await assert.rejects(interrupted.wire.refresh(refresh), error => error.code === 'AI_TOOLS_CHATGPT_NETWORK' && !error.message.includes('private proxy detail'));
});

test('revocation sends only app-owned grant to the pinned endpoint; redirects are rejected', async () => {
  const { wire, calls } = fixture({ [revocation]: () => new Response(null, { status: 200 }) });
  await wire.revoke(refresh);
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.fromEntries(calls[0].options.body), { client_id: clientId, token_type_hint: 'refresh_token', token: refresh.refreshToken });
  const redirected = fixture({ [revocation]: () => new Response(null, { status: 302, headers: { Location: 'https://other.example.test' } }) });
  await assert.rejects(redirected.wire.revoke(refresh), { code: 'AI_TOOLS_CHATGPT_RESPONSE' });
  assert.equal(redirected.calls.length, 1);
});

test('model catalogue uses the OAuth response shape and exposes only listed models in server order', async () => {
  const { wire, calls } = fixture({ [models]: () => Response.json({ models: [
    { slug: 'hidden', display_name: 'Hidden', visibility: 'hidden' },
    { slug: 'gpt-fixture-2', display_name: 'Fixture 2', visibility: 'list', unsupportedField: 'discarded' },
    { slug: 'bad model', display_name: 'Ignore', visibility: 'list' },
    { slug: 'gpt-fixture-1', display_name: '\u202e spoof', visibility: 'list' },
    { slug: 'gpt-fixture-2', display_name: 'Duplicate', visibility: 'list' }
  ] }) });
  assert.deepEqual(await wire.models({ accessToken: 'fixture-access' }),
    [{ id: 'gpt-fixture-2', displayName: 'Fixture 2' }, { id: 'gpt-fixture-1', displayName: 'gpt-fixture-1' }]);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer fixture-access');
  const apiKeyShape = fixture({ [models]: () => Response.json({ data: [{ id: 'incorrect-route' }] }) });
  await assert.rejects(apiKeyShape.wire.models({ accessToken: 'fixture-access' }), { code: 'AI_TOOLS_CHATGPT_RESPONSE' });
});

test('malformed and oversized responses and cancelled operations cannot make further requests', async () => {
  const cancelled = fixture({});
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(cancelled.wire.exchange({ ...attempt, signal: abort.signal }), { code: 'AI_TOOLS_CHATGPT_CANCELLED' });
  assert.equal(cancelled.calls.length, 0);
  for (const body of [' '.repeat(65 * 1024), '{', '\x00']) {
    const invalid = fixture({ [tokenEndpoint]: () => new Response(body) });
    await assert.rejects(invalid.wire.exchange(attempt), { code: 'AI_TOOLS_CHATGPT_RESPONSE' });
  }
});
