import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
const app = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8'), functions = new Map();
traverseModule.default(parse(app, { sourceType: 'module', plugins: ['jsx'] }), { VariableDeclarator({ node }) {
  if (['connectDevice', 'connectFromWifiDetails', 'handleStartScrcpy'].includes(node.id.name)) functions.set(node.id.name, app.slice(node.init.start, node.init.end));
} });
const tr = (text, values = {}) => text.replace(/\{(\d+)\}/g, (token, key) => values[key] ?? token);

test('device history Connect returns home immediately, before the clicked target finishes connecting', () => {
  let handler;
  traverseModule.default(parse(app, { sourceType:'module', plugins:['jsx'] }), {
    JSXAttribute(path) {
      const attr = path.node;
      if (attr.name?.name !== 'onConnect' || path.parent.name.name !== 'ConnectionHistoryPage') return;
      const expr = attr.value?.expression;
      if (expr?.type === 'ArrowFunctionExpression' && app.slice(expr.start,expr.end).includes('connectDevice(address, item)')) handler = app.slice(expr.start,expr.end);
    }
  });
  assert.ok(handler);
  const trace = [], item = { transport:'hdc', deviceId:'hdc:example' }, address = '192.0.2.5:8710';
  const run = vm.runInNewContext('(' + handler + ')', { setActiveTab: tab => trace.push(tab), address, item,
    connectDevice: (target, entry) => { assert.equal(entry,item); trace.push(target); return new Promise(()=>{}); } });
  assert.match(fs.readFileSync(new URL('../src/components/ConnectionHistoryPage.jsx', import.meta.url),'utf8'), /onClick=\{\(\) => onConnect\(address, item\)\}/);
  run(address,item); assert.deepEqual(trace,['devices',address]);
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
  assert.equal((await connect(' 192.0.2.1 ')).success, false);
  assert.equal(results['192.0.2.1'].status, 'error'); assert.equal(results['192.0.2.1'].code, 'ETIMEDOUT'); assert.equal(results['192.0.2.1'].address, '192.0.2.1');
  result = { success: true, message: 'connected', deviceId: '192.0.2.2:5555' };
  assert.equal((await connect('192.0.2.2', history)).success, true); assert.deepEqual(selected, []);
  assert.equal(results[history.deviceId].deviceId, result.deviceId); assert.equal(calls.length, 2);
  assert.deepEqual(toasts, ['fixture timeout', 'connected']); assert.deepEqual(navigation, []);
});

test('mirror retry uses the selected target; success and an unconfirmed process are silent, only failure prompts', async () => {
  const calls = [], notices = [];
  let response;
  const globals = { tr, scrcpySettings: { bitrate: '8 Mbps' }, setOperationLoading() {}, showToast: value=>notices.push(value),
    latestMirrors: { current: {} }, mirrorStarts: { current: new Map() },
    window: { electronAPI: { startScrcpy: async (...args) => { calls.push(args); return response; } } } };
  const start = vm.runInNewContext('(' + functions.get('handleStartScrcpy') + ')', globals);
  response={success:true,ready:true,message:'started'};
  await start('A', { profileMode: 'global' });
  response={success:true,ready:false,message:'unconfirmed'};
  await start('A');
  assert.equal(calls[0][0],'A');
  assert.equal(calls[0][2].profileMode,'global');
  assert.deepEqual(notices,[]);
  response={success:false,error:'timeout'};
  await start('A');
  assert.equal(notices.length,1);
  assert.match(notices[0],/timeout/);
  globals.window.electronAPI.startScrcpy = async () => {
    globals.latestMirrors.current.A = { id: 'new', phase: 'exited', globalFallback: true, exitCode: 1 };
    throw Error('second attempt failed');
  };
  await start('A');
  assert.equal(notices.length, 1, 'the global retry failure is already visible on the card');
  globals.window.electronAPI.startScrcpy = async () => {
    globals.latestMirrors.current.A = { id: 'transfer', deviceId: 'A', phase: 'failed', reason: 'ADB_SYNC_CLOSED', transferRetry: true };
    throw Error('push failed');
  };
  await start('A');
  assert.equal(notices.length, 1, 'a transfer failure belongs on the current card, not in a second toast');
});

test('a late start reply cannot report failure after a clean close or clear the next launch', async () => {
  const notices = [], requests = [], latestMirrors = { current: {} };
  let loading = {};
  const start = vm.runInNewContext('(' + functions.get('handleStartScrcpy') + ')', {
    tr, scrcpySettings:{}, latestMirrors, mirrorStarts:{current:new Map()},
    setOperationLoading:update=>{loading=update(loading);},
    showToast:value=>notices.push(value),showDeviceFailure:(_id,value)=>notices.push(value),
    window:{electronAPI:{startScrcpy:()=>new Promise((resolve,reject)=>requests.push({resolve,reject}))}}
  });
  const first=start('A');
  latestMirrors.current.A={id:'one',phase:'exited',reason:'CLEAN_EXIT'};
  requests[0].reject(Error('late'));
  await first;
  const second=start('A');
  latestMirrors.current.A={id:'two',phase:'exited',reason:'CLEAN_EXIT'};
  const third=start('A');
  latestMirrors.current.A={id:'three',phase:'starting'};
  requests[1].resolve({success:true,message:'obsolete'});
  await second;
  assert.equal(Object.keys(loading).length,1);
  assert.deepEqual(notices,[]);
  requests[2].resolve({success:true,message:'current'});
  await third;
  assert.deepEqual(notices,[]);
  assert.equal(Object.keys(loading).length,0);
});

test('Wi-Fi details deliver the connection result to the caller without a modal, focus restore or search reset', async () => {
  const address = '192.0.2.114:5555', calls = [];
  let settle;
  const sandbox = { tr, window: { electronAPI: {} }, connectingAddressesRef: { current:new Set() },
    connectWirelessDevice: (target, options) => {
      assert.equal(target,address); assert.equal(options.adbOnly,true);
      calls.push(target); return new Promise(resolve => { settle=resolve; });
    },
    fetchDevices() {}, setConnectionResults() {}, showToast:()=>assert.fail('global toast'),
    setDeviceQuery:()=>assert.fail('search reset'), showAppMessage:()=>assert.fail('modal'), requestAnimationFrame:()=>assert.fail('focus restore')
  };
  sandbox.connectDevice = vm.runInNewContext('(' + functions.get('connectDevice') + ')',sandbox);
  const connect = vm.runInNewContext('(' + functions.get('connectFromWifiDetails') + ')',sandbox);
  for (const success of [false,true]) {
    const result = {success, message:success ? '已连接 ' + address : 'Fixture: check the device port'};
    const work = connect(address);
    settle(result);
    const display = await work;
    assert.equal(display.success,success); assert.equal(display.message,result.message);
  }
  assert.deepEqual(calls,[address,address]);
});

test('main and preload integration keep state reads and budget subscriptions separate from execution', () => {
  const main = fs.readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8');
  assert.ok(main.indexOf("require('./lib/mirror-workflow.cjs').register(diagnosticIpc)") < main.indexOf('adb.register(diagnosticIpc, mirroring)'));
  const preload = fs.readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8');
  assert.match(preload, /mirrorGetState: \(\) => ipcRenderer\.invoke\('mirror:state'\)/);
  assert.match(preload, /onAiWorkspaceMaterialBudget:[\s\S]+?ipcRenderer\.on\('ai-workspace:materialBudget', listener\)/);
  assert.match(preload, /return \(\) => ipcRenderer\.off\('ai-workspace:materialBudget', listener\)/);
});
