import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'rolldown/utils';

const source = fs.readFileSync(new URL('../src/components/LogWorkbenchToolbar.jsx', import.meta.url), 'utf8');
const code = transformSync('LogWorkbenchToolbar.jsx', source.replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function'),
  { jsx: { runtime: 'classic', pragma: 'jsx', pragmaFrag: 'Fragment' } }).code;
const element = (type, props, ...children) => ({ type, props: { ...props, children } });
const nodes = (node, visibleOnly = false) => !node || typeof node !== 'object' || visibleOnly && (node.props.hidden || node.type === 'dialog' && !node.props.open)
  ? [] : [node, ...[node.props.children].flat(Infinity).flatMap(child => nodes(child, visibleOnly))];
const label = node => typeof node === 'string' || typeof node === 'number' ? String(node) : !node || typeof node !== 'object' ? '' : [node.props?.children].flat(Infinity).map(label).join('');
const button = (tree, name) => nodes(tree).find(node => node.type === 'button' && label(node) === name);

function render(overrides = {}) {
  const calls = [], record = name => () => calls.push(name);
  const context = { jsx: element, Fragment: 'fragment', useLocale() {}, useEffect() {}, useRef: initial => ({ current: initial }), useId: () => 'uid', tr: value => value,
    useState: initial => [initial, () => {}],
    ...Object.fromEntries('Archive ApplicationPicker ChevronDown Copy Download Filter FolderOpen History ListFilter Loader2 LogBufferPicker Pause Play RefreshCw ResultActionsMenu Search SelectMenu Settings Sparkles Square Terminal Trash2 X'.split(' ').map(name => [name, name])) };
  const component = vm.runInNewContext(code + '\nLogWorkbenchToolbar', context);
  const expanded = node => typeof node.type === 'function' ? expanded(node.type({ ...node.props, children: node.props.children.flat() }))
    : { ...node, props: { ...node.props, children: node.props.children.flat().map(child => child && typeof child === 'object' ? expanded(child) : child) } };
  const tree = component({ theme: { text: '', textMuted: '', input: '', button: { secondary: '' } }, devices: [{ id: 'device', model: 'Example' }],
    deviceId: 'device', archive: { enabled: false, maxBytes: 512 * 1024 * 1024 }, selectedBuffers: ['main'], buffers: [], entriesCount: 12, shownCount: 12, text: 'adb', smartQuery: '',
    sessionControls: element('button', {}, '保存会话'), markerControls: element('button', {}, '问题标记'), advancedControls: element('button', {}, 'MCP'),
    onClear: record('clear'), onExport: record('export'), onAnalyze: record('analyze'), onStopAnalyze: record('stop-analysis'), onStart: record('start'), onStop: record('stop'), onOpenFile: record('open'),
    onPanelToggle: record('toggle-analysis'), onFilterToggle: record('toggle-filters'), onIssuesToggle: record('toggle-issues'), ...overrides });
  return { tree: expanded(tree), calls };
}

test('local Enter applies the filter immediately but composing text never submits a search', () => {
  const edits = [];
  const { tree } = render({ onText: (...args) => edits.push(args), onSmartSearch: () => assert.fail('local filtering must not invoke AI') });
  const input = nodes(tree).find(node => node.props['aria-label'] === '包含文本');
  input.props.onChange({ target: { value: '设' }, nativeEvent: { isComposing: true } });
  input.props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true } });
  input.props.onCompositionEnd({ currentTarget: { value: '设备' } });
  input.props.onKeyDown({ key: 'Enter', currentTarget: { value: 'device' }, preventDefault() {} });
  assert.deepEqual(edits, [['设', 'composing'], ['设备', 'commit'], ['device', 'commit']]);
});

test('two visible rows keep capture, offline open, search, filters, problems and direct analysis reachable', () => {
  const { tree, calls } = render();
  const rows = nodes(tree, true).filter(node => node.props['data-log-toolbar-row']);
  assert.deepEqual(rows.map(node => node.props['data-log-toolbar-row']), ['capture', 'find']);
  assert.match(label(rows[0]), /开始抓取.*打开文件.*会话.*设置/);
  assert.match(label(rows[1]), /过滤.*问题列表.*分析当前筛选.*查看分析/);
  assert.equal(nodes(tree, true).filter(node => node.type === 'input').length, 1);
  assert.ok(!nodes(tree).some(node => node.type === 'ApplicationPicker'));
  for (const [name, action] of [['开始抓取', 'start'], ['打开文件', 'open'], ['分析当前筛选', 'analyze'], ['查看分析', 'toggle-analysis']]) {
    button(tree, name).props.onClick(); assert.equal(calls.at(-1), action);
  }
  const offline = render({ devices: [], deviceId: '' }).tree;
  assert.equal(button(offline, '开始抓取').props.disabled, true);
  assert.ok(!button(offline, '打开文件').props.disabled);
});

test('session actions stay mounted but hidden, and bounded settings do not expand the toolbar', () => {
  const { tree } = render();
  const session = nodes(tree).find(node => node.props['data-log-session-trigger'] !== undefined);
  assert.equal(session.props['aria-expanded'], false);
  assert.equal(nodes(tree).find(node => node.props.id === session.props['aria-controls']).props.hidden, true);
  for (const name of ['保存会话', '问题标记', '导出当前筛选', 'MCP']) {
    assert.ok(button(tree, name), `${name} remains mounted`);
    assert.ok(!nodes(tree, true).includes(button(tree, name)), `${name} remains off the visible toolbar`);
  }
  const dialog = nodes(tree).find(node => node.type === 'dialog');
  assert.ok(nodes(dialog).some(node => node.type === 'LogBufferPicker'));
  assert.match(dialog.props.className, /overflow-y-auto/);
  assert.match(dialog.props.className, /max-h-none/);
});

test('one visible clear button replaces both separate log actions and honors unavailable/busy state', () => {
  const { tree, calls } = render({ clearDisabled: false });
  const controls = nodes(tree, true).filter(node => node.type === 'button' && label(node) === '清理日志');
  assert.equal(controls.length, 1);
  assert.ok(!nodes(tree).some(node => node.type === 'ResultActionsMenu'));
  assert.ok(!button(tree, '清空本机显示') && !button(tree, '清理设备日志缓存'));
  assert.ok(!controls[0].props.disabled); controls[0].props.onClick(); assert.deepEqual(calls, ['clear']);
  for (const props of [{ clearDisabled: true }, { busy: true }]) assert.equal(button(render(props).tree, '清理日志').props.disabled, true);
});

test('exclusive panel controls expose ARIA state without changing capture or analysis callbacks', () => {
  const { tree, calls } = render({ filterOpen: false, issuesOpen: true, panelOpen: false, running: true, analyzing: true, analysisStatus: '等待发送确认' });
  for (const [name, expanded] of [['filters', false], ['issues', true], ['analysis', false]]) {
    const control = nodes(tree).find(node => node.props['data-log-panel-trigger'] === name);
    assert.equal(control.props['aria-expanded'], expanded);
    assert.equal(control.props['aria-controls'], 'log-workbench-side-panel');
  }
  assert.equal(nodes(tree, true).find(node => node.props.role === 'status') && label(nodes(tree, true).find(node => node.props.role === 'status')), '等待发送确认');
  button(tree, '停止分析').props.onClick(); button(tree, '停止抓取').props.onClick();
  assert.deepEqual(calls, ['stop-analysis', 'stop']);
});
