const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAppModelSelection } = require('../electron/lib/ai-app-selection.cjs');
const { describeAppProvider } = require('../electron/lib/ai-app-provider.cjs');
const { createAiToolsStore } = require('../electron/lib/ai-tools-store.cjs');

function fixture(t, chatGpt) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'awb-app-model-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const options = {
    directory,
    canEncrypt: () => true,
    encrypt: value => Buffer.from(value),
    decrypt: value => value.toString('utf8'),
  };
  const store = createAiToolsStore(options);
  const createSelection = () => createAppModelSelection({
    directory,
    getProvider: id => store.getProvider(id, { fresh: true }),
    describeProvider: describeAppProvider,
    chatGpt,
  });
  const config = {
    name: 'Personal model', protocol: 'openai-responses', baseUrl: 'https://example.invalid:8443/v1',
    targetApps: ['codex'], model: 'cli-model', apiKey: 'test-only-api-key', quotaKey: 'test-only-quota-key',
  };
  const { id } = store.saveProvider(config);
  const file = path.join(directory, 'app-model.v1.json');
  return { store, config, options, file, id, createSelection, choice: { providerId: id, model: 'app-model' } };
}

test('app model persists just the selector and does not modify the provider or expose credentials', t => {
  const h = fixture(t);
  const selection = h.createSelection();
  assert.deepEqual(selection.get(), { ok: true, appModel: null });
  assert.equal(selection.getTarget(), null);

  const summary = {
    ...h.choice, name: h.config.name, protocol: h.config.protocol, host: 'example.invalid:8443',
  };
  assert.deepEqual(selection.apply(h.choice), { ok: true, appModel: summary });
  assert.deepEqual(JSON.parse(fs.readFileSync(h.file, 'utf8')), { version: 1, selection: h.choice });
  assert.equal(h.store.getProvider(h.id).model, h.config.model);
  assert.deepEqual(h.createSelection().get(), { ok: true, appModel: summary });

  const target = h.createSelection().getTarget();
  assert.equal(target.provider.apiKey, h.config.apiKey);
  assert.equal(target.provider.model, h.choice.model);
  assert.deepEqual(target.destination, { name: summary.name, protocol: summary.protocol, model: summary.model, host: summary.host });
  assert.deepEqual(selection.restore(), { ok: true, appModel: null });
  assert.deepEqual(selection.restore(), { ok: true, appModel: null });
  assert.equal(h.createSelection().getTarget(), null);
});

test('review checks the captured provider even after the application default changes', async t => {
  const h = fixture(t);
  const selection = h.createSelection();
  selection.apply(h.choice);
  const target = selection.getTarget();
  const second = h.store.saveProvider({ ...h.config, name: 'Second provider' });
  selection.apply({ providerId: second.id, model: 'other-model' });
  await target.validate();

  const externalStore = createAiToolsStore(h.options);
  externalStore.saveProvider({ ...h.config, id: h.id, apiKey: 'changed-test-only-key' });
  assert.equal(h.store.getProvider(h.id).apiKey, h.config.apiKey);
  await assert.rejects(target.validate(), { code: 'AI_TOOLS_APP_MODEL_CHANGED' });
  assert.equal(selection.get().appModel.providerId, second.id);

  selection.apply(h.choice);
  const updated = selection.getTarget();
  assert.equal(updated.provider.apiKey, 'changed-test-only-key');
  assert.match(updated.revision, /^[a-f0-9]{64}$/);
  assert.notEqual(updated.revision, target.revision);
  assert.equal(updated.revision, selection.getTarget().revision);
  assert.equal(Object.hasOwn(selection.get().appModel, 'revision'), false);
  externalStore.removeProvider(h.id);
  await assert.rejects(updated.validate(), { code: 'AI_TOOLS_APP_MODEL_CHANGED' });
  assert.deepEqual(selection.get(), { ok: true, appModel: { ...h.choice, unavailable: true } });
  assert.throws(() => selection.getTarget(), { code: 'AI_TOOLS_APP_MODEL_UNAVAILABLE' });
  assert.deepEqual(selection.restore(), { ok: true, appModel: null });
});

