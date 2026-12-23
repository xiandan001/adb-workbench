import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'rolldown/utils';
import { defaultSerialPreferences } from '../src/shared/serialSettings.js';
import { emptySerialWorkspaces } from '../src/shared/serialWorkspace.js';

const theme = { card: '', text: '', textMuted: '', input: '', button: { primary: '', secondary: '' } };
const all = node => !node || typeof node !== 'object' ? [] : [node, ...node.children.flat(Infinity).flatMap(all)];
const button = (tree, name) => all(tree).find(node => node.type === 'button' && node.children.flat().includes(name));

function fixture(name, globals = {}) {
  const state = []; let cursor = 0, lazyCount = 0;
  const symbols = ['SerialDivider', 'AiContextButton', 'AlertTriangle', 'Cable', 'ChevronDown', 'Download', 'Loader2', 'Network', 'Plug', 'RefreshCw', 'RotateCw', 'SelectMenu', 'ShieldCheck', 'SerialConnectionSettings', 'SerialDataView', 'SerialDriverCheck', 'SerialSchemeControls', 'SerialSelfCheck', 'SerialSelfCheckButton', 'SerialSendPanel', 'SlidersHorizontal', 'Suspense', 'TerminalSquare', 'Unplug'];
  const runtime = {
    memo: component => component,
    ...Object.fromEntries(symbols.map(symbol => [symbol, symbol])), Fragment: 'fragment',
    jsx: (type, props, ...children) => ({ type, props: props || {}, children }),
    lazy: () => `lazy-${++lazyCount}`, tr: text => text, useLocale() {}, useEffect() {}, useId: () => 'serial-bar', isDarkTheme: () => false,
    useRef(value) { const slot = cursor++; return state[slot] || (state[slot] = { current: value }); },
    useState(value) { const slot = cursor++; if (!(slot in state)) state[slot] = typeof value === 'function' ? value() : value; return [state[slot], next => { state[slot] = typeof next === 'function' ? next(state[slot]) : next; }]; },
    ...globals,
  };
  const path = new URL(`../src/components/${name}.jsx`, import.meta.url);
  const source = fs.readFileSync(path, 'utf8').replace(/^import .+;\r?\n/gm, '').replace(/^export (?:default )?function /gm, 'function ');
  const compiled = transformSync(path.pathname, source, { jsx: { runtime: 'classic', pragma: 'jsx', pragmaFrag: 'Fragment' } }).code;
  const render = vm.runInNewContext(`${compiled}\n${name}`, runtime);
  return props => { cursor = 0; return render({ theme, ...props }); };
}

test('driver panel runs read-only detection on demand, then offers install and reinstall with fresh ports', async () => {
  const calls = [];
  const installed = { success: true, state: 'ready', installed: true, canInstall: true, ports: ['COM6', 'COM7'] };
  const render = fixture('SerialDriverCheck', { window: { electronAPI: {
    async serialDriverStatus() { calls.push('status'); return { success: true, state: 'missing', installed: false, canInstall: true, problemCodes: [28] }; },
    async serialDriverInstall() { calls.push('install'); return { success: true, status: installed }; },
  } } });
  const props = { onRefreshPorts: () => calls.push('refresh'), blocked: false };
  let tree = render(props);
  assert.deepEqual(calls, []);
  all(tree).find(node => node.type === 'button' && node.props['aria-expanded'] === false).props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  tree = render({ ...props, blocked: true });
  assert.equal(button(tree, '安装驱动').props.disabled, true);
  assert.equal(button(tree, 'FTDI 官网'), undefined);
  assert.deepEqual(calls, ['status']);
  tree = render(props);
  button(tree, '安装驱动').props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  tree = render(props);
  assert.ok(button(tree, '重新安装驱动'));
  assert.equal(button(tree, 'FTDI 官网'), undefined);
  assert.deepEqual(all(tree).filter(node => node.type === 'code').map(node => node.children[0]), ['COM6', 'COM7']);
  assert.deepEqual(calls, ['status', 'install', 'refresh']);
});

