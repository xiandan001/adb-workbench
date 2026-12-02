import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
const app = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8'), functions = new Map();
traverseModule.default(parse(app, { sourceType: 'module', plugins: ['jsx'] }), { VariableDeclarator({ node }) {
  if (['connectDevice', 'connectFromWifiDetails', 'handleStartScrcpy', 'handleMirrorProfile'].includes(node.id.name)) functions.set(node.id.name, app.slice(node.init.start, node.init.end));
} });
const tr = (text, values = {}) => text.replace(/\{(\d+)\}/g, (token, key) => values[key] ?? token);

test('device history Connect returns home immediately, before the clicked target finishes connecting', () => {
  let handler;
  traverseModule.default(parse(app, { sourceType:'module', plugins:['jsx'] }), {
    JSXAttribute(path) {
      const attr = path.node;
      if (attr.name?.name !== 'onClick') return;
      const expr = attr.value?.expression;
      if (expr?.type === 'ArrowFunctionExpression' && app.slice(expr.start,expr.end).includes('connectDevice(address, item)')) handler = app.slice(expr.start,expr.end);
    }
  });
  assert.ok(handler);
  const trace = [], item = { transport:'hdc', deviceId:'hdc:example' }, address = '192.0.2.5:8710';
  const run = vm.runInNewContext('(' + handler + ')', { setActiveTab: tab => trace.push(tab), address, item,
    connectDevice: (target, entry) => { assert.equal(entry,item); trace.push(target); return new Promise(()=>{}); } });
  run(); assert.deepEqual(trace,['devices',address]);
});

test('connection feedback keeps original toast/history and target isolation without the removed result card', () => {
  assert.equal(/ConnectionAttemptNotice|lastConnectionAttempt|setLastConnectionAttempt/.test(app), false);
  assert.equal(fs.existsSync(new URL('../src/components/ConnectionAttemptNotice.jsx', import.meta.url)), false);
  assert.match(app, /const \[connectionResults, setConnectionResults\]/);
});

test('connection result DTO and existing feedback survive without selecting a target or changing pages', async () => {
  let results = {}; const selected = [], calls = [], toasts = [], navigation = [], history = { deviceId: 'old-history', ip: '192.0.2.2' };
  let result = { success: false, message: 'fixture timeout', code: 'ETIMEDOUT' };
  const connect = vm.runInNewContext('(' + functions.get('connectDevice') + ')', {
    tr, window: { electronAPI: {} }, connectingAddressesRef: { current: new Set() },
    setConnectionResults: update => { results = update(results); },
    connectWirelessDevice: async (address, options) => { calls.push({ address, history: options.historyEntry }); return result; },
    fetchDevices() {}, setConnectionHistory() {}, showToast: value => toasts.push(value), setDeviceQuery() {}, chooseDevice: id => selected.push(id), setActiveTab: value => navigation.push(value), setConnectionFormOpen: value => navigation.push(value),
  });
  assert.equal(await connect(' 192.0.2.1 '), false);
  assert.equal(results['192.0.2.1'].status, 'error'); assert.equal(results['192.0.2.1'].code, 'ETIMEDOUT'); assert.equal(results['192.0.2.1'].address, '192.0.2.1');
  result = { success: true, message: 'connected', deviceId: '192.0.2.2:5555' };
  assert.equal(await connect('192.0.2.2', history), true); assert.deepEqual(selected, []);
  assert.equal(results[history.deviceId].deviceId, result.deviceId); assert.equal(calls.length, 2);
  assert.deepEqual(toasts, ['fixture timeout', 'connected']); assert.deepEqual(navigation, []);
});

test('mirror retry uses its explicit device/options and profile actions send only the current session identity', async () => {
  const calls = [], session = { id: 'session-A' };
  const globals = { tr, scrcpySettings: { bitrate: '8 Mbps' }, mirrorSessions: { A: session }, setOperationLoading() {}, showToast() {}, showDeviceFailure() {},
    window: { electronAPI: { startScrcpy: async (...args) => { calls.push(['start', ...args]); return { success: true }; },
      mirrorConfirmProfile: async value => { calls.push(['confirm', value]); return { ok: true }; }, mirrorForgetProfile: async value => { calls.push(['forget', value]); return { ok: true }; } } } };
  const start = vm.runInNewContext('(' + functions.get('handleStartScrcpy') + ')', globals);
  const profile = vm.runInNewContext('(' + functions.get('handleMirrorProfile') + ')', globals);
  await start('A', { profileMode: 'global' }); await profile('A', 'remember'); await profile('A', 'forget'); await profile('B', 'remember');
  assert.equal(calls.length, 3); assert.equal(calls[0][1], 'A'); assert.equal(calls[0][3].profileMode, 'global');
  assert.equal(JSON.stringify(calls[1][1]), JSON.stringify({ deviceId: 'A', sessionId: 'session-A' })); assert.equal(Object.keys(calls[2][1]).length, 2);
});

test('IPv4 ADB opens one result dialog per completed attempt and restores the originating button on dismissal', async () => {
  const address = '192.0.2.114:5555';
  const dialogs = [];
  const frames = [];
  let started, settle, dismiss;
  const opener = { isConnected: true, disabled: false, focus: options => frames.push(options.preventScroll) };
  const connect = vm.runInNewContext('(' + functions.get('connectFromWifiDetails') + ')', {
    tr, connectDevice: (target, history, { adbOnly }) => {
      assert.equal(target, address);
      assert.equal(history, undefined);
      assert.equal(adbOnly, true);
      return new Promise((resolve, reject) => { started = true; settle = { resolve, reject }; });
    },
    showAppMessage: options => { dialogs.push(options); return new Promise(resolve => { dismiss = resolve; }); },
    requestAnimationFrame: callback => callback()
  });
  for (const [state, title, type] of [[true, '网络 ADB 连接成功', 'info'], [false, '网络 ADB 连接失败', 'error'], ['throw', '网络 ADB 连接失败', 'error']]) {
    const previous = dialogs.length;
    const work = connect(address, opener);
    assert.equal(started, true);
    assert.equal(dialogs.length, previous);
    if (state === 'throw') settle.reject(new Error('fixture network error'));
    else settle.resolve(state);
    await work;
    assert.equal(dialogs.length, previous + 1);
    assert.equal(dialogs.at(-1).title, title);
    assert.equal(dialogs.at(-1).type, type);
    assert.equal(dialogs.at(-1).autoDismissMs, state === true ? 2000 : undefined);
    assert.equal(dialogs.at(-1).detail, `目标地址：${address}`);
    assert.equal(frames.length, previous);
    dismiss();
    await Promise.resolve();
    assert.equal(frames.at(-1), true);
  }
});

test('main and preload integration keep state reads and budget subscriptions separate from execution', () => {
  const main = fs.readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8');
  assert.ok(main.indexOf("require('./lib/mirror-workflow.cjs').register(diagnosticIpc)") < main.indexOf('adb.register(diagnosticIpc, mirroring)'));
  const preload = fs.readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8');
  assert.match(preload, /mirrorGetState: \(\) => ipcRenderer\.invoke\('mirror:state'\)/);
  assert.match(preload, /onAiWorkspaceMaterialBudget:[\s\S]+?ipcRenderer\.on\('ai-workspace:materialBudget', listener\)/);
  assert.match(preload, /return \(\) => ipcRenderer\.off\('ai-workspace:materialBudget', listener\)/);
});
