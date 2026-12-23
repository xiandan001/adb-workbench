import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '@babel/parser';
import { runInNewContext } from 'node:vm';
import { aiToolsCan } from '../src/components/ai-tools/aiToolsModel.js';
import { tr, preloadLanguage } from '../src/shared/i18n.js';

const message = '选择「应用于本应用」可切换卓控台的 AI 模型。「使用」会应用到当前所选的外部工具。';
const source = readFileSync(new URL('../src/components/ai-tools/AiToolsWorkspace.jsx', import.meta.url), 'utf8');

test('the AI tools header groups refresh and disable, and the closed view can enable the module again', () => {
  const component = (code, name) => parse(code, { sourceType: 'module', plugins: ['jsx'] }).program.body
    .find(node => node.type === 'FunctionDeclaration' && node.id.name === name);
  const section = component(source, 'AiToolsWorkspace').body.body.find(node => node.type === 'ReturnStatement').argument;
  const header = section.children.find(node => node.type === 'JSXElement');
  const markup = source.slice(header.start, header.end);
  assert.match(markup, /<h2[^>]*>.*AI 工具/);
  assert.match(markup, /disabled=\{loading\} onClick=\{refreshAll\}/);
  assert.match(markup, /onClick=\{onDisable\}[^>]*>.*关闭工具管理模块/);

  const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /关闭工具管理模块/);
  assert.match(app, /<AiToolsWorkspace[^>]+onDisable=\{toggleTools\}/);
  assert.match(app, /onClick=\{toggleTools\}[^>]*>\s*\{tr\('启用工具管理模块'\)/);
  const toggle = component(app, 'App').body.body.flatMap(node => node.declarations || [])
    .find(node => node.id.name === 'toggleTools').init;
  const storage = new Map([['account', 'retained']]);
  const context = { useCallback: fn => fn, toolsEnabled: true, tr, showToast: message => { context.error = message; },
    localStorage: { setItem: (key, value) => storage.set(key, value) }, setToolsEnabled: next => { context.toolsEnabled = next; } };
  const click = () => runInNewContext(app.slice(toggle.start, toggle.end), context)();
  click(); assert.equal(context.toolsEnabled, false); assert.equal(storage.get('ai.optional-tools'), 'off');
  click(); assert.equal(context.toolsEnabled, true); assert.equal(storage.get('ai.optional-tools'), 'on');
  context.localStorage.setItem = () => { throw new Error('read-only'); };
  click(); assert.equal(context.toolsEnabled, true); assert.ok(context.error);
  assert.equal(storage.get('account'), 'retained');
});

test('AI tools explains the app model action and the external tool action before all tabs', () => {
  const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
  const workspace = ast.program.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'AiToolsWorkspace');
  const section = workspace.body.body.find(node => node.type === 'ReturnStatement').argument;
  const content = section.children.filter(node => node.type !== 'JSXText');
  const notice = content[1];
  assert.equal(notice.type, 'JSXElement');
  assert.equal(notice.openingElement.name.name, 'p');
  assert.equal(notice.openingElement.attributes.find(attribute => attribute.name?.name === 'role')?.value?.value, 'note');
  const markup = source.slice(notice.start, notice.end);
  assert.ok(markup.includes("tr('卓控台与外部工具独立配置，切换前请核对目标。')"));
  const home = readFileSync(new URL('../src/components/ai-tools/AiProviderHome.jsx', import.meta.url),'utf8');
  assert.match(home, /tr\('用于 \{0\}',\{0:selected.label\}\)/);
  assert.match(home, /onAppModelApply\(provider.id, provider.model\)[\s\S]+?用于卓控台/);
  assert.match(home, /onRequest\('config_preview', \{ toolId, providerId: provider.id \}\)/);
  assert.match(markup, /<Info[^>]+aria-hidden="true"/);
  assert.match(markup, /isDark/);
  assert.doesNotMatch(markup, /onClick|role="alert"|className="hidden|dismiss/);
});

test('AI tools scope notice uses all five app languages and the localized brand', async () => {
  await Promise.all(['en-US', 'zh-TW', 'ja-JP', 'ko-KR'].map(preloadLanguage));
  assert.equal(tr(message, {}, 'zh-CN'), message);
  const expected = {
    'en-US': 'Choose “Use in this app” to switch Veylo’s AI model. “Use” applies the provider to the selected external tool.',
    'zh-TW': '選擇「套用於本應用程式」可切換卓控臺的 AI 模型。「使用」會套用至目前選取的外部工具。',
    'ja-JP': '「このアプリで使用」で Veylo の AI モデルを切り替えられます。「使用」は選択中の外部ツールに適用します。',
    'ko-KR': '“이 앱에서 사용”으로 Veylo의 AI 모델을 전환할 수 있습니다. “사용”은 현재 선택한 외부 도구에 적용됩니다.',
  };
  for (const [locale, translation] of Object.entries(expected)) assert.equal(tr(message, {}, locale), translation, locale);
});

test('a model switch and recovery ignore stale reads and do not change external tool defaults', async () => {
  const workspace = parse(source, { sourceType: 'module', plugins: ['jsx'] }).program.body
    .find(node => node.type === 'FunctionDeclaration' && node.id.name === 'AiToolsWorkspace');
  const names = ['readAppModel', 'changeAppModel', 'applyAppModel'];
  const declarations = workspace.body.body.flatMap(node => node.declarations || [])
    .filter(node => names.includes(node.id.name)).map(node => source.slice(node.start, node.end));
  const requests = [];
  const values = [];
  const errors = [];
  const pending = [];
  const provider = { providerId: 'p1', model: 'gemini-model', name: 'Gemini', protocol: 'gemini', host: 'example.com' };
  const snapshotRef = { current: { membership: { activated: true }, capabilities: ['app_model_get', 'app_model_apply', 'app_model_restore'] } };
  const request = (command, args) => {
    requests.push({ command, ...args });
    return new Promise(resolve => pending.push(resolve));
  };
  const callbacks = runInNewContext('const ' + declarations.join(', ') + '; ({ ' + names.join(', ') + ' });', {
    tr: text => text, useCallback: callback => callback, request, requestRef: { current: request }, snapshotRef, aiToolsCan,
    activeRef: { current: true }, alive: { current: true }, appModelMutation: { current: false }, appModelLoadingTicket: { current: { value: 0 } },
    setAppModel: value => values.push(value), setAppModelError: error => errors.push(error), setAppModelBusy() {}
  });
  const staleRead = callbacks.readAppModel();
  const apply = callbacks.applyAppModel(provider.providerId, provider.model);
  await callbacks.applyAppModel(provider.providerId, 'different-model');
  pending[1]({ ok: true, appModel: provider });
  await apply;
  pending[0]({ ok: true, appModel: null });
  await staleRead;
  assert.deepEqual(values, [provider]);
  assert.deepEqual(requests, [{ command: 'app_model_get' }, { command: 'app_model_apply', providerId: 'p1', model: 'gemini-model' }]);

  snapshotRef.current.membership.activated = false;
  const basicApply = callbacks.applyAppModel(provider.providerId, provider.model);
  assert.equal(requests.at(-1).command, 'app_model_apply');
  pending.at(-1)({ ok: true, appModel: provider });
  await basicApply;
  const restore = callbacks.changeAppModel('app_model_restore');
  assert.equal(requests.at(-1).command, 'app_model_restore');
  pending.at(-1)({ ok: true, appModel: null });
  await restore;
  assert.deepEqual(values, [provider, provider, null]);
  assert.ok(errors.every(error => error === ''));
});
