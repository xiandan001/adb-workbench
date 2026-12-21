import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from '@babel/parser';
import { transformSync } from 'rolldown/utils';
import * as stateHelpers from '../src/components/AiWorkspaceState.js';
import * as flowHelpers from '../src/components/AiWorkspaceFlow.js';

const tr = (source, params = {}) => source.replace(/\{(\d+)\}/g, (all, key) => params[key] ?? all);
const theme = { card: '', input: '', text: '', textMuted: '', button: { primary: 'primary-action', secondary: 'secondary-action' } };
const walk = value => !value || typeof value !== 'object' ? [] : [value, ...[value.props?.children].flat(Infinity).flatMap(walk)];
const content = value => typeof value === 'string' || typeof value === 'number' ? String(value) : !value || typeof value !== 'object' ? '' : [value.props?.children].flat(Infinity).map(content).join('');
const primary = tree => walk(tree).filter(node => node.type === 'button' && node.props.className?.includes('primary-action'));
const action = (tree, label) => walk(tree).find(node => node.type === 'button' && content(node) === label);

function harness(mode = 'analysis', overrides = {}) {
  const calls = [];
  const current = { ...stateHelpers.createWorkspaceCase(mode, '', 'case-fixture'), question: 'Investigate fixture', text: 'Synthetic material', ...overrides };
  const state = { mode, current, cases: Object.fromEntries(stateHelpers.AI_WORKSPACE_MODES.map(key => [key, key === mode ? current : stateHelpers.createWorkspaceCase(key, '', `fixture-${key}`)])),
    sources: { entitled: true, sources: [], checks: [{ id: 'device_info', label: 'Identity' }, { id: 'app_process', label: 'Application process' }] },
    entitled: true, memberEntitled: true, loading: false, reportBusy: '', history: [], casebook: [],
  };
  for (const method of ['setMode', 'edit', 'refresh', 'reset', 'collectAndReview', 'analyze', 'retryOriginal', 'generate', 'save', 'refreshBasket', 'toggleBasketItem', 'removeBasketItem', 'clearBasket']) {
    state[method] = value => calls.push({ method, value });
  }
  let forwarded;
  const runtime = { ...stateHelpers, ...flowHelpers, tr, useLocale() {}, formatNumber: String, formatDateTime: () => 'fixture time',
    AiWorkspaceChat: ({children,...props}) => ({type:'AiWorkspaceChat',props:{...props,children:[children[0](null)]}}),
    useEffect() {}, useMemo: read => read(), TextEncoder, useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}], useRef: current => ({ current }),
    isDarkTheme: () => false, useAiMaterialBudget: () => ({ summary: { status: 'ready' } }), useAiWorkspace: props => { forwarded = props; return state; },
    requestAnimationFrame() {}, setTimeout, clearTimeout, Fragment: 'fragment',
    jsx: (type, props, ...children) => typeof type === 'function' ? type({ ...props, children }) : ({ type, props: { ...props, children } }),
  };
  function load(name) {
    const source = fs.readFileSync(new URL(`../src/components/${name}.jsx`, import.meta.url), 'utf8');
    for (const node of parse(source, { sourceType: 'module', plugins: ['jsx'] }).program.body) {
      if (node.type === 'ImportDeclaration') for (const item of node.specifiers) if (!(item.local.name in runtime)) runtime[item.local.name] = item.local.name;
    }
    // This harness calls the component body directly, without React's memo wrapper.
    const plain = source.replace(/^import .+;\r?\n/gm, '').replace(`export default memo(${name});`, '')
      .replace('export default function ', 'function ').replace(/export function /g, 'function ');
    return vm.runInNewContext(`(function(){${transformSync(name + '.jsx', plain, { jsx: { runtime: 'classic', pragma: 'jsx', pragmaFrag: 'Fragment' } }).code};return ${name};})()`, runtime);
  }
  for (const name of ['AiWorkspaceHandoff', 'AiWorkspaceMaterials', 'AiWorkspaceDiagnostics', 'AiWorkspaceEvidence']) runtime[name] = load(name);
  const Component = load('AiWorkspace');
  const render = props => Component({ theme, devices: [{ id: 'device-a', status: 'device' }], ...props });
  return { state, calls, render, component: name => runtime[name], forwarded: () => forwarded };
}