test('visible work modes only update the view and preserve the opened RS232, terminal and IP Control panels', () => {
  const changes = [];
  const render = fixture('SerialPanel', {
    defaultSerialPreferences, emptySerialWorkspaces, effectiveProtocolMemoryScope: () => ({}),
    readSerialWorkspace: () => ({ mode: 'rs232', selectedPath: 'COM3', terminalSelectedPath: 'COM4', terminal: {} }),
    updateSerialWorkspace: props => changes.push(props.mode), readSerialTerminalStyle: () => 'classic',
    readSerialPreferences: defaultSerialPreferences, readSerialSchemeSelection: () => ({}), readSerialHistory: () => [],
    window: { electronAPI: new Proxy({}, { get() {
      assert.fail('changing tabs must not request a device action');
    } }) },
  });
  const tabs = tree => all(tree).filter(node => node.props['data-serial-mode']);
  let tree = render();
  assert.deepEqual(tabs(tree).map(node => node.props['data-serial-mode']), ['rs232', 'terminal', 'ip-control']);
  assert.equal(tabs(tree)[0].props['aria-pressed'], true);
  assert.equal(all(tree).some(node => node.type === 'lazy-2'), false);
  tabs(tree)[1].props.onClick(); tree = render();
  assert.equal(tabs(tree)[1].props['aria-pressed'], true);
  assert.equal(all(tree).find(node => node.type === 'lazy-1').props.active, true);
  assert.equal(all(tree).find(node => node.type === 'SerialDataView').props.active, false);
  tabs(tree)[2].props.onClick(); tree = render();
  assert.equal(tabs(tree)[2].props['aria-pressed'], true);
  assert.equal(all(tree).find(node => node.type === 'lazy-2').props.active, true);
  tabs(tree)[0].props.onClick(); tree = render();
  assert.equal(all(tree).find(node => node.type === 'lazy-1').props.active, false);
  assert.equal(all(tree).find(node => node.type === 'lazy-2').props.active, false);
  assert.equal(all(tree).find(node => node.type === 'SerialDataView').props.active, true);
  assert.deepEqual(changes, ['terminal', 'ip-control', 'rs232']);
});

test('connection bar keeps occupied ports disabled and sends only explicitly requested connection actions', () => {
  const calls = [];
  const render = fixture('SerialConnectionSettings');
  const props = { ports: [{ path: 'COM3' }], selectedPath: 'COM3', config: defaultSerialPreferences().config, status: 'disconnected',
    onConnect: () => calls.push('connect'), onDisconnect: () => calls.push('disconnect'), onAdvanced: value => calls.push(['advanced', value]),
    schemeControls: { type: 'scheme-placeholder', props: {}, children: [] } };
  let tree = render({ ...props, occupied: true });
  assert.equal(button(tree, '连接串口').props.disabled, true);
  assert.ok(all(tree).some(node => node.type === 'scheme-placeholder'));
  button(tree, '高级连接参数').props.onClick();
  assert.deepEqual(calls, [['advanced', true]]);
  tree = render(props);
  assert.equal(button(tree, '连接串口').props.disabled, false);
  button(tree, '连接串口').props.onClick();
  tree = render({ ...props, connectingRequest: true, pending: true });
  assert.ok(!button(tree, '取消连接').props.disabled);
  assert.ok(all(tree).some(node => node.children.includes('连接中…')));
  button(tree, '取消连接').props.onClick();
  tree = render({ ...props, status: 'connected', activePath: 'COM3', unsaved: true });
  assert.ok(all(tree).filter(node => node.type === 'SelectMenu').every(node => node.props.disabled));
  assert.ok(all(tree).some(node => node.children.includes(' · 有未保存记录')));
  button(tree, '断开串口').props.onClick();
  tree = render({ ...props, reconnect:{enabled:true, pending:true, attempt:2} });
  assert.equal(button(tree, '自动重连').props.disabled, true);
  button(tree, '停止重连').props.onClick();
  assert.deepEqual(calls, [['advanced', true], 'connect', 'disconnect', 'disconnect', 'disconnect']);
});
