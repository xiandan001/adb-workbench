const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const { createChatGptSession } = require('../electron/lib/ai-chatgpt-session.cjs');
const { createChatGptCommands } = require('../electron/lib/ai-chatgpt-commands.cjs');
const { createAppModelSelection } = require('../electron/lib/ai-app-selection.cjs');
const { createChatGptWire } = require('../electron/lib/ai-chatgpt-wire.cjs');

const usageScopes = ['openid', 'profile', 'email', 'offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct'];
const minute = 60000;

function deferred() {
  let resolve;
  const promise = new Promise(complete => { resolve = complete; });
  return { promise, resolve };
}

function callback(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: options.method || 'GET', headers: options.headers }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on('error', reject);
    req.setTimeout(1000, () => req.destroy(new Error('Loopback test timed out')));
    req.end();
  });
}

function callbackUrl(authorization, values = {}) {
  const url = new URL(authorization.searchParams.get('redirect_uri'));
  url.searchParams.set('state', authorization.searchParams.get('state'));
  url.searchParams.set('code', 'fixture-authorization-code');
  url.searchParams.set('client_id', authorization.searchParams.get('client_id') || 'issued-client-1');
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  return url;
}

function fixture(t, settings = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'awb-siwc-'));
  const key = randomBytes(32);
  const records = { authorizations: [], exchanges: [], refreshes: [], revocations: [], models: [] };
  const secret = 'fixture-access-do-not-publish';
  let clock = 1790000000000;
  const grant = overrides => ({ subject: 'subject-one', email: 'owner@example.test', accessToken: secret,
    refreshToken: 'fixture-refresh-do-not-publish', idToken: 'fixture-id-do-not-publish', scopes: usageScopes,
    expiresAt: clock + 60 * minute, earliestRefreshAt: clock, ...overrides });
  const wire = {
    authorizeUrl(params) {
      records.authorizations.push(params);
      const url = new URL('https://auth.openai.com/api/accounts/authorize');
      for (const [key, value] of Object.entries({ redirect_uri: params.redirectUri, state: params.state,
        nonce: params.nonce, code_challenge: params.challenge, client_id: params.clientId })) {
        if (value !== undefined) url.searchParams.set(key, value);
      }
      return url;
    },
    async exchange(params) {
      records.exchanges.push(params);
      return grant();
    },
    async refresh(params) {
      records.refreshes.push(params);
      return grant({ accessToken: 'fixture-renewed-access', refreshToken: 'fixture-renewed-refresh', idToken: undefined });
    },
    async revoke(params) {
      records.revocations.push(params);
      return true;
    },
    async models(params) {
      records.models.push(params);
      return [{ id: 'fixture-model', displayName: 'Fixture Model' }];
    },
    ...settings.wire,
  };
  const opts = { directory, now: () => clock, timeoutMs: 1000, canEncrypt: () => true,
    encrypt(plaintext) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    },
    decrypt(bytes) {
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 });
      cipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8');
    },
    async openBrowser(href) {
      const auth = new URL(href);
      assert.equal(auth.origin, 'https://auth.openai.com');
      assert.equal(auth.pathname, '/api/accounts/authorize');
      assert.equal((await callback(callbackUrl(auth))).status, 200);
    },
    wire,
    ...settings.options,
  };
  const session = createChatGptSession(opts);
  t.after(() => { session.cancel(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { directory, session, records, opts, secret, grant, wire, advance: duration => { clock += duration; } };
}

function removalFixture(t, settings = {}) {
  const h = fixture(t, settings);
  const cleared = [];
  const appModel = createAppModelSelection({ directory: h.directory, chatGpt: h.session });
  const commands = createChatGptCommands({ session: h.session, appModel, clearLocalUsage: id => cleared.push(id) });
  const remove = (profileId, restoreBuiltin, signal) => commands.run('chatgpt_remove', { profileId, restoreBuiltin }, signal);
  const apply = profileId => appModel.applyChatGpt({ profileId, model: 'fixture-model' });
  return { ...h, appModel, commands, cleared, remove, apply };
}

test('removing a disconnected duplicate preserves the active same-email grant, selected model and installation', async t => {
  const h = removalFixture(t);
  const first = (await h.session.signIn()).authorizedProfileId;
  const other = createChatGptSession({ ...h.opts, openBrowser: href =>
    callback(callbackUrl(new URL(href), { client_id: 'issued-client-2' })) });
  const second = (await other.signIn({ addAccount: true })).authorizedProfileId;
  await h.apply(second);
  const selected = h.appModel.getTarget();
  await h.session.signOut({ profileId: first });
  const result = await h.remove(first, false);
  assert.equal(result.ok, true);
  assert.equal(result.revoked, true);
  assert.deepEqual(result.profiles.map(row => row.id), [second]);
  assert.deepEqual(h.cleared, [first]);
  assert.equal(h.records.revocations.length, 1);
  assert.equal(h.appModel.get().appModel.providerId, second);
  assert.equal(h.appModel.get().appModel.name, 'ChatGPT · o***r@example.test');
  selected.validate();
  assert.equal(await selected.getAccessToken(), h.secret);
  assert.equal(createChatGptSession(h.opts).getProfile(first), null);
  await assert.rejects(h.remove(first, false), { code: 'AI_TOOLS_CHATGPT_PROFILE_MISSING' });
  const removed = await h.remove(second, true);
  assert.deepEqual(removed.profiles, []);
  assert.equal(h.appModel.get().appModel, null);
  assert.equal(h.records.revocations[1].clientId, 'issued-client-2');
  assert.deepEqual(h.cleared, [first, second]);
  assert.throws(() => selected.validate(), { code: 'AI_TOOLS_APP_MODEL_CHANGED' });
  await assert.rejects(selected.getAccessToken(), { code: 'AI_TOOLS_CHATGPT_PROFILE_MISSING' });
  const reopened = createChatGptSession(h.opts);
  assert.deepEqual(reopened.snapshot().profiles, []);
  assert.notEqual((await reopened.signIn()).authorizedProfileId, first);
  assert.equal(h.records.authorizations.at(-1).hostId, h.records.authorizations[0].hostId);
});

test('removal checks confirmation and saved selection before writing, including an unavailable applied profile', async t => {
  const h = removalFixture(t);
  const profileId = (await h.session.signIn()).authorizedProfileId;
  for (const args of [{ profileId }, { profileId, restoreBuiltin: 1 }, { profileId, restoreBuiltin: false, email: 'other' },
    { profileId: '', restoreBuiltin: false }]) {
    await assert.rejects(h.commands.run('chatgpt_remove', args), { code: 'AI_TOOLS_INVALID_REQUEST' });
  }
  await assert.rejects(h.remove(profileId, true), { code: 'AI_TOOLS_APP_MODEL_CHANGED' });
  await h.apply(profileId);
  await assert.rejects(h.remove(profileId, false), { code: 'AI_TOOLS_APP_MODEL_CHANGED' });
  assert.deepEqual(h.cleared, []);
  assert.deepEqual(h.records.revocations, []);
  await h.session.signOut({ profileId });
  assert.equal(h.appModel.get().appModel.unavailable, true);
  await assert.rejects(h.remove(profileId, false), { code: 'AI_TOOLS_APP_MODEL_CHANGED' });
  await h.remove(profileId, true);
  assert.equal(h.appModel.get().appModel, null);
  assert.deepEqual(h.session.snapshot().profiles, []);
});

test('unconfirmed remote revocation still forgets the local profile and never clears a later model choice', async t => {
  const revoke = deferred(), entered = deferred();
  const h = removalFixture(t, { wire: { revoke: () => { entered.resolve(); return revoke.promise; } } });
  const profileId = (await h.session.signIn()).authorizedProfileId;
  await h.apply(profileId);
  const removing = h.remove(profileId, true);
  await entered.promise;
  assert.equal(h.session.getProfile(profileId), null);
  const other = { providerId: 'a1b2c3d4-1234-4abc-8def-123456789abc', model: 'next-model' };
  const modelFile = path.join(h.directory, 'app-model.v1.json');
  fs.writeFileSync(modelFile, JSON.stringify({ version: 1, selection: other }));
  revoke.resolve(false);
  assert.equal((await removing).revoked, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(modelFile)).selection, other);
  assert.deepEqual(h.cleared, [profileId]);
});

test('a failed encrypted deletion restores the selected model without revocation or deleting usage', async t => {
  const h = removalFixture(t);
  const profileId = (await h.session.signIn()).authorizedProfileId;
  await h.apply(profileId);
  const original = h.appModel.get();
  const session = createChatGptSession({ ...h.opts, encrypt() { throw new Error('fixture storage unavailable'); } });
  const appModel = createAppModelSelection({ directory: h.directory, chatGpt: session });
  const commands = createChatGptCommands({ session, appModel, clearLocalUsage: id => h.cleared.push(id) });
  await assert.rejects(commands.run('chatgpt_remove', { profileId, restoreBuiltin: true }), { code: 'AI_TOOLS_CHATGPT_STORAGE' });
  assert.deepEqual(h.appModel.get(), original);
  assert.equal(h.session.getProfile(profileId).connected, true);
  assert.deepEqual(h.records.revocations, []);
  assert.deepEqual(h.cleared, []);
});

test('removal cannot interrupt a pending authorization or commit after a cancellation', async t => {
  const h = removalFixture(t);
  const profileId = (await h.session.signIn()).authorizedProfileId;
  const attempt = h.session.signIn({ profileId });
  await assert.rejects(h.remove(profileId, false), { code: 'AI_TOOLS_CHATGPT_BUSY' });
  assert.equal((await attempt).authorizedProfileId, profileId);
  const abort = new AbortController();
  const removing = h.remove(profileId, false, abort.signal);
  abort.abort();
  await assert.rejects(removing, { code: 'AI_TOOLS_CANCELLED' });
  assert.equal(h.session.getProfile(profileId).connected, true);
  assert.deepEqual(h.records.revocations, []);
  assert.deepEqual(h.cleared, []);
});

test('removal waits for token rotation and declines concurrent changes to a reviewed selection', async t => {
  const waiting = deferred();
  const h = removalFixture(t, { wire: { async refresh() {
    await waiting.promise;
    return h.grant({ refreshToken: 'fixture-new-rotation' });
  } } });
  const profileId = (await h.session.signIn()).authorizedProfileId;
  await h.apply(profileId);
  h.advance(60 * minute);
  const renewing = h.session.getAccessToken({ profileId }).catch(error => error.code);
  const removing = h.remove(profileId, true);
  await assert.rejects(h.session.signIn({ profileId }), { code: 'AI_TOOLS_CHATGPT_BUSY' });
  h.appModel.restore();
  waiting.resolve();
  await assert.rejects(removing, { code: 'AI_TOOLS_APP_MODEL_CHANGED' });
  assert.equal(await renewing, 'AI_TOOLS_CHATGPT_REAUTH_REQUIRED');
  assert.deepEqual(h.records.revocations, []);
  assert.equal(h.session.getProfile(profileId).connected, true);
  assert.equal(h.appModel.get().appModel, null);
  await h.remove(profileId, false);
  assert.equal(h.records.revocations[0].refreshToken, 'fixture-new-rotation');
});

test('browser launch failure and missing callback have separate safe errors', async t => {
  const blocked = fixture(t, { options: { openBrowser: async () => { throw new Error('private browser failure'); } } });
  await assert.rejects(blocked.session.signIn(), error => error.code === 'AI_TOOLS_CHATGPT_BROWSER'
    && !error.message.includes('private browser failure'));
  assert.deepEqual(blocked.records.exchanges, []);

  const noCallback = fixture(t, { options: { timeoutMs: 30, openBrowser: async () => {} } });
  await assert.rejects(noCallback.session.signIn(), { code: 'AI_TOOLS_CHATGPT_CALLBACK_TIMEOUT' });
  assert.equal(noCallback.session.snapshot().pending, false);
  assert.deepEqual(noCallback.records.exchanges, []);
});

test('loopback OAuth creates a separate encrypted grant and preserves the installation host identity', async t => {
  const h = fixture(t);
  assert.deepEqual(h.session.snapshot(), { profiles: [], pending: false, storageAvailable: true });
  assert.deepEqual(fs.readdirSync(h.directory), []);
  const connected = await h.session.signIn();
  const [profile] = connected.profiles;
  assert.equal(connected.authorizedProfileId, profile.id);
  assert.deepEqual(profile, { id: profile.id, email: 'owner@example.test', sharing: true, connected: true });
  assert.deepEqual(await h.session.models({ profileId: profile.id }), [{ id: 'fixture-model', displayName: 'Fixture Model' }]);
  assert.equal(h.records.models[0].accessToken, h.secret);

  const [start] = h.records.authorizations;
  const [exchange] = h.records.exchanges;
  assert.match(start.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.equal(start.redirectUri, exchange.redirectUri);
  assert.equal(start.nonce, exchange.nonce);
  assert.equal(createHash('sha256').update(exchange.verifier).digest('base64url'), start.challenge);
  assert.equal(exchange.clientId, 'issued-client-1');
  const file = fs.readFileSync(path.join(h.directory, 'chatgpt-sessions.v1.enc'));
  for (const hidden of [h.secret, 'fixture-refresh-do-not-publish', 'owner@example.test', 'issued-client-1']) assert.equal(file.includes(hidden), false);

  const reopened = createChatGptSession(h.opts);
  const before = reopened.getProfile(profile.id);
  const renewed = await reopened.signIn({ profileId: profile.id });
  assert.equal(renewed.authorizedProfileId, profile.id);
  assert.deepEqual(renewed.profiles, connected.profiles);
  assert.equal(h.records.authorizations[1].hostId, start.hostId);
  assert.equal(h.records.authorizations[1].clientId, exchange.clientId);
  assert.notEqual(h.records.authorizations[1].state, start.state);
  assert.notEqual(h.records.authorizations[1].nonce, start.nonce);
  assert.notEqual(reopened.getProfile(profile.id).revision, before.revision);
  await assert.rejects(reopened.getAccessToken({ profileId: profile.id, revision: before.revision }),
    { code: 'AI_TOOLS_CHATGPT_REAUTH_REQUIRED' });
});

test('repeated initial sign-in never opens another browser or changes a saved registration', async t => {
  const h = fixture(t);
  const [profile] = (await h.session.signIn()).profiles;
  const file = path.join(h.directory, 'chatgpt-sessions.v1.enc');
  const saved = fs.readFileSync(file);
  const reopened = createChatGptSession(h.opts);
  for (const session of [h.session, reopened]) {
    assert.deepEqual(await session.signIn(), session.snapshot());
  }
  assert.deepEqual(fs.readFileSync(file), saved);
  await reopened.signOut({ profileId: profile.id });
  assert.deepEqual(await reopened.signIn(), reopened.snapshot());
  assert.equal(h.records.authorizations.length, 1);
  assert.equal(h.records.exchanges.length, 1);
  const restored = await reopened.signIn({ profileId: profile.id });
  assert.equal(restored.authorizedProfileId, profile.id);
  assert.equal(h.records.authorizations[1].clientId, 'issued-client-1');
});

test('only explicit account addition may create a second grant for the same verified identity', async t => {
  const h = fixture(t);
  const [first] = (await h.session.signIn()).profiles;
  const session = createChatGptSession({ ...h.opts, openBrowser: href =>
    callback(callbackUrl(new URL(href), { client_id: 'issued-client-2' })) });
  const commands = createChatGptCommands({ session });
  for (const args of [{ addAccount: 'true' }, { addAccount: 1 }, { addAccount: true, profileId: first.id }]) {
    await assert.rejects(commands.run('chatgpt_sign_in', args), { code: 'AI_TOOLS_INVALID_REQUEST' });
  }
  assert.equal((await commands.run('chatgpt_sign_in', {})).profiles.length, 1);
  assert.equal(h.records.authorizations.length, 1);
  const added = await commands.run('chatgpt_sign_in', { addAccount: true });
  assert.equal(added.profiles.length, 2);
  assert.deepEqual(added.profiles[0], first);
  assert.equal(added.authorizedProfileId, added.profiles[1].id);
  assert.notEqual(added.authorizedProfileId, first.id);
  assert.equal(session.getProfile(first.id).registrationNumber, 1);
  assert.equal(session.getProfile(added.authorizedProfileId).registrationNumber, 2);
  const renewed = await commands.run('chatgpt_sign_in', { profileId: added.authorizedProfileId });
  assert.equal(renewed.authorizedProfileId, added.authorizedProfileId);
  assert.deepEqual(renewed.profiles, added.profiles);
  assert.equal(h.records.authorizations[2].clientId, 'issued-client-2');
});

test('wrong state, incorrect callback URL and duplicate state never exchange a code', async t => {
  const h = fixture(t, { options: {
    async openBrowser(href) {
      const valid = callbackUrl(new URL(href));
      const wrongRoute = new URL(valid); wrongRoute.pathname = '/callback';
      assert.equal((await callback(wrongRoute)).status, 404);
      assert.equal((await callback(valid, { headers: { host: 'wrong.example.test' } })).status, 404);
      assert.equal((await callback(valid, { method: 'POST' })).status, 404);
      const wrongState = new URL(valid); wrongState.searchParams.set('state', 'wrong');
      assert.equal((await callback(wrongState)).status, 400);
      const duplicated = new URL(valid); duplicated.searchParams.append('state', duplicated.searchParams.get('state'));
      assert.equal((await callback(duplicated)).status, 400);
      const accepted = await callback(valid);
      assert.equal(accepted.status, 200);
      assert.equal(accepted.headers['cache-control'], 'no-store');
      assert.equal(accepted.headers['referrer-policy'], 'no-referrer');
    },
  } });
  await h.session.signIn();
  assert.equal(h.records.exchanges.length, 1);
});

test('declined callback, mismatched issued ID and unsafe auth destinations do not exchange codes', async t => {
  const h = fixture(t);
  const [profile] = (await h.session.signIn()).profiles;
  const denied = createChatGptSession({ ...h.opts, async openBrowser(href) {
    assert.equal((await callback(callbackUrl(new URL(href), { error: 'access_denied', code: undefined }))).status, 200);
  } });
  await assert.rejects(denied.signIn({ profileId: profile.id }), { code: 'AI_TOOLS_CANCELLED' });
  const mismatched = createChatGptSession({ ...h.opts, async openBrowser(href) {
    assert.equal((await callback(callbackUrl(new URL(href), { client_id: 'other-client' }))).status, 400);
  } });
  await assert.rejects(mismatched.signIn({ profileId: profile.id }), { code: 'AI_TOOLS_CHATGPT_AUTH' });
  let opened = false;
  const unsafe = createChatGptSession({ ...h.opts,
    wire: { ...h.wire, authorizeUrl: () => 'https://wrong.example.test/api/accounts/authorize' },
    openBrowser: () => { opened = true; },
  });
  await assert.rejects(unsafe.signIn({ profileId: profile.id }), { code: 'AI_TOOLS_CHATGPT_AUTH' });
  assert.equal(opened, false);
  assert.equal(h.records.exchanges.length, 1);
});

test('an explicit cancel closes the loopback listener and cannot publish a late authorization', async t => {
  const opened = deferred();
  const h = fixture(t, { options: { openBrowser: href => opened.resolve(new URL(href)) } });
  const attempt = h.session.signIn();
  const auth = await opened.promise;
  assert.equal(h.session.snapshot().pending, true);
  await assert.rejects(h.session.signIn(), { code: 'AI_TOOLS_CHATGPT_BUSY' });
  assert.equal(h.records.authorizations.length, 1);
  assert.equal(h.session.cancel().pending, false);
  await assert.rejects(attempt, { code: 'AI_TOOLS_CANCELLED' });
  await assert.rejects(callback(callbackUrl(auth)));
  assert.deepEqual(h.session.snapshot().profiles, []);
  assert.deepEqual(h.records.exchanges, []);
});

test('an identity-only registration stays separate and access and model calls require explicit consent', async t => {
  const h = fixture(t, { wire: { exchange: () => h.grant({ accessToken: '', refreshToken: '', scopes: ['openid', 'email'] }) } });
  const [profile] = (await h.session.signIn()).profiles;
  assert.equal(profile.connected, true);
  assert.equal(profile.sharing, false);
  await assert.rejects(h.session.models({ profileId: profile.id }), { code: 'AI_TOOLS_CHATGPT_SHARING_REQUIRED' });
  assert.deepEqual(h.records.models, []);
});

test('same-email registrations stay separate and mismatched verified identity cannot replace another grant', async t => {
  const h = fixture(t);
  const [first] = (await h.session.signIn()).profiles;
  const other = createChatGptSession({ ...h.opts,
    openBrowser(href) {
      const auth = new URL(href);
      return callback(callbackUrl(auth, { client_id: auth.searchParams.get('client_id') || 'issued-client-2' }));
    },
    wire: { ...h.wire, exchange: () => h.grant({ subject: 'subject-two', accessToken: 'fixture-other-access' }) },
  });
  const both = await other.signIn({ addAccount: true });
  assert.equal(both.profiles.length, 2);
  assert.equal(both.profiles[0].email, both.profiles[1].email);
  assert.notEqual(both.profiles[0].id, both.profiles[1].id);
  const before = h.session.getProfile(first.id);
  await assert.rejects(other.signIn({ profileId: first.id }), { code: 'AI_TOOLS_CHATGPT_AUTH' });
  assert.deepEqual(h.session.getProfile(first.id), before);
  assert.equal(await h.session.getAccessToken({ profileId: first.id }), h.secret);
  assert.equal(await other.getAccessToken({ profileId: both.profiles[1].id }), 'fixture-other-access');
});

test('refresh is serialized, one cancelled caller does not lose rotation and sign-out retires the grant', async t => {
  const waiting = deferred();
  const h = fixture(t);
  const [profile] = (await h.session.signIn()).profiles;
  const original = h.session.getProfile(profile.id);
  h.advance(60 * minute);
  const refreshed = createChatGptSession({ ...h.opts, wire: { ...h.wire, refresh: async params => {
    h.records.refreshes.push(params);
    await waiting.promise;
    return h.grant({ accessToken: 'new-access-fx', refreshToken: 'new-refresh-fx', idToken: undefined });
  } } });
  const abort = new AbortController();
  const interrupted = refreshed.getAccessToken({ profileId: profile.id, revision: original.revision, signal: abort.signal });
  const continuing = refreshed.getAccessToken({ profileId: profile.id, revision: original.revision });
  abort.abort();
  await assert.rejects(interrupted, { code: 'AI_TOOLS_CANCELLED' });
  waiting.resolve();
  assert.equal(await continuing, 'new-access-fx');
  assert.equal(h.records.refreshes.length, 1);
  assert.equal(refreshed.getProfile(profile.id).revision, original.revision);
  const signedOut = await refreshed.signOut({ profileId: profile.id });
  assert.equal(signedOut.revoked, true);
  assert.equal(signedOut.profiles[0].connected, false);
  assert.equal(h.records.revocations[0].refreshToken, 'new-refresh-fx');
  assert.notEqual(refreshed.getProfile(profile.id).revision, original.revision);
  await assert.rejects(refreshed.getAccessToken({ profileId: profile.id }), { code: 'AI_TOOLS_CHATGPT_REAUTH_REQUIRED' });
});

test('safe storage unavailability and corruption do not open a browser or overwrite saved bytes', async t => {
  const h = fixture(t);
  let opened = false;
  const locked = createChatGptSession({ ...h.opts, canEncrypt: () => false, openBrowser: () => { opened = true; } });
  assert.equal(locked.snapshot().storageAvailable, false);
  await assert.rejects(locked.signIn(), { code: 'AI_TOOLS_CHATGPT_STORAGE' });
  const file = path.join(h.directory, 'chatgpt-sessions.v1.enc');
  fs.writeFileSync(file, 'corrupt-fixture');
  const damaged = createChatGptSession({ ...h.opts, openBrowser: () => { opened = true; } });
  assert.equal(damaged.snapshot().storageAvailable, false);
  await assert.rejects(damaged.signIn(), { code: 'AI_TOOLS_CHATGPT_STORAGE' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'corrupt-fixture');
  assert.equal(opened, false);
});


test('cancel during token exchange does not save a late grant', async t => {
  const submitted = deferred();
  const response = deferred();
  const h = fixture(t, { wire: { exchange(params) {
    submitted.resolve(params);
    return response.promise;
  } } });
  const attempt = h.session.signIn();
  const { signal } = await submitted.promise;
  h.session.cancel();
  assert.equal(signal.aborted, true);
  response.resolve(h.grant());
  await assert.rejects(attempt, { code: 'AI_TOOLS_CANCELLED' });
  assert.deepEqual(h.session.snapshot().profiles, []);
});

test('model and renewal failures keep grant identity, sanitize diagnostics and do not auto-retry', async t => {
  const h = fixture(t);
  const [profile] = (await h.session.signIn()).profiles;
  const before = h.session.getProfile(profile.id);
  for (const method of ['models', 'refresh']) {
    if (method === 'refresh') h.advance(60 * minute);
    for (const kind of ['RATE_LIMIT', 'DENIED', 'NETWORK', 'REAUTH_REQUIRED', 'UNKNOWN']) {
      let attempts = 0;
      h.wire[method] = async () => {
        attempts++;
        throw Object.assign(new Error('private diagnostics'), { code: 'AI_TOOLS_CHATGPT_' + kind });
      };
      await assert.rejects(h.session.models({ profileId: profile.id }), error =>
        error.code === 'AI_TOOLS_CHATGPT_' + (kind === 'UNKNOWN' ? 'RESPONSE' : kind) && !error.message.includes('private'));
      assert.equal(attempts, 1);
      assert.equal(h.session.getProfile(profile.id).revision, before.revision);
    }
  }
});

test('terminal refresh invalidation retires only the selected grant and keeps registration metadata', async t => {
  const h = fixture(t, { wire: { async refresh() {
    throw Object.assign(new Error('private OAuth fixture'), { code: 'AI_TOOLS_CHATGPT_INVALID_GRANT' });
  } } });
  const [profile] = (await h.session.signIn()).profiles;
  const before = h.session.getProfile(profile.id);
  h.advance(60 * minute);
  await assert.rejects(h.session.getAccessToken({ profileId: profile.id }), error => error.code === 'AI_TOOLS_CHATGPT_REAUTH_REQUIRED'
    && !error.message.includes('private OAuth fixture'));
  const after = h.session.getProfile(profile.id);
  assert.equal(after.connected, false);
  assert.equal(after.email, before.email);
  assert.notEqual(after.revision, before.revision);
  await h.session.signIn({ profileId: profile.id });
  assert.equal(h.records.authorizations[1].clientId, 'issued-client-1');
});

test('unconfirmed remote revocation still clears local credentials', async t => {
  const h = fixture(t, { wire: { async revoke() { throw new Error('temporary fixture failure'); } } });
  const [profile] = (await h.session.signIn()).profiles;
  const result = await h.session.signOut({ profileId: profile.id });
  assert.equal(result.revoked, false);
  assert.equal(result.profiles[0].connected, false);
  const reopened = createChatGptSession(h.opts);
  await assert.rejects(reopened.getAccessToken({ profileId: profile.id }), { code: 'AI_TOOLS_CHATGPT_REAUTH_REQUIRED' });
  assert.equal(reopened.getProfile(profile.id).email, profile.email);
});


test('a preexisting bare installation UUID reaches the browser using the real wire and keeps its OAuth host identifier', async t => {
  const installationId = 'a1b2c3d4-1234-4abc-8def-123456789abc';
  let externalRequests = 0;
  let exchanges = 0;
  const hosts = [];
  const wire = createChatGptWire({ fetchFn: async () => { externalRequests++; throw new Error('External request in fixture'); } });
  const h = fixture(t, {
    wire: {
      authorizeUrl: wire.authorizeUrl,
      async exchange() {
        if (++exchanges === 1) throw new Error('Fixture forces a new authorization attempt');
        return h.grant({ idToken: 'e30.e30.e30' });
      },
    },
    options: {
      async openBrowser(href) {
        const authorization = new URL(href);
        hosts.push(authorization.searchParams.get('ext_agent_host_id'));
        const existing = authorization.searchParams.get('client_id');
        const issued = existing === 'dynamic_agent_client' ? 'issued-client-1' : existing;
        assert.equal((await callback(callbackUrl(authorization, { client_id: issued }))).status, 200);
      },
    },
  });
  const file = path.join(h.directory, 'chatgpt-sessions.v1.enc');
  fs.writeFileSync(file, h.opts.encrypt(JSON.stringify({ version: 1, hostId: installationId, profiles: [] })));
  await assert.rejects(h.session.signIn(), { code: 'AI_TOOLS_CHATGPT_AUTH' });
  const [profile] = (await h.session.signIn()).profiles;
  await h.session.signIn({ profileId: profile.id });
  assert.equal(exchanges, 3);
  assert.equal(externalRequests, 0);
  assert.equal(hosts.length, 3);
  assert.ok(hosts.every(host => host === 'urn:uuid:' + installationId));
  const persisted = JSON.parse(h.opts.decrypt(fs.readFileSync(file)));
  assert.ok([installationId, 'urn:uuid:' + installationId].includes(persisted.hostId));
});

test('known OAuth admission, network and identity errors are specific and do not forward raw details', async t => {
  for (const code of ['AI_TOOLS_CHATGPT_DENIED', 'AI_TOOLS_CHATGPT_NETWORK', 'AI_TOOLS_CHATGPT_IDENTITY']) {
    const raw = 'raw vendor diagnostic fixture';
    const h = fixture(t, { wire: { async exchange() { throw Object.assign(new Error(raw), { code }); } } });
    await assert.rejects(h.session.signIn(), error => error.code === code && !error.message.includes(raw));
    assert.deepEqual(h.session.snapshot().profiles, []);
  }
});
