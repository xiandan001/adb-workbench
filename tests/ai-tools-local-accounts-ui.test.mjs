import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parse } from '@babel/parser';
import { aiToolsCan } from '../src/components/ai-tools/aiToolsModel.js';
import { NATIVE_ACCOUNT_PRESETS } from '../src/components/ai-tools/aiProviderPresets.js';

const read = file => readFileSync(new URL('../src/components/ai-tools/' + file, import.meta.url), 'utf8');
function componentBody(source) {
  return parse(source, { sourceType: 'module', plugins: ['jsx'] }).program.body
    .find(node => node.type === 'ExportDefaultDeclaration').declaration.body.body;
}
const initializer = (source, body, name) => {
  const node = body.flatMap(line => line.declarations || []).find(item => item.id.name === name).init;
  return source.slice(node.start, node.end);
};
const cardSource = read('AiLocalAccountCard.jsx');
const cardBody = componentBody(cardSource);

test('the supplier grid shows detected local accounts before API providers', () => {
  const workspace = read('AiToolsWorkspace.jsx');
  const home = read('AiProviderHome.jsx');
  assert.match(workspace, /snapshot && selectedTab === 'providers' && <AiProviderHome/);
  assert.match(workspace, /\{snapshot && <>[\s\S]*?\{providerHome\}/);
  assert.doesNotMatch(workspace, /!snapshot\.membership\.activated \? <>\{providerHome\}/);
  assert.match(home, /@container space-y-3">[\s\S]*?grid gap-3 @min-\[58rem\]:grid-cols-2">[\s\S]*?\{accountRows\.map\(row => <AiLocalAccountCard[\s\S]+\{visible\.map\(provider/);
  assert.match(home, /refreshLocal\(true\)/);
  const snapshot = { membership: { activated: false }, capabilities: ['local_accounts_list', 'codex_account_quota', 'codex_account_models', 'claude_account_usage', 'provider_save', 'config_preview'] };
  for (const command of snapshot.capabilities.slice(0, -1)) assert.equal(aiToolsCan(snapshot, command), true);
  assert.equal(aiToolsCan(snapshot, 'provider_save'), true);
  assert.equal(aiToolsCan(snapshot, 'config_preview'), false);
  assert.equal(aiToolsCan({ capabilities: [] }, 'local_accounts_list'), false);
});

test('only the native Codex and Claude Code cards stay hidden across searches and refreshes', () => {
  const home = read('AiProviderHome.jsx');
  const body = componentBody(home);
  const predicates = ['accountRows', 'visible', 'showChatGpt'].map(name => name + ': ' + initializer(home, body, name)).join(', ');
  const providers = [{ name: 'Codex API' }, { name: 'Claude Code API' }];
  const local = { rows: ['codex', 'claude', 'claude-desktop', 'gemini'].map(toolId => ({ toolId, accounts: [{ label: toolId + '@example.com' }] })) };
  const view = needle => runInNewContext('({' + predicates + '})', {
    active: true, can: () => true, tr: text => text, canListAccounts: true, accountLabel: id => id === 'claude' ? 'Claude Code' : id, needle, local, providers, ordered:providers,
  });
  assert.deepEqual(view('').accountRows.map(row => row.toolId), ['claude-desktop', 'gemini']);
  assert.equal(view('chatgpt').showChatGpt, true);
  for (const term of ['codex', 'claude code']) {
    assert.equal(view(term).accountRows.length, 0);
    assert.equal(view(term).visible.length, 1);
  }
  local.rows = local.rows.map(row => ({ ...row, accounts: [{ label: 'refreshed@example.com' }] }));
  assert.deepEqual(view('refreshed@').accountRows.map(row => row.toolId), ['claude-desktop', 'gemini']);
  assert.deepEqual(view('').visible, providers);
  assert.match(home, /<AiChatGptAccountCard active=\{active\}/);
});

test('automatic scans run once per visit and discard stale results and non-detected tools', async () => {
  const source = read('useLocalAiAccounts.js');
  const body = componentBody(source);
  const effect = body.find(node => node.expression?.callee?.name === 'useEffect').expression.arguments[0];
  const queued = [], requests = [], pending = [];
  let state = { rows: [], loading: true, error: false };
  const evaluate = runInNewContext('const refresh = ' + initializer(source, body, 'refresh') + '; ({ refresh, mount: ' +
    source.slice(effect.start, effect.end) + ' });', {
    active: true,
    sequence: { current: { value: 0 } },
    useCallback: callback => callback,
    queueMicrotask: task => queued.push(task),
    setState: next => { state = typeof next === 'function' ? next(state) : next; },
    onRequest: (command, args) => {
      requests.push({ command, ...args });
      return new Promise(resolve => pending.push(resolve));
    },
  });
  evaluate.mount()();
  const cleanup = evaluate.mount();
  queued.forEach(task => task());
  assert.deepEqual(requests, [{ command: 'local_accounts_list' }]);
  const refresh = evaluate.refresh(true);
  assert.deepEqual(requests.at(-1), { command: 'local_accounts_list', force: true });
  const codex = { toolId: 'codex', status: 'signed-in', accounts: [{ method: 'chatgpt', label: 'test@example.com' }] };
  const gemini = { toolId: 'gemini', status: 'configured', accounts: [{ method: 'oauth' }] };
  const unavailable = { toolId: 'claude', status: 'unavailable', accounts: [] };
  pending[1]({ ok: true, tools: [codex, gemini, unavailable], checkedAt: 2 });
  await refresh;
  pending[0]({ ok: true, tools: [], checkedAt: 1 });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state.rows, [codex, gemini]);
  assert.equal(state.loading, false);

  const abandoned = evaluate.refresh(true);
  cleanup();
  pending[2]({ ok: false });
  await abandoned;
  assert.deepEqual(state.rows, [codex, gemini]);
  assert.equal(state.error, false);
  assert.doesNotMatch(source, /setInterval|setTimeout|localStorage|sessionStorage/);
});

test('Codex quota and model data are shown only for the account on the card', async () => {
  const QUOTA_COMMAND = 'codex_account_quota', MODELS_COMMAND = 'codex_account_models', CLAUDE_USAGE = 'claude_account_usage';
  const requests = [];
  let reads = {}, selected = '';
  const codexAccount = { method: 'chatgpt', label: 'test@example.com' };
  const result = {
    [QUOTA_COMMAND]: { ok: true, accountLabel: 'other@example.com', windows: [{ durationMinutes: 300, usedPercent: 17, resetsAt: 200 }] },
    [MODELS_COMMAND]: { ok: true, accountLabel: codexAccount.label, models: [{ id: 'actual-model-id', displayName: 'Actual model', isDefault: true }] },
  };
  const fetch = runInNewContext('(' + initializer(cardSource, cardBody, 'read') + ')', {
    QUOTA_COMMAND, MODELS_COMMAND, CLAUDE_USAGE, codexAccount, disabled: false,
    pending: { current: new Map() }, setReads: next => { reads = next(reads); }, setModel: next => { selected = next(selected); },
    onRequest: async (command, args) => { requests.push({ command, ...args }); return result[command]; },
  });
  await fetch(QUOTA_COMMAND);
  assert.equal(reads[QUOTA_COMMAND].error, true);
  assert.equal(reads[QUOTA_COMMAND].value, undefined);
  result[QUOTA_COMMAND].accountLabel = codexAccount.label;
  await fetch(QUOTA_COMMAND);
  await fetch(MODELS_COMMAND);
  assert.equal(reads[QUOTA_COMMAND].value[0].usedPercent, 17);
  assert.equal(selected, 'actual-model-id');
  assert.deepEqual(requests, [{ command: QUOTA_COMMAND }, { command: QUOTA_COMMAND }, { command: MODELS_COMMAND }]);
  assert.match(cardSource, /used: window\.usedPercent/);
  assert.match(cardSource, /<AiCompactQuotaMetrics metrics=\{quotaMetrics\}/);
});

test('native accounts hand off to API presets and only Claude OAuth can open Claude usage', () => {
  assert.deepEqual(NATIVE_ACCOUNT_PRESETS, { codex: 'openai', claude: 'anthropic', gemini: 'gemini' });
  assert.match(read('AiProviderForm.jsx'), /applyProviderPreset\(initial, initialPreset\), model: initialModel/);
  assert.match(cardSource, /onConfigureApi\(row\.toolId, modelOptions\.some/);
  assert.match(cardSource, /row\.toolId === 'claude' && row\.accounts\.some\(account => account\.method === 'oauth'\) && can\(CLAUDE_USAGE\)/);
  assert.doesNotMatch(cardSource, /app_model_apply|provider_save|rawOutput/);
});

test('API suppliers and app model settings remain accessible without enabling external tools', () => {
  const allowed = ['snapshot', 'provider_save', 'provider_remove', 'provider_test', 'provider_probe', 'models_list', 'quota_query',
    'app_model_get', 'app_model_apply', 'app_model_restore'];
  const advanced = ['config_status', 'config_preview', 'config_apply', 'projects_snapshot', 'skills_list', 'router_status', 'router_start'];
  const snapshot = { membership: { activated: false }, capabilities: [...allowed, ...advanced] };
  for (const command of allowed) assert.equal(aiToolsCan(snapshot, command), true, command);
  for (const command of advanced) assert.equal(aiToolsCan(snapshot, command), false, command);
  assert.equal(aiToolsCan(snapshot, 'config_apply', { restoring: true }), true);

  const home = read('AiProviderHome.jsx');
  assert.match(home, /\{canSaveProvider && <button type="button" onClick=\{\(\) => onAdd\(member \? toolId : undefined\)\}/);
  assert.match(home, /\{can\('app_model_apply'\) && <button/);
  assert.equal((read('AiToolsWorkspace.jsx').match(/\{providerHome\}/g) || []).length, 1);
});
