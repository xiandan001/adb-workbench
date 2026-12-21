import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'rolldown/utils';
import {
  WORKBENCH_CENTER_PAGES_KEY, centerPage, getWorkbenchCenter, nextWorkbenchCenterPage,
  readWorkbenchCenterPages, rememberWorkbenchCenterPage,
} from '../src/shared/workbenchCenters.js';

test('centers use the original leaf routes and default to the first visible tab', () => {
  const groups = [
    ['test-center', '测试中心', ['quality', 'tasks', 'artifacts'], ['质量', '任务', '产物']],
    ['diagnostics-center', '诊断中心', ['troubleshoot', 'performance', 'perfetto'], ['问题排查', '性能监控', 'Perfetto']],
    ['ai-center', 'AI 中心', ['ai-workspace', 'ai-tools'], ['AI 工作区', '工具管理']],
  ];
  for (const [id, title, leaves, labels] of groups) {
    assert.equal(centerPage(id), leaves[0]);
    for (const leaf of leaves) {
      const center = getWorkbenchCenter(leaf);
      assert.equal(center.id, id);
      assert.equal(center.title, title);
      assert.deepEqual(center.pages.map(page => page.id), leaves);
      assert.deepEqual(center.pages.map(page => page.label), labels);
    }
  }
  for (const page of ['logs', 'devices', 'firmware', 'serial', 'ssh', 'member', 'settings', 'test-center']) {
    assert.equal(getWorkbenchCenter(page), null);
  }
  assert.equal(centerPage('__proto__'), null);
});

test('each center remembers a separate actual leaf without replacing the others', () => {
  const disk = new Map(), writes = [];
  const storage = {
    getItem: key => disk.get(key),
    setItem: (key, value) => { disk.set(key, value); writes.push(key); },
  };
  let pages = readWorkbenchCenterPages(storage);
  for (const leaf of ['tasks', 'performance', 'ai-tools', 'firmware', 'logs', 'ai-tools']) {
    pages = rememberWorkbenchCenterPage(pages, leaf, storage);
  }
  assert.deepEqual(writes, Array(3).fill(WORKBENCH_CENTER_PAGES_KEY));
  assert.deepEqual(readWorkbenchCenterPages(storage), pages);
  assert.equal(centerPage('test-center', pages), 'tasks');
  assert.equal(centerPage('diagnostics-center', pages), 'performance');
  assert.equal(centerPage('ai-center', pages), 'ai-tools');
});

test('bad storage and wrong-center routes cannot break fallback or session memory', () => {
  for (const bad of ['{', 'null', '[]', 'false', 'x'.repeat(4097)]) {
    assert.deepEqual(readWorkbenchCenterPages({ getItem: () => bad }), {});
  }
  const mixed = readWorkbenchCenterPages({ getItem: () =>
    '{"test-center":"performance","diagnostics-center":"performance","ai-center":"logs","__proto__":{"member":true}}' });
  assert.deepEqual(mixed, { 'diagnostics-center': 'performance' });
  assert.equal(centerPage('test-center', mixed), 'quality');
  assert.equal(centerPage('ai-center', mixed), 'ai-workspace');
  const blocked = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); } };
  const session = rememberWorkbenchCenterPage(readWorkbenchCenterPages(blocked), 'artifacts', blocked);
  assert.equal(centerPage('test-center', session), 'artifacts');
  assert.deepEqual(readWorkbenchCenterPages(blocked), {});
});

test('arrow keys and Home/End stay in the active center', () => {
  const center = getWorkbenchCenter('quality');
  assert.equal(nextWorkbenchCenterPage(center, 'quality', 'ArrowLeft'), 'artifacts');
  assert.equal(nextWorkbenchCenterPage(center, 'artifacts', 'ArrowRight'), 'quality');
  assert.equal(nextWorkbenchCenterPage(center, 'tasks', 'End'), 'artifacts');
  assert.equal(nextWorkbenchCenterPage(center, 'tasks', 'Home'), 'quality');
  assert.equal(nextWorkbenchCenterPage(center, 'tasks', 'Tab'), null);
  assert.equal(nextWorkbenchCenterPage(center, 'performance', 'Home'), null);
  const diagnostics = getWorkbenchCenter('performance');
  assert.equal(nextWorkbenchCenterPage(diagnostics, 'performance', 'ArrowRight'), 'perfetto');
  assert.equal(nextWorkbenchCenterPage(diagnostics, 'perfetto', 'ArrowLeft'), 'performance');
  assert.equal(nextWorkbenchCenterPage(diagnostics, 'perfetto', 'ArrowRight'), 'troubleshoot');
  assert.equal(nextWorkbenchCenterPage(diagnostics, 'performance', 'End'), 'perfetto');
});