const preview = () => ({ id: 'preview-fixture', question: 'Frozen fixture question', entries: [{ id: 'E1', source: 'text', text: 'Frozen evidence' }], bytes: 16, expiresAt: new Date(Date.now() + 60000).toISOString() });

test('history is an anchored popover in all three modes and new conversation is not a refresh icon', () => {
  for (const mode of ['analysis', 'diagnose', 'task']) {
    const h = harness(mode);
    const tree = h.render();
    const trigger = action(tree, '历史记录');
    const panel = walk(tree).find(node => node.props.id === 'ai-workspace-tools');
    assert.equal(trigger.props.popoverTarget, panel.props.id);
    assert.equal(trigger.props['aria-controls'], panel.props.id);
    assert.equal(panel.props.popover, 'auto');
    assert.equal(panel.props.role, 'dialog');
    assert.equal(trigger.props['aria-expanded'], false);
    const create = action(tree, '新建');
    assert.ok(walk(create).some(node => node.type === 'MessageSquarePlus'));
    create.props.onClick();
    assert.equal(h.calls.at(-1).method, 'reset');
  }
});

test('material analysis renders one compact action, no nested tabs, and no device or application selector', () => {
  const h = harness(), modeRequest = { mode: 'analysis', requestId: 'fixture' }, onModeChange = () => {};
  const tree = h.render({ modeRequest, onModeChange });
  assert.equal(walk(tree).filter(node => node.props.role === 'tablist' || node.props.role === 'tab').length, 0);
  assert.equal(walk(tree).filter(node => node.type === 'SelectMenu' || node.type === 'ApplicationPicker').length, 0);
  assert.equal(primary(tree).length, 1); assert.equal(content(primary(tree)[0]), '查看并确认发送');
  assert.equal(walk(tree).find(node => node.type === 'textarea').props.rows, 2);
  assert.equal(h.forwarded().modeRequest, modeRequest); assert.equal(h.forwarded().onModeChange, onModeChange);
  assert.deepEqual(h.calls, []);
  primary(tree)[0].props.onClick(); assert.deepEqual(h.calls.map(call => call.method), ['collectAndReview']);
});

test('prepared preview keeps only its send gate, not a second collection action', () => {
  const h = harness('analysis', { preview: preview(), preparing: false });
  const tree = h.render(); assert.equal(primary(tree).length, 1); assert.equal(content(primary(tree)[0]), '查看并确认发送');
  primary(tree)[0].props.onClick(); assert.equal(h.calls.at(-1).method, 'analyze');
  assert.equal(walk(tree).filter(node => node.props['data-ai-preview-details'] !== undefined).length, 1);
  assert.doesNotMatch(content(tree), /继续前检查|当前处理步骤/);
});

test('format failure exposes one original-material retry and a material inspection action', () => {
  const h = harness('analysis', { preview: preview(), error: 'Synthetic malformed reply', errorCode: 'invalid_output' });
  const tree = h.render(); assert.equal(primary(tree).length, 1); assert.equal(content(primary(tree)[0]), '用原材料重试');
  assert.ok(action(tree, '查看材料')); assert.equal(walk(tree).filter(node => node.type === 'AiWorkspaceReport').length, 0);
  assert.deepEqual(h.calls, []); primary(tree)[0].props.onClick(); assert.equal(h.calls.at(-1).method, 'retryOriginal');
});

test('expired preview offers an enabled explicit recovery without collecting or sending on render', () => {
  const h = harness('analysis', { preview: { ...preview(), expiresAt: new Date(0).toISOString() } });
  const tree = h.render(); assert.equal(primary(tree).length, 1); assert.equal(content(primary(tree)[0]), '用原材料重新核对');
  assert.equal(primary(tree)[0].props.disabled, false); assert.deepEqual(h.calls, []);
  primary(tree)[0].props.onClick(); assert.equal(h.calls.at(-1).method, 'retryOriginal');
});

