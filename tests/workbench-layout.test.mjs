import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
const require = createRequire(import.meta.url);
const { parse } = require('@babel/parser'), traverse = require('@babel/traverse').default, postcss = require('postcss');
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
function declaration(selector, property, media = '', file = 'src/styles/workbenchLayout.css') {
  let result;
  postcss.parse(read(file)).walkRules(rule => {
    if (!rule.selectors.includes(selector)) return;
    if ((rule.parent.type === 'atrule' ? rule.parent.params : '') !== media) return;
    rule.walkDecls(property, node => { result = node.value; });
  });
  return result;
}
test('device grids use available content width and retain original maximum columns and shrinking boundaries', () => {
  const app = read('src/App.jsx');
  assert.match(app, /import '\.\/styles\/workbenchLayout\.css'/);
  assert.match(app, /className="workbench-device-list"/);
  assert.match(app, /<ConnectionHistoryPage entries=\{connectionHistory\}/);
  assert.match(read('src/components/ConnectionHistoryPage.jsx'), /className="workbench-history-grid"/);
  for (const selector of ['.workbench-device-list', '.workbench-history-grid']) {
    assert.equal(declaration(selector, 'grid-template-columns'), 'minmax(0, 1fr)');
  }
  assert.match(app, /className="workbench-device-grid"/);
  assert.equal(declaration('.workbench-device-grid', 'container'), 'device-grid / inline-size');
  assert.equal(declaration('.workbench-device-list', 'grid-template-columns', 'device-grid (min-width: 1150px)'), 'repeat(2, minmax(0, 1fr))');
  assert.equal(declaration('.workbench-device-list', 'grid-template-columns', '(min-width: 1280px)'), undefined);
  assert.equal(declaration('.workbench-history', 'container'), 'history / inline-size');
  assert.equal(declaration('.workbench-history-grid', 'grid-template-columns', 'history (min-width: 600px)'), 'repeat(2, minmax(0, 1fr))');
  assert.equal(declaration('.workbench-history-grid', 'grid-template-columns', 'history (min-width: 920px)'), 'repeat(3, minmax(0, 1fr))');
  assert.equal(declaration('.workbench-device-list', 'gap'), '1.5rem');
  assert.equal(declaration('.workbench-history-grid', 'gap'), '1rem');
  assert.equal(declaration('.workbench-device-list > *', 'min-width'), '0');
  assert.equal(declaration('.workbench-history-card', 'min-width'), '0');
});
test('sidebar uses compact and rail widths while full labels may wrap and navigation scrolls independently', () => {
  const app = read('src/App.jsx');
  const sidebar = read('src/components/WorkbenchSidebar.jsx');
  const sidebarDeclaration = (selector, property) => declaration(selector, property, '', 'src/styles/workbenchSidebar.css');
  assert.match(app, /<WorkbenchSidebar\b[^>]*\blocale=\{locale\}/);
  assert.match(sidebar, /className="workbench-sidebar" data-locale=\{locale\} data-mode=\{mode\}/);
  assert.equal(sidebarDeclaration('.workbench-sidebar', 'width'), '12rem');
  assert.equal(sidebarDeclaration('.workbench-sidebar[data-mode="rail"]', 'width'), '3.5rem');
  assert.equal(sidebarDeclaration('.workbench-sidebar-nav', 'overflow-y'), 'auto');
  assert.equal(sidebarDeclaration('.workbench-sidebar-item', 'align-items'), 'center');
  assert.equal(sidebarDeclaration('.workbench-sidebar-item', 'min-height'), '2.75rem');
  assert.equal(sidebarDeclaration('.workbench-sidebar-label', 'white-space'), 'normal');
  assert.equal(sidebarDeclaration('.workbench-sidebar-label', 'min-width'), '0');
  assert.equal(sidebarDeclaration('.workbench-sidebar-item > svg', 'flex-shrink'), '0');
  assert.equal(sidebarDeclaration('.workbench-sidebar[data-mode="rail"] .workbench-sidebar-label', 'display'), 'none');
  assert.equal(declaration('.workbench-sidebar', 'width', '(min-width: 1024px)'), undefined);
});
test('center and IDE tab bars load the same grouped controls and selection rules independently', () => {
  for (const name of ['WorkbenchCenterTabs', 'DeskIde', 'WorkbenchHome', 'FirmwareWorkspace', 'SettingsCategoryTabs', 'SettingsSoftwareDirectory']) {
    const source = read('src/components/' + name + '.jsx');
    assert.match(source, /import '\.\/WorkbenchTabs\.css'/);
    assert.match(source, /className="[^"]*\bworkbench-tabs\b[^"]*" data-dark=/);
  }
  const get = (selector, property, media) => declaration(selector, property, media, 'src/components/WorkbenchTabs.css');
  assert.equal(get('.workbench-tabs', 'border'), '1px solid var(--line)');
  assert.equal(get('.workbench-tabs', 'border-radius'), '14px');
  assert.equal(get('.workbench-tabs', 'flex-wrap'), 'wrap');
  const button = '.workbench-tabs[data-dark] > button';
  assert.equal(get(button, 'min-height'), '38px');
  assert.equal(get(button + ':is([aria-pressed=true],[aria-selected=true],[aria-current=true])', 'background'), 'var(--tint)');
  assert.equal(get('.workbench-tabs.workbench-tabs-scroll','overflow-x'),'auto');
  assert.equal(get('.workbench-tabs[data-dark] > .workbench-tab-item:has(> [aria-selected=true])','color'),'var(--accent)');
  assert.equal(get(button + ':focus-visible', 'outline'), '2px solid var(--accent)');
  assert.equal(get(button, 'padding-inline', '(max-width:790px)'), '5px');
});
test('center layout retains the main landmark and scopes one panel to the selected tab', () => {
  const app = read('src/App.jsx');
  const names = ['aiCenterActive', 'centerTabs', 'currentCenterTab'];
  const initializers = new Map();
  let onChange;
  traverse(parse(app, { sourceType: 'module', plugins: ['jsx'] }), {
    VariableDeclarator({ node }) {
      if (names.includes(node.id.name)) initializers.set(node.id.name, app.slice(node.init.start, node.init.end));
    },
    JSXOpeningElement({ node }) {
      if (node.name.name !== 'WorkbenchCenterTabs') return;
      const props = new Map(node.attributes.map(attribute => [attribute.name?.name, attribute.value?.expression]));
      assert.equal(props.get('center')?.name, 'centerTabs');
      assert.equal(props.get('activeTab')?.name, 'currentCenterTab');
      const callback = props.get('onChange');
      onChange = app.slice(callback.start, callback.end);
    },
  });
  const initialize = names.map(name => `const ${name} = ${initializers.get(name)};`).join('\n');
  const model = (activeCenter, activeTab, aiWorkspaceMode) => runInNewContext(initialize + '\n({centerTabs, currentCenterTab})',
    { activeCenter, activeTab, aiWorkspaceMode, tr: label => label });
  const testCenter = { id: 'test-center' }, aiCenter = { id: 'ai-center' };
  assert.equal(model(testCenter, 'tasks').centerTabs, testCenter);
  assert.equal(model(testCenter, 'tasks').currentCenterTab, 'tasks');
  assert.equal(model(undefined, 'devices').centerTabs, undefined);
  assert.deepEqual(Array.from(model(aiCenter, 'ai-workspace', 'analysis').centerTabs.pages, page => page.id), ['ai-analysis', 'ai-task', 'ai-tools']);
  assert.equal(model(aiCenter, 'ai-workspace', 'analysis').currentCenterTab, 'ai-analysis');
  assert.equal(model(aiCenter, 'ai-workspace', 'task').currentCenterTab, 'ai-task');
  assert.equal(model(aiCenter, 'ai-tools', 'task').currentCenterTab, 'ai-tools');

  const modes = [], modeRequests = [], routes = [];
  const change = runInNewContext(`(${onChange})`, { setAiWorkspaceMode: mode => modes.push(mode),
    setAiWorkspaceModeRequest: ({ mode }) => modeRequests.push(mode), selectCenterLeaf: page => routes.push(page) });
  for (const page of ['ai-task', 'ai-analysis', 'ai-tools', 'tasks']) change(page);
  assert.deepEqual(modes, ['task', 'analysis']);
  assert.deepEqual(modeRequests, modes);
  assert.deepEqual(routes, ['ai-workspace', 'ai-workspace', 'ai-tools', 'tasks']);
  assert.match(app, /<main ref=\{mainRef\}/);
  assert.match(app, /id=\{activeCenter \? 'workbench-center-panel' : undefined\} role=\{activeCenter \? 'tabpanel' : undefined\}/);
  assert.match(app, /aria-labelledby=\{activeCenter \? `workbench-center-tab-\$\{currentCenterTab\}` : undefined\}/);
});
test('sidebar modes share navigation geometry while retaining readable expanded labels', () => {
  const sidebar = 'src/styles/workbenchSidebar.css';
  const get = (selector, property) => declaration(selector, property, '', sidebar);
  const row = '.workbench-sidebar-item';
  assert.equal(get(row, 'font-size'), '1rem');
  assert.equal(get(row, 'line-height'), '1.5rem');
  assert.equal(get(row, 'padding'), '.625rem 1rem');
  assert.equal(get(row, 'gap'), '.75rem');
  assert.equal(get('.workbench-sidebar-group > .workbench-sidebar-item', 'margin-block-start'), '.25rem');
  assert.equal(get('.workbench-sidebar-group + .workbench-sidebar-group', 'margin-top'), '1rem');
  assert.equal(get('.workbench-sidebar-brand > h1', 'font-size'), '1.25rem');
  assert.equal(get('.workbench-sidebar[data-mode="rail"]', 'width'), '3.5rem');
  assert.equal(get(row, 'min-height'), '2.75rem');
});
test('sidebar keeps only the mode control beside the rail logo and gives footer actions separate rows', () => {
  const sidebar = read('src/components/WorkbenchSidebar.jsx');
  const styles = 'src/styles/workbenchSidebar.css';
  const get = (selector, property) => declaration(selector, property, '', styles);
  const header = sidebar.match(/<div className="workbench-sidebar-brand">[\s\S]*?<\/div>/)?.[0];
  const footer = sidebar.match(/<footer className="workbench-sidebar-footer">[\s\S]*?<\/footer>/)?.[0];
  assert.ok(header && footer);
  assert.match(header, /data-sidebar-toggle=""/);
  assert.doesNotMatch(header, /onFeedback/);
  assert.match(footer, /\{utilityItems\.map\(renderItem\)\}[\s\S]*?className="workbench-sidebar-item"[\s\S]*?onClick=\{onFeedback\}[\s\S]*?workbench-sidebar-status/);
  assert.equal(get('.workbench-sidebar-brand', 'min-height'), '4.75rem');
  assert.equal(get('.workbench-sidebar[data-mode="rail"] .workbench-sidebar-brand', 'flex-direction'), 'column');
  assert.equal(get('.workbench-sidebar-status', 'margin-block-start'), '.25rem');
});
test('header selector and wireless fields keep original content proportions with safe localized wrapping', () => {
  const app = read('src/App.jsx');
  assert.doesNotMatch(app, /className="workbench-header-actions"/);
  assert.equal(declaration('.workbench-header-title', 'flex'), '1');
  assert.equal(declaration('.workbench-active-device', 'flex'), '1');
  assert.equal(declaration('.workbench-active-device', 'min-width'), '0');
  assert.equal(declaration('.workbench-wireless-form > input', 'flex'), '1');
  assert.equal(declaration('.workbench-wireless-form', 'width', '(min-width: 1280px)'), 'auto');
  assert.equal(declaration('.workbench-wireless-form', 'flex', '(min-width: 1280px)'), undefined);
  assert.match(app, /className="wb-field min-w-0 flex-1 xl:w-64"/);
  assert.equal(declaration('.workbench-wireless-form', 'flex-wrap'), 'wrap');
});
test('long identifiers and translated toolbar content have shrink and wrapping boundaries', () => {
  assert.equal(declaration('.workbench-history-address', 'width'), 'fit-content');
  assert.equal(declaration('.workbench-history-address', 'max-width'), '100%');
  assert.equal(declaration('.workbench-history-address code', 'flex'), '0 1 auto');
  assert.equal(declaration('.workbench-history-address button', 'flex-shrink'), '0');
  assert.equal(declaration('.workbench-wrap-anywhere', 'overflow-wrap'), 'anywhere');
  assert.equal(declaration('.workbench-history-address code', 'overflow-wrap'), 'anywhere');
  assert.equal(declaration('.workbench-history-address code', 'user-select'), 'all');
  assert.equal(declaration('.workbench-toolbar-actions', 'flex-wrap'), 'wrap');
  assert.match(read('src/components/ConnectionHistoryPage.jsx'), /navigator\.clipboard\.writeText\(identifier\)/);
});
test('card-owned inspection and danger overlays portal to the viewport while retaining original action callbacks', () => {
  for (const file of ['InspectionPanel.jsx', 'DangerConfirmModal.jsx']) {
    const source = read('src/components/' + file), ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
    let portal = false;
    traverse(ast, { CallExpression({ node }) {
      if (node.callee.name === 'createPortal' && node.arguments[0]?.type === 'JSXElement'
        && node.arguments[1]?.object?.name === 'document' && node.arguments[1]?.property?.name === 'body') portal = true;
    } });
    assert.equal(portal, true, file);
  }
  assert.match(read('src/components/DangerConfirmModal.jsx'), /onClick=\{onConfirm\}/);
  assert.match(read('src/components/DangerConfirmModal.jsx'), /onClick=\{loading \? undefined : onCancel\}/);
});
test('inspection still submits the full target and original options, never a shortened display identifier', async () => {
  const source = read('src/components/InspectionPanel.jsx'), ast = parse(source, { sourceType: 'module', plugins: ['jsx'] }); let fn;
  traverse(ast, { VariableDeclarator({ node }) { if (node.id.name === 'startInspection') fn = node.init; } });
  const id = 'hdc:' + 'A'.repeat(128), calls = [];
  const fixture = { isVip: true, isVipLoading: false, isOnline: true, includeBugreport: false,
    includeAiSummary: false, device: { id, model: 'Fixture' }, pathPreferences: { value: () => 'fixture-path' }, tr: value => value,
    setRunning() {}, setProgress() {}, setResult() {}, setError() {},
    window: { electronAPI: { inspectionStart: async value => { calls.push(value); return { ok: true }; } } } };
  const action = runInNewContext('(' + source.slice(fn.start, fn.end) + ')', fixture);
  await action(); assert.equal(calls.length, 1); assert.equal(calls[0].deviceId, id); assert.equal(calls[0].outputBaseDir, 'fixture-path');
  assert.equal(calls[0].includeAiSummary, false); assert.equal(calls[0].includeBugreport, false);
  fixture.isOnline = false;
  await action(); assert.equal(calls.length, 1);
});
test('native shortcut dialogs retain top-layer menu hosting, full targets and confirmation semantics', () => {
  assert.match(read('src/components/SelectMenu.jsx'), /triggerRef\.current\?\.closest\('dialog\[open\], \[popover\]:popover-open'\) \|\| triggerRef\.current\?\.ownerDocument\.body \|\| document\.body/);
  assert.match(read('src/components/SelectMenu.jsx'), /title=\{selected\?\.label \|\| placeholder\}/);
  assert.match(read('src/components/DeviceShortcutConfirm.jsx'), /\{request\.deviceId\}/);
  assert.match(read('src/components/DeviceShortcutConfirm.jsx'), /\{request\.command\}/);
  assert.match(read('src/components/DeviceShortcutConfirm.jsx'), /request\.resolve\(true\)/);
  assert.match(read('src/components/DeviceShortcutEditor.jsx'), /save\(normalizeDeviceShortcuts\(draft\)\)/);
  assert.match(read('src/components/DeviceShortcutEditor.jsx'), /submit\(onSave\)/);
  assert.match(read('src/components/DeviceShortcutEditor.jsx'), /submit\(onSaveShared\)/);
});
