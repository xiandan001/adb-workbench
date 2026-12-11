import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parse } from '@babel/parser';
import { aiToolsCan } from '../src/components/ai-tools/aiToolsModel.js';
import { tr, preloadLanguage } from '../src/shared/i18n.js';

const source = readFileSync(new URL('../src/components/ai-tools/AiChatGptAccountCard.jsx', import.meta.url), 'utf8');
const dialogSource = readFileSync(new URL('../src/components/ai-tools/AiChatGptAccountDialog.jsx', import.meta.url), 'utf8');
const body = parse(source, { sourceType: 'module', plugins: ['jsx'] }).program.body
  .find(node => node.type === 'ExportDefaultDeclaration').declaration.body.body;
function initializer(name) {
  const node = body.flatMap(item => item.declarations || []).find(item => item.id.name === name).init;
  return source.slice(node.start, node.end);
}

test('ChatGPT plan sign-in is independent of CLI discovery and follows named capabilities', async () => {
  const providers = readFileSync(new URL('../src/components/ai-tools/AiProviderHome.jsx', import.meta.url), 'utf8');
  assert.match(providers, /const showChatGpt = active && can\('chatgpt_status'\)/);
  assert.match(providers, /\{showChatGpt && <AiChatGptAccountCard[\s\S]+\{accountRows\.map/);
  const commands = ['chatgpt_status', 'chatgpt_sign_in', 'chatgpt_cancel', 'chatgpt_disconnect', 'chatgpt_remove', 'chatgpt_models', 'chatgpt_apply', 'chatgpt_usage'];
  const snapshot = { membership: { activated: false }, capabilities: [...commands, 'provider_save', 'config_preview', 'chatgpt_unknown'] };
  assert.ok(commands.every(command => aiToolsCan(snapshot, command)));
  assert.equal(aiToolsCan(snapshot, 'provider_save'), true);
  assert.equal(aiToolsCan(snapshot, 'config_preview'), false);
  assert.equal(aiToolsCan(snapshot, 'chatgpt_unknown'), false);
  await preloadLanguage('en-US');
  assert.equal(tr('使用 ChatGPT 继续', {}, 'en-US'), 'Continue with ChatGPT');
  assert.match(source, /data-oai-siwc-button=""[\s\S]+tr\('使用 ChatGPT 继续'\)/);
});

test('an identity-only grant cannot display or apply selectable models, and returned lists remain account-bound', () => {
  const make = (profile, catalog, appModel) => runInNewContext('const eligible = ' + initializer('eligible') +
    '; const appliedProfileId = ' + initializer('appliedProfileId') + '; const applied = ' + initializer('applied') +
    '; const hasCatalog = ' + initializer('hasCatalog') + '; const models = ' + initializer('models') + '; const model = ' + initializer('model') +
    '; ({eligible, models, model, selected: ' + initializer('selected') + '})', { profile, catalog, appModel });
  const catalog = { profileId: 'a', models: [{ id: 'actual', displayName: 'Actual name' }], model: 'actual' };
  const selected = { source: 'chatgpt', providerId: 'a', model: 'actual' };
  for (const profile of [{ id: 'a', connected: true, sharing: false }, { id: 'a', connected: false, sharing: true }, { id: 'b', connected: true, sharing: true }]) {
    const view = make(profile, catalog, selected);
    assert.equal(view.models.length, 0);
    assert.equal(view.model, '');
    assert.equal(view.selected, false);
  }
  const view = make({ id: 'a', connected: true, sharing: true }, catalog, selected);
  assert.equal(view.models, catalog.models);
  assert.equal(view.selected, true);
  assert.match(source, /disabled=\{blocked \|\| selected \|\| !choice && \(expanded \|\| !can\('chatgpt_models'\)\)\}/);
  assert.match(source, /AI 请求文本会在发送前展示，经你确认后发送给 OpenAI/);
});

test('primary apply action opens the picker first and applies only a valid choice from this account', () => {
  const calls = [];
  let catalog = null;
  const profile = { id: 'active', connected: true, sharing: true };
  const render = (appModel = null) => {
    const definitions = ['eligible', 'appliedProfileId', 'applied', 'hasCatalog', 'models', 'model', 'selected', 'choice', 'expanded', 'draft', 'modelLabel', 'toggleModels', 'applyModel'];
    return runInNewContext(definitions.map(key => 'const ' + key + ' = ' + initializer(key)).join(';\n') +
      '; ({applyModel, toggleModels, expanded, choice, selected, draft, modelLabel})', {
      profile, catalog, appModel, blocked: false, tr: value => value, setError() {}, setCatalog: value => { catalog = value; },
      act: (command, args) => calls.push([command, args.profileId]),
      onApply: (id, value) => calls.push(['apply', id, value]),
    });
  };
  render().applyModel();
  assert.deepEqual(calls, [['chatgpt_models', 'active']]);
  catalog = { profileId: 'active', expanded: true, models: [{ id: 'one' }, { id: 'two' }], model: '' };
  render().applyModel();
  assert.equal(calls.length, 1);
  catalog.model = 'two';
  assert.equal(render().draft, true);
  assert.equal(render().modelLabel, 'two');
  render().toggleModels();
  assert.equal(render().expanded, false);
  assert.equal(render().choice.id, 'two');
  assert.equal(render().modelLabel, 'two');
  render().toggleModels();
  assert.equal(render().expanded, true);
  assert.equal(calls.length, 1);
  render().toggleModels();
  render().applyModel();
  assert.deepEqual(calls.at(-1), ['apply', 'active', 'two']);
  render({ source: 'chatgpt', providerId: 'active', model: 'two' }).applyModel();
  assert.equal(calls.length, 2);
  profile.id = 'other';
  assert.equal(render().choice, undefined);
  render().applyModel();
  assert.deepEqual(calls.at(-1), ['chatgpt_models', 'other']);
  catalog = { profileId: 'other', expanded: true, models: [], model: '' };
  render().toggleModels();
  assert.equal(render().expanded, false);
  assert.equal(calls.length, 3);
  assert.ok(source.indexOf('onClick={applyModel}') < source.indexOf('aria-controls={modelPanel}'));
  assert.match(source, /aria-expanded=\{expanded\} aria-controls=\{modelPanel\}/);
});

test('account errors offer a model-list retry or reauthorization only for the affected account', () => {
  function actions(code, id = 'a') {
    return runInNewContext('const modelFailure = ' + initializer('modelFailure') +
      '; const reconnect = ' + initializer('reconnect') + '; const retry = ' + initializer('retryModels') +
      '; reconnect ? "reconnect" : retry ? "retry" : "none"', { profile: { id }, error: { code, profileId: 'a' } });
  }
  for (const kind of ['RATE_LIMIT', 'NETWORK', 'RESPONSE']) assert.equal(actions('AI_TOOLS_CHATGPT_' + kind), 'retry');
  assert.equal(actions('AI_TOOLS_CHATGPT_REAUTH_REQUIRED'), 'reconnect');
  assert.equal(actions('AI_TOOLS_CHATGPT_DENIED'), 'none');
  assert.equal(actions('AI_TOOLS_CHATGPT_REAUTH_REQUIRED', 'b'), 'none');
  assert.equal(actions('AI_TOOLS_CHATGPT_NETWORK', 'b'), 'none');
});

test('account actions accept only current replies and surface incomplete revocation', async () => {
  const calls = [], replies = [], catalogs = [], status = {}, revocation = [];
  let busy = '', rereads = 0;
  const current = { current: { read: 0, action: null } };
  const action = runInNewContext('(' + initializer('act') + ')', {
    current, can: () => true, appModelBusy: false, model: '', appModel: { source: 'chatgpt', providerId: 'active', model: 'real-model' },
    tr: text => text, accept: result => Object.assign(status, result), setError() {}, setCatalog: next => catalogs.push(next),
    setBusy: value => { busy = value; }, setRevocationPending: value => revocation.push(value),
    onSessionChanged: async () => { rereads++; },
    onRequest: (command, args) => {
      calls.push({ command, ...args });
      return new Promise(resolve => replies.push(resolve));
    },
    awaitingAuthorization: { current: false },
  });
  const stale = action('chatgpt_models', { profileId: 'stale' });
  current.current.action = null;
  const load = action('chatgpt_models', { profileId: 'active' });
  replies[1]({ ok: true, models: [{ id: 'real-model', displayName: 'Real display name' }] }); await load;
  replies[0]({ ok: true, models: [{ id: 'old-model', displayName: 'Stale' }] }); await stale;
  assert.equal(catalogs.length, 1);
  assert.equal(catalogs[0].profileId, 'active');
  assert.equal(catalogs[0].model, 'real-model');
  const disconnect = action('chatgpt_disconnect', { profileId: 'active' });
  replies[2]({ ok: true, profiles: [], pending: false, storageAvailable: true, revoked: false }); await disconnect;
  assert.equal(rereads, 1);
  assert.equal(revocation.at(-1), 'chatgpt_disconnect');
  assert.equal(catalogs.at(-1), null);
  assert.equal(busy, '');
  assert.deepEqual(calls, [
    { command: 'chatgpt_models', profileId: 'stale' },
    { command: 'chatgpt_models', profileId: 'active' },
    { command: 'chatgpt_disconnect', profileId: 'active' },
  ]);
});

test('cancel can complete while the browser authorization request is still pending', async () => {
  const current = { current: { read: 0, action: null } }, replies = [], accepted = [], errors = [];
  const action = runInNewContext('(' + initializer('act') + ')', {
    current, can: () => true, appModelBusy: false, tr: text => text,
    setBusy() {}, setError: value => errors.push(value), setRevocationPending() {}, setCatalog() {},
    accept: result => accepted.push(result), onSessionChanged() {}, awaitingAuthorization: { current: false },
    onRequest: (command, args) => new Promise(resolve => replies.push({ command, args, resolve })),
  });
  const signIn = action('chatgpt_sign_in');
  const cancel = action('chatgpt_cancel');
  assert.deepEqual(replies.map(result => result.command), ['chatgpt_sign_in', 'chatgpt_cancel']);
  const cancelled = { ok: true, profiles: [], pending: false, storageAvailable: true };
  replies[1].resolve(cancelled); await cancel;
  replies[0].resolve({ ...cancelled, profiles: [{ id: 'old', connected: true, sharing: true }] }); await signIn;
  assert.deepEqual(accepted, [cancelled]);
  assert.ok(errors.every(error => error === ''));
  assert.match(source, /const pending = opening \|\| Boolean\(status\?\.pending\)/);
});

test('removing a duplicate keeps the other grant and model list, suppresses double submission and reports failed revocation', async () => {
  const current = { current: { read: 0, action: null } };
  const calls = [], warnings = [], errors = [];
  let catalog = { profileId: 'applied', model: 'plan-model' };
  let status, reply, managing = true, refreshes = 0;
  const controller = runInNewContext('const accept = ' + initializer('accept') + '; (' + initializer('act') + ')', {
    current, can: () => true, appModelBusy: false, awaitingAuthorization: { current: false },
    tr: text => text, useCallback: fn => fn, setBusy() {}, setStatus: value => { status = value; },
    setCatalog: update => { catalog = typeof update === 'function' ? update(catalog) : update; },
    setError: error => errors.push(error), setRevocationPending: value => warnings.push(value),
    setManaging: value => { managing = value; }, onSessionChanged: () => { refreshes++; },
    onRequest: (command, args) => {
      calls.push({ command, ...args });
      return new Promise(resolve => { reply = resolve; });
    },
  });
  const removal = { profileId: 'disconnected', restoreBuiltin: false };
  const pending = controller('chatgpt_remove', removal);
  await controller('chatgpt_remove', removal);
  assert.deepEqual(calls, [{ command: 'chatgpt_remove', ...removal }]);
  reply({ ok: true, profiles: [{ id: 'applied', connected: true, sharing: true }], revoked: true });
  await pending;
  assert.equal(status.profiles[0].id, 'applied');
  assert.equal(catalog.model, 'plan-model');
  assert.equal(managing, false);
  assert.equal(refreshes, 1);
  const last = controller('chatgpt_remove', { profileId: 'applied', restoreBuiltin: true });
  reply({ ok: true, profiles: [], revoked: false });
  await last;
  assert.equal(catalog, null);
  assert.equal(warnings.at(-1), 'chatgpt_remove');
  assert.equal(refreshes, 2);
  assert.ok(errors.every(error => !error));
  assert.match(dialogSource, /setRemoval\(\{ id: record\.id, account, label, restoreBuiltin: applied \}\)/);
  assert.match(dialogSource, /removal\.restoreBuiltin && [\s\S]*?删除后将恢复内置 AI/);
  assert.match(dialogSource, /onAction\('chatgpt_remove', \{ profileId: removal\.id, restoreBuiltin: removal\.restoreBuiltin \}\)/);
});

test('ChatGPT authorization controls and feedback keep readable contrast in both workbench themes', () => {
  const css = readFileSync(new URL('../src/components/ai-tools/AiChatGptAccountCard.css', import.meta.url), 'utf8');
  const themeBlocks = [...css.matchAll(/\.chatgpt-authorization-card(?:\[data-dark="true"\])?\s*\{([^}]+)\}/g)];
  const luminance = color => {
    const hex = color.length === 4 ? color.slice(1).replace(/./g, value => value.repeat(2)) : color.slice(1);
    return [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
      const value = Number.parseInt(hex.slice(2 * index, 2 * index + 2), 16) / 255;
      return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    }, 0);
  };
  const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  assert.equal(themeBlocks.length, 2);
  for (const [index, block] of themeBlocks.entries()) {
    const colors = Object.fromEntries([...block[1].matchAll(/--siwc-([\w-]+): (#[0-9a-f]+);/g)].map(match => [match[1], luminance(match[2])]));
    for (const [foreground, background] of [['button-text', 'button'], ['button-text', 'button-hover'],
      ['button-disabled-text', 'button-disabled'], ['info-text', 'info-surface'], ['warning-text', 'warning-surface'], ['error-text', 'error-surface']]) {
      assert.ok(contrast(colors[foreground], colors[background]) >= 4.5, foreground + ' / ' + background);
    }
    assert.ok(contrast(colors.focus, luminance(index === 0 ? '#fff' : '#212121')) >= 3, 'visible focus outline');
  }
  assert.ok(source.includes('data-oai-siwc-button="" data-theme-preserve'));
  assert.match(css, /\.chatgpt-authorization-button:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--siwc-focus\)/);
  assert.match(source, /role="alert" data-kind="error" className="chatgpt-authorization-feedback/);
});

test('usage reads require an active authorized profile and pause during browser and disconnect actions', () => {
  const show = overrides => runInNewContext(initializer('showUsage'), {
    active: true, eligible: true, reconnect: false, pending: false, busy: '', can: command => command === 'chatgpt_usage', ...overrides,
  });
  assert.equal(show({}), true);
  for (const state of [{ active: false }, { eligible: false }, { pending: true }, { reconnect: true }, { busy: 'chatgpt_cancel' }, { busy: 'chatgpt_disconnect' }, { can: () => false }]) {
    assert.equal(show(state), false);
  }
  assert.match(source, /showUsage && <AiChatGptUsage key=\{profile\.id\}/);
  assert.doesNotMatch(source, /chatgpt_usage_open|管理 ChatGPT 用量/);
});

const usageSource = readFileSync(new URL('../src/components/ai-tools/AiChatGptUsage.jsx', import.meta.url), 'utf8');
const usageNodes = parse(usageSource, { sourceType: 'module', plugins: ['jsx'] }).program.body;

test('real Codex windows show measured percentages, localized durations and only reported reset times', () => {
  const helpers = usageNodes.filter(node => node.type === 'FunctionDeclaration').map(node => usageSource.slice(node.start, node.end));
  const resultFor = runInNewContext(helpers.join('\n') + '\nquotaMetrics', { tr: (text, args) => tr(text, args, 'zh-CN') });
  const windows = [
    { durationMinutes: 10080, usedPercent: 73, resetsAt: 2000000000000 },
    { durationMinutes: 300, usedPercent: 0, resetsAt: null },
    { durationMinutes: null, usedPercent: 100, resetsAt: null },
    { durationMinutes: 30, usedPercent: null, resetsAt: 0 },
  ];
  const metrics = resultFor({ status: 'ok', codex: { windows } });
  assert.deepEqual(metrics.map(item => item.label), ['7 天额度周期', '5 小时额度周期', '额度周期']);
  assert.deepEqual(metrics.map(item => item.used), [73, 0, 100]);
  assert.deepEqual(metrics.map(item => item.resetAt), [2000000000000, null, null]);
  assert.ok(metrics.every(item => !Object.hasOwn(item, 'remaining')));
  for (const status of ['not-matched', 'unavailable']) assert.equal(resultFor({ status, codex: { windows } }).length, 0);
  assert.equal(resultFor({ status: 'ok', codex: null }).length, 0);
});

test('usage results are bound to their profile, and old or unavailable data cannot overwrite it', async () => {
  const declarations = usageNodes.find(node => node.type === 'ExportDefaultDeclaration').declaration.body.body.flatMap(node => node.declarations || []);
  const query = declarations.find(node => node.id.name === 'query').init;
  const reads = [], pending = [], shown = [];
  const load = runInNewContext('(' + usageSource.slice(query.start, query.end) + ')', {
    epoch: { current: { value: 0 } }, profile: { id: 'active' }, setUsage: value => shown.push(value),
    onRequest: (command, args) => { reads.push({ command, ...args }); return new Promise(resolve => pending.push(resolve)); },
  });
  const old = load(), current = load();
  const usage = { ok: true, profileId: 'active', checkedAt: 5, local: { requests: 1, inputTokens: 300, outputTokens: 20, totalTokens: 320 }, codex: null, status: 'not-matched' };
  pending[1](usage);
  assert.equal((await current).status, 'fresh');
  pending[0]({ ...usage, checkedAt: 1 });
  assert.equal((await old).skipped, true);
  assert.deepEqual(shown, [usage]);
  const mismatch = load();
  pending[2]({ ...usage, profileId: 'another' });
  assert.equal((await mismatch).status, 'error');
  assert.equal(shown.at(-1), null);
  assert.ok(reads.every(call => call.command === 'chatgpt_usage' && call.profileId === 'active'));
  assert.match(usageSource, /useQuotaPolling\(\{[\s\S]*?active, autoRefresh: true/);
  assert.match(usageSource, /onClick=\{\(\) => poll\.refresh\(\)\}/);
  for (const field of ['inputTokens', 'outputTokens', 'totalTokens']) assert.ok(usageSource.includes('quotaValue(local.' + field + ')'));
});

test('same-email registrations group in original order and keep explicit and applied IDs distinct', () => {
  const helpers = parse(source, { sourceType: 'module', plugins: ['jsx'] }).program.body
    .filter(node => node.type === 'FunctionDeclaration').map(node => source.slice(node.start, node.end));
  const { groupProfiles, preferredProfile } = runInNewContext(helpers.join('\n') + '\n({ groupProfiles, preferredProfile })');
  const registrations = [
    { id: 'first', email: 'User@example.test', connected: false, sharing: false },
    { id: 'unknown-a', email: '', connected: true, sharing: false },
    { id: 'applied', email: 'user@example.test', connected: true, sharing: true },
    { id: 'unknown-b', email: ' ', connected: false, sharing: false },
    { id: 'other', email: 'different@example.test', connected: true, sharing: true },
    { id: 'last', email: ' USER@EXAMPLE.TEST ', connected: true, sharing: true },
  ];
  const groups = groupProfiles(registrations);
  assert.equal(groups.length, 4);
  assert.deepEqual(Array.from(groups[0], item => item.id), ['first', 'applied', 'last']);
  assert.equal(groups[1][0].id, 'unknown-a');
  assert.equal(groups[2][0].id, 'unknown-b');
  assert.equal(preferredProfile(registrations, '', 'last').id, 'last');
  assert.equal(preferredProfile(registrations, 'first', 'last').id, 'first');
  assert.equal(preferredProfile(registrations, '', '').id, 'applied');
  assert.equal(preferredProfile(registrations.slice(0, 2), '', '').id, 'unknown-a');
  assert.equal(preferredProfile([], '', ''), undefined);
  assert.match(dialogSource, /records\.map\(\(record, index\)[\s\S]*?onChoose\(record\.id\)/);
});

test('initial status and focus refresh preserve current records, reject stale replies and clear retired catalogs', async () => {
  const effect = body.find(node => node.expression?.callee?.name === 'useEffect').expression.arguments[0];
  const jobs = [], replies = [], listeners = new Map();
  let status, catalog = { profileId: 'kept' };
  const first = { id: 'kept', email: 'user@example.test', connected: true, sharing: true };
  const selected = { id: 'new', email: 'user@example.test', connected: true, sharing: true };
  const api = runInNewContext('const accept = ' + initializer('accept') + '; const readStatus = ' + initializer('readStatus') +
    '; ({mount: ' + source.slice(effect.start, effect.end) + ', readStatus})', {
    useCallback: value => value, tr: value => value, onSessionChanged() {},
    current: { current: { action: null, read: 0 } }, awaitingAuthorization: { current: false },
    queueMicrotask: task => jobs.push(task),
    window: { addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name) },
    setStatus: value => { status = value; }, setCatalog: update => { catalog = update(catalog); }, setError() {},
    onRequest: (command, args) => {
      assert.equal(command, 'chatgpt_status');
      assert.equal(Object.keys(args).length, 0);
      return new Promise(resolve => replies.push(resolve));
    },
  });
  const cleanup = api.mount();
  jobs.shift()();
  const focus = listeners.get('focus')();
  replies[1]({ ok: true, profiles: [first, selected] }); await focus;
  replies[0]({ ok: true, profiles: [] }); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(status.profiles, [first, selected]);
  assert.equal(catalog.profileId, 'kept');
  const refresh = api.readStatus();
  replies[2]({ ok: true, profiles: [selected] }); await refresh;
  assert.equal(catalog, null);
  cleanup();
  assert.equal(listeners.size, 0);
});

test('initial sign-in, targeted reauthorization and explicit account addition use distinct arguments', async () => {
  assert.match(source, /!pending && status && !profile && can\('chatgpt_sign_in'\)[\s\S]*?act\('chatgpt_sign_in'\)/);
  assert.match(dialogSource, /onAction\('chatgpt_sign_in', \{ profileId: record\.id \}\)[\s\S]*?tr\('重新授权'\)/);
  assert.match(dialogSource, /onAction\('chatgpt_sign_in', \{ addAccount: true \}\)[\s\S]*?tr\('添加其他账户或工作区'\)/);
  const calls = [], choices = [], catalogs = [];
  const action = runInNewContext('(' + initializer('act') + ')', {
    current: { current: { action: null, read: 0 } }, can: () => true, appModelBusy: false,
    awaitingAuthorization: { current: false }, setProfileChoice: value => choices.push(value),
    setCatalog: value => catalogs.push(value), setBusy() {}, setError() {}, setRevocationPending() {}, accept() {}, onSessionChanged() {},
    onRequest: async (command, args) => {
      calls.push({ command, ...args });
      const id = args.addAccount ? 'new-record' : 'saved-record';
      return { ok: true, pending: false, profiles: [{ id: 'saved-record' }, { id: 'new-record' }], authorizedProfileId: id };
    },
  });
  await action('chatgpt_sign_in', { profileId: 'saved-record' });
  await action('chatgpt_sign_in', { addAccount: true });
  assert.deepEqual(calls, [{ command: 'chatgpt_sign_in', profileId: 'saved-record' }, { command: 'chatgpt_sign_in', addAccount: true }]);
  assert.deepEqual(choices, ['saved-record', 'new-record']);
  assert.deepEqual(catalogs, [null, null]);
  let current = 'saved-record', catalog = { profileId: current };
  const choose = runInNewContext('(' + initializer('chooseProfile') + ')', {
    profile: { id: current },
    setProfileChoice: value => { current = value; }, setCatalog: value => { catalog = value; }, setError() {},
  });
  choose('saved-record');
  assert.equal(catalog.profileId, current);
  choose('new-record');
  assert.equal(current, 'new-record');
  assert.equal(catalog, null);
});