test('the actual tab component selects pages with clicks and unmodified keys', () => {
  const source = readFileSync(new URL('../src/components/WorkbenchCenterTabs.jsx', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace('export default function', 'function');
  const code = transformSync('WorkbenchCenterTabs.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } }).code;
  const glyphs = Object.fromEntries(['Activity', 'ClipboardCheck', 'ClipboardList', 'FolderOpen', 'Gauge',
    'ShieldCheck', 'SlidersHorizontal', 'Sparkles'].map(name => [name, 'icon']));
  const render = runInNewContext(`(function(){${code};return WorkbenchCenterTabs;})()`, {
    ...glyphs, jsx: (type, props, ...children) => ({ type, props, children }),
    isDarkTheme: () => true, nextWorkbenchCenterPage,
  });
  const changes = [], focused = [], intents = [];
  const tree = render({ center: getWorkbenchCenter('tasks'), activeTab: 'tasks', onChange: leaf => changes.push(leaf),
    onIntent: leaf => intents.push(leaf) });
  assert.equal(tree.props.role, 'tablist');
  assert.equal(tree.props['aria-label'], '测试中心');
  assert.equal(tree.props.className, 'workbench-tabs');
  assert.equal(tree.props['data-dark'], true);
  const [buttons] = tree.children;
  for (const button of buttons) {
    const page = button.props['data-center-page'];
    assert.equal(button.props.id, 'workbench-center-tab-' + page);
    assert.equal(button.props['aria-controls'], 'workbench-center-panel');
    assert.equal(button.props['aria-selected'], page === 'tasks');
    assert.equal(button.props.tabIndex, page === 'tasks' ? 0 : -1);
    assert.equal(button.children[0].props['aria-hidden'], 'true');
  }
  buttons[0].props.onPointerEnter();
  buttons[2].props.onFocus();
  assert.deepEqual(intents, ['quality', 'artifacts']);
  buttons[0].props.onClick();
  let prevented = 0;
  const event = {
    target: { closest: () => ({ dataset: { centerPage: 'tasks' } }) },
    currentTarget: { ownerDocument: { getElementById: id => ({ focus: () => focused.push(id) }) } },
    key: 'ArrowRight', preventDefault() { prevented++; },
  };
  tree.props.onKeyDown({ ...event, altKey: true });
  tree.props.onKeyDown(event);
  assert.equal(prevented, 1);
  assert.deepEqual(changes, ['quality', 'artifacts']);
  assert.deepEqual(focused, ['workbench-center-tab-artifacts']);
});

test('the standalone Perfetto page keeps the target binding, and is available without a connected device', () => {
  const source = readFileSync(new URL('../src/components/PerfettoPage.jsx', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace('export default function', 'function');
  const code = transformSync('PerfettoPage.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } }).code;
  const render = runInNewContext(`(function(){${code};return PerfettoPage;})()`, {
    jsx: (type, props, ...children) => ({ type, props, children }), tr: text => text, useLocale() {},
    isDarkTheme: () => true, SelectMenu: 'device-picker', PerformanceTrace: 'trace',
    isHarmonyDevice: device => device.id.startsWith('hdc:'), displayDeviceId: device => device.id, deviceStatusLabel: text => text,
  });
  const target = { id: 'D1', status: 'device', generation: 3, transportId: 'T4', serverSession: 'S5', proof: { assetKey: 'asset' } };
  const changes = [], props = { devices: [target, { id: 'D2', status: 'unauthorized' }, { id: 'hdc:D3', status: 'device' }],
    panel: { scene: 'boot', seconds: 30 }, activeDeviceId: 'D1', deviceNames: { asset: 'Board' }, onActiveDeviceChange: id => changes.push(id) };
  const view = render(props).children[0];
  assert.equal(view.type, 'trace');
  assert.equal(view.props.deviceId, 'D1');
  assert.equal(view.props.online, true);
  assert.equal(view.props.panel, props.panel);
  assert.deepEqual(JSON.parse(view.props.connection), [3, 'T4', 'S5']);
  const selector = view.props.deviceSelector.props;
  assert.match(selector.options[0].label, /Board.*D1/);
  assert.deepEqual(Array.from(selector.options, opt => opt.disabled), [false, true, true]);
  const offline = render({ ...props, devices: [] }).children[0];
  assert.equal(offline.type, 'trace');
  assert.equal(offline.props.deviceId, 'D1');
  assert.equal(offline.props.online, false);
  assert.equal(offline.props.deviceSelector.props.options[0].disabled, true);
  const empty = render({ ...props, devices: [], activeDeviceId: '' }).children[0];
  assert.equal(empty.type, 'trace');
  assert.equal(empty.props.deviceSelector.props.disabled, true);
  assert.deepEqual(changes, []);
  selector.onChange('D1');
  assert.deepEqual(changes, ['D1']);
});
