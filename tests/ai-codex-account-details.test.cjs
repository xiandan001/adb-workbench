const test = require('node:test');
const assert = require('node:assert/strict');
const { createCodexAccountDetails } = require('../electron/lib/ai-codex-account-details.cjs');
const { CODEX_DETAILS_ARGS } = require('../electron/lib/ai-cli-status-runner.cjs');

function fixture(responses = {}) {
  const requests = [];
  const init = { result: {} };
  const account = { result: { account: { type: 'chatgpt', email: 'viewer@example.test', planType: 'plus' }, userId: 'user-fixture' } };
  const providers = { result: { defaultProviderId: 'openai',
    data: [{ id: 'openai', baseUrl: 'https://chatgpt.com/backend-api/codex', settings: { type: 'openai' } }] } };
  const replies = { initialize: init, 'account/read': account, 'modelProvider/list': providers, ...responses };
  const runner = {
    async run(command, args, { input, onLine, signal }) {
      assert.equal(command, 'codex');
      assert.equal(args, CODEX_DETAILS_ARGS);
      assert.equal(input.slice(-1), '\n');
      if (signal?.aborted) throw new Error('aborted fixture');
      const queue = [JSON.parse(input)];
      const send = line => queue.push(JSON.parse(line));
      while (queue.length) {
        const message = queue.shift();
        requests.push(message);
        if (message.id === undefined) continue;
        const reply = typeof replies[message.method] === 'function' ? replies[message.method](message) : replies[message.method];
        assert.ok(reply, 'Unexpected RPC ' + message.method);
        for (const value of [reply].flat()) {
          const result = onLine(JSON.stringify({ id: message.id, ...value }), send);
          if (result !== undefined) return { code: 0, result };
        }
      }
      return { code: 1 };
    },
  };
  return { requests, details: createCodexAccountDetails({ runner, now: () => 345 }) };
}

test('native quota verifies ChatGPT and pinned provider, then projects only bounded Codex windows', async () => {
  const h = fixture({ 'account/rateLimits/read': { result: {
    accountId: 'private-account-id', ordinaryUsageAllowed: true,
    rateLimits: { primary: { usedPercent: 24, windowDurationMins: 20 } },
    rateLimitsByLimitId: {
      codex: { limitId: 'codex', primary: { usedPercent: 18, windowDurationMins: 10080, resetsAt: 1789408800 },
        secondary: { usedPercent: 0, windowDurationMins: null, resetsAt: null }, credits: { balance: 'never projected' } },
      other: { primary: { usedPercent: 83, windowDurationMins: 300 } },
    },
  } } });
  assert.deepEqual(await h.details.quota(), { ok: true, accountLabel: 'viewer@example.test', checkedAt: 345, windows: [
    { durationMinutes: 10080, usedPercent: 18, resetsAt: 1789408800000 },
    { durationMinutes: null, usedPercent: 0, resetsAt: null },
  ] });
  assert.deepEqual(h.requests.map(({ method }) => method), [
    'initialize', 'initialized', 'account/read', 'modelProvider/list', 'account/rateLimits/read',
  ]);
  assert.deepEqual(h.requests[0].params.capabilities, { explicitGatewayOauth: true });
  assert.deepEqual(h.requests[2].params, { refreshToken: false });
  assert.deepEqual(h.requests[4].params, { supportsLunaReserve: false, excludeResetCreditDetails: true });
});

test('native catalog pins OpenAI, pages through opaque cursors and projects playable visible model identifiers', async () => {
  const h = fixture({ 'model/list': ({ params }) => params.cursor ? { result: { data: [
    { id: 'legacy-alias', model: 'model-one', displayName: 'Default Model', hidden: false, isDefault: true, inputModalities: ['text', 'image'] },
    { id: 'model-three', model: 'model-three', displayName: 'Bad\nLabel', hidden: false, isDefault: false },
  ], nextCursor: null } } : { result: { data: [
    { id: 'alias', model: 'model-one', displayName: 'Model One', hidden: false, description: 'not projected' },
    { model: 'hidden-model', hidden: true },
    { model: 'image-only', inputModalities: ['image'] },
    { model: 'bad-modalities', inputModalities: 'text' },
    { model: 'invalid model' },
  ], nextCursor: 'opaque-next' } } });
  assert.deepEqual(await h.details.models(), { ok: true, accountLabel: 'viewer@example.test', models: [
    { id: 'model-one', displayName: 'Default Model', isDefault: true },
    { id: 'model-three', displayName: 'model-three', isDefault: false },
  ] });
  const modelRequests = h.requests.filter(({ method }) => method === 'model/list');
  assert.deepEqual(modelRequests.map(({ params }) => params), [
    { modelProvider: 'openai', limit: 8, includeHidden: false },
    { modelProvider: 'openai', limit: 8, includeHidden: false, cursor: 'opaque-next' },
  ]);
});

test('signed-out and non-ChatGPT accounts never dispatch a provider or detail request', async () => {
  for (const account of [null, { type: 'apiKey' }, { type: 'gcp' }]) {
    const h = fixture({ 'account/read': { result: { account } } });
    await assert.rejects(h.details.quota(), { code: 'AI_TOOLS_CODEX_LOGIN_REQUIRED' });
    assert.equal(h.requests.length, 3);
  }
});

test('an automatic quota read stops before requesting limits for a different or unidentified CLI account', async () => {
  for (const email of ['different@example.test', null]) {
    const h = fixture({ 'account/read': { result: { account: { type: 'chatgpt', email } } } });
    const result = await h.details.quota({ expectedAccountLabel: 'owner@example.test' });
    assert.deepEqual(result, { ok: false, accountMismatch: true });
    assert.deepEqual(h.requests.map(request => request.method), ['initialize', 'initialized', 'account/read']);
  }
});

test('effective provider mismatch prevents any authenticated detail request', async () => {
  for (const provider of [
    { defaultProviderId: 'custom', data: [] },
    { defaultProviderId: 'openai', data: [{ id: 'openai', baseUrl: 'https://private.invalid/v1', settings: { type: 'openai' } }] },
  ]) {
    const h = fixture({ 'modelProvider/list': { result: provider } });
    await assert.rejects(h.details.models(), { code: 'AI_TOOLS_CODEX_DETAILS_UNAVAILABLE' });
    assert.deepEqual(h.requests.map(({ method }) => method), ['initialize', 'initialized', 'account/read', 'modelProvider/list']);
  }
});

test('native RPC error, account change, unsupported buckets and cursor loops fail without forwarding private data', async () => {
  for (const reply of [
    { error: { message: 'private fixture error' } },
    [{ id: null, method: 'account/updated', params: { reason: null } },
      { result: { rateLimits: { primary: { usedPercent: 0 } } } }],
    { result: { rateLimits: { limitId: 'another-bucket', primary: { usedPercent: 12 } } } },
  ]) {
    const h = fixture({ 'account/rateLimits/read': reply });
    await assert.rejects(h.details.quota(), error => error.code === 'AI_TOOLS_CODEX_DETAILS_UNAVAILABLE'
      && !error.message.includes('private fixture error'));
  }
  const h = fixture({ 'model/list': { result: { data: [], nextCursor: 'repeat' } } });
  await assert.rejects(h.details.models(), { code: 'AI_TOOLS_CODEX_DETAILS_UNAVAILABLE' });
  assert.equal(h.requests.filter(({ method }) => method === 'model/list').length, 2);
});

test('cancellation remains an operation cancellation', async () => {
  const h = fixture();
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(h.details.models({ signal: abort.signal }), { code: 'AI_TOOLS_CANCELLED' });
  assert.deepEqual(h.requests, []);
});