test('invalid requests and non-direct providers cannot update the saved choice', t => {
  const h = fixture(t);
  const selection = h.createSelection();
  selection.apply(h.choice);
  const before = fs.readFileSync(h.file, 'utf8');
  const local = h.store.saveProvider({ ...h.config, baseUrl: 'http://127.0.0.1:1234/v1' });
  assert.throws(() => selection.apply({ providerId: local.id, model: 'local-model' }), { code: 'AI_TOOLS_APP_MODEL_DIRECT_REQUIRED' });
  assert.throws(() => selection.apply({ ...h.choice, model: 'invalid\nmodel' }), { code: 'AI_TOOLS_APP_MODEL_INVALID' });
  assert.throws(() => selection.apply({ ...h.choice, apiKey: 'untrusted' }), { code: 'AI_TOOLS_APP_MODEL_INVALID' });
  assert.equal(fs.readFileSync(h.file, 'utf8'), before);
});

test('corrupted selection fails closed until recovery removes it', t => {
  const h = fixture(t);
  const selection = h.createSelection();
  fs.writeFileSync(h.file, '{"version":1,"selection":{"providerId":null}}', 'utf8');

  assert.deepEqual(selection.get(), { ok: true, appModel: { unavailable: true } });
  assert.throws(() => selection.getTarget(), { code: 'AI_TOOLS_APP_MODEL_UNAVAILABLE' });
  selection.restore();
  assert.equal(selection.getTarget(), null);
});

test('ChatGPT selection binds an authorized model to the profile but persists no OAuth credentials', async t => {
  const profileId = 'c88a0894-1a3a-4d06-9494-6f9785c0deca';
  let revision = 'first-grant';
  let registrationNumber;
  let checked = 0;
  const h = fixture(t, {
    getProfile: id => id === profileId ? { id, email: 'tester@example.test', connected: true, sharing: true, revision, registrationNumber } : null,
    models: async ({ profileId: id }) => { assert.equal(id, profileId); return [{ id: 'plan-model', displayName: 'Plan Model' }]; },
    getAccessToken: async ({ profileId: id, revision: grant }) => {
      assert.equal(id, profileId);
      assert.equal(grant, revision);
      checked++;
      return 'fixture-only-plan-token';
    },
  });
  const selection = h.createSelection();
  assert.throws(() => selection.apply({ providerId: profileId, model: 'plan-model', source: 'chatgpt' }),
    { code: 'AI_TOOLS_APP_MODEL_UNAVAILABLE' });
  await assert.rejects(selection.applyChatGpt({ profileId, model: 'unlisted' }), { code: 'AI_TOOLS_APP_MODEL_UNAVAILABLE' });
  assert.equal(selection.getTarget(), null);
  const response = await selection.applyChatGpt({ profileId, model: 'plan-model' });
  assert.equal(response.appModel.source, 'chatgpt');
  assert.equal(response.appModel.providerId, profileId);
  assert.equal(response.appModel.name, 'ChatGPT · t***r@example.test');
  registrationNumber = 2;
  assert.equal(selection.get().appModel.name, 'ChatGPT · t***r@example.test · 授权记录 2');
  const text = fs.readFileSync(h.file, 'utf8');
  assert.doesNotMatch(text, /fixture-only|tester@example|first-grant/);
  const target = h.createSelection().getTarget();
  assert.equal(target.source, 'chatgpt');
  assert.equal(target.destination.name, selection.get().appModel.name);
  assert.equal(target.destination.host, 'api.openai.com');
  assert.equal(checked, 0);
  await target.validate();
  assert.equal(await target.getAccessToken(), 'fixture-only-plan-token');
  revision = 'new-grant';
  assert.notEqual(selection.getTarget().revision, target.revision);
  assert.throws(() => target.validate(), { code: 'AI_TOOLS_APP_MODEL_CHANGED' });
  assert.equal(selection.get().appModel.providerId, profileId);
  selection.restore();
  assert.equal(selection.getTarget(), null);
});