test('changed basket and missing device material offer bounded, actionable recovery paths', () => {
  const basket = harness('analysis', { preview: preview(), errorCode: 'AI_BASKET_CHANGED', error: 'Synthetic basket changed' });
  const tree = basket.render(); assert.equal(primary(tree).length, 1); assert.equal(content(primary(tree)[0]), '刷新材料并重新选择');
  primary(tree)[0].props.onClick(); assert.deepEqual(basket.calls.map(call => call.method), ['refreshBasket']);
  const device = harness('diagnose', { deviceId: 'device-a', preview: preview(), errorCode: 'AI_MATERIAL_UNAVAILABLE', error: 'Synthetic unavailable' });
  const deviceTree = device.render(); assert.equal(primary(deviceTree).length, 1); assert.equal(content(primary(deviceTree)[0]), '重新准备设备检查');
  primary(deviceTree)[0].props.onClick(); assert.equal(device.calls.at(-1).method, 'edit');
  assert.deepEqual(Array.from(device.calls.at(-1).value.checks), ['device_info', 'logcat_snapshot']);
});

test('application selection appears only for explicit application checks', () => {
  const h = harness('diagnose', { deviceId: 'device-a', checks: ['device_info'] });
  assert.equal(walk(h.render()).filter(node => node.type === 'ApplicationPicker').length, 0);
  h.state.current.checks = ['app_process'];
  const tree = h.render(); assert.equal(walk(tree).filter(node => node.type === 'ApplicationPicker').length, 1);
  assert.equal(primary(tree)[0].props.disabled, true);
});

test('selected material summary excludes unselected saved items and preserves explicit checkbox control', () => {
  const h = harness('analysis', { text: '', basketItems: [{ id: 'one', title: 'One', createdAt: new Date().toISOString(), origin: 'log' }, { id: 'two', title: 'Two', createdAt: new Date().toISOString(), origin: 'log' }], basketItemIds: ['two'] });
  const tree = h.render();
  const summary = walk(tree).find(node => node.type === 'details' && node.props['data-ai-material-details'] !== undefined).props.children[0];
  assert.match(content(summary), /已选择 1 份材料/); assert.match(content(summary), /Two/); assert.doesNotMatch(content(summary), /One/);
  const checkboxes = walk(tree).filter(node => node.type === 'input' && node.props.type === 'checkbox');
  assert.deepEqual(checkboxes.map(node => node.props.checked), [false, true]);
  checkboxes[0].props.onChange(); assert.deepEqual(h.calls.at(-1), { method: 'toggleBasketItem', value: 'one' });
});

test('adjusting materials in chat exposes the inputs directly without a second disclosure', () => {
  const reportView = { report: { id: 'turn', preview: preview(), result: {} }, reportRef: { turnId: 'turn' } };
  const h = harness('analysis', { reportView, editBase: { reportView },
    basketItems: [{ id: 'one', title: 'One', origin: 'log' }], basketItemIds: ['one'] });
  const chat = walk(h.render()).find(node => node.type === 'AiWorkspaceChat');
  assert.equal(chat.props.editing, true);
  const options = chat.props.renderOptions();
  assert.doesNotMatch(content(options), /查看与调整/);
  assert.ok(!walk(options).some(node => node.props['data-ai-material-details'] !== undefined));
  const input = walk(options).find(node => node.type === 'AiContextTextInput');
  assert.equal(input.props.value, 'Synthetic material');
  assert.equal(input.props.disabled, false);
  const checkbox = walk(options).find(node => node.type === 'input' && node.props.type === 'checkbox');
  assert.equal(checkbox.props.checked, true);
  checkbox.props.onChange();
  assert.deepEqual(h.calls, [{ method: 'toggleBasketItem', value: 'one' }]);
});

test('opening a historical report is not overridden by a newer preview, and no send action is exposed', () => {
  const h = harness('analysis', { preview: preview(), preparing: false, reportView: { report: { id: 'older', preview: { ...preview(), id: 'older-preview' }, result: {} }, reportRef: { historyId: 'older' } } });
  const tree = h.render(), report = walk(tree).find(node => node.type === 'AiWorkspaceReport');
  assert.equal(report.props.preview.id, 'older-preview'); assert.equal(report.props.readOnly, true);
  assert.equal(primary(tree).length, 0); assert.deepEqual(h.calls, []);
});
