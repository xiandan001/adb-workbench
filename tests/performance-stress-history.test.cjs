const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
const React = require('react');
const { transformSync } = require('rolldown/utils');

const deviceId = 'synthetic';
const tr = (text, values) => text.replace(/\{(\d+)\}/g, (_, key) => values?.[key] ?? '');
const settle = () => new Promise(resolve => setImmediate(resolve));

// Real sampler, IPC handlers and report formatter. No Electron process, device or disk output.
async function monitor(vip = false, extraMocks = {}) {
  const parentPort = new EventEmitter(), events = new EventEmitter(), handlers = {};
  let now = 1700000000000, timer, requests = 0, refuse = false, timeout = false;
  class Clock extends Date { static now() { return now; } }
  class Worker extends EventEmitter {
    constructor() {
      super();
      parentPort.postMessage = msg => {
        if (timeout && msg.type === 'response') return;
        this.emit('message', structuredClone(msg));
      };
    }
    postMessage(msg) {
      if (refuse) return parentPort.postMessage({ type: 'response', id: msg.id, ok: false, error: 'refused' });
      parentPort.emit('message', structuredClone(msg));
    }
  }
  const mocks = {
    worker_threads: { parentPort, Worker }, electron: { app: { isPackaged: false } }, path: require('node:path'),
    './localization.cjs': { tr, getLocale: () => 'zh-CN', normalizeLocale: x => x, withLocale: (_, fn) => fn(), setLocale() {} },
    './device-platform.cjs': { isHarmonyDevice: () => false }, './adb-runtime.cjs': { getAdbCommand: () => 'mock' },
    './app-context.cjs': { broadcastToAllWindows: (key, value) => events.emit(key, structuredClone(value)) },
    './vip.cjs': { getStatusAsync: async () => ({}) }, './membership-entitlements.cjs': { canUseMembershipFeature: () => vip },
    './performance-fps.mjs': require('../electron/lib/performance-fps.mjs'),
    child_process: { execFile(_file, args, _options, done) {
      const core = args[3].includes('__SCRCPY_GUI_MEMINFO__');
      if (core) requests++;
      queueMicrotask(() => done(null, core ? '__SCRCPY_GUI_MEMINFO__\nMemTotal: 1000\nMemAvailable: 70\n' : '', ''));
      return { kill() {} };
    } }
  };
  Object.assign(mocks, extraMocks);
  function load(name) {
    const context = { module: { exports: {} }, __dirname, require: key => mocks[key] || {}, Date: Clock,
      setTimeout: (fn, ms) => setTimeout(fn, timeout ? 1 : ms), clearTimeout, AbortController,
      setInterval(fn, ms) { return timer = { fn, ms }; },
      clearInterval(handle) { if (timer === handle) timer = undefined; } };
    const file = require.resolve('../electron/lib/' + name + '.cjs');
    vm.runInNewContext(readFileSync(file, 'utf8'), context, { filename: file });
    return context;
  }
  load('performance-worker');
  const main = load('performance-monitor');
  main.module.exports.register({ handle: (key, fn) => { handlers[key] = fn; } });
  const call = async (name, args, event = {}) => structuredClone(await handlers['perf:' + name](event, { deviceId, ...args }));
  assert.equal((await call('start', { intervalMs: 5000 })).ok, true);
  await settle();
  return {
    vip, Clock, call, events, requests: () => requests, interval: () => timer?.ms, refuse: () => { refuse = true; },
    loseReply: () => { timeout = true; },
    report: history => main.buildPerformanceReport(deviceId, history),
    tick: async () => { now += timer.ms; await timer.fn(); await settle(); },
  };
}

const source = readFileSync(require.resolve('../src/components/PerformanceDashboard.jsx'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace('export default PerformanceDashboard;', '');
const code = transformSync('PerformanceDashboard.jsx', source, { jsx: { runtime: 'classic', pragma: 'inspect' } }).code;

// React owns state, effects and re-renders. Inspect control props instead of creating native widgets.
async function dashboard(t, fixture) {
  const view = {}, api = {
    perfState: () => fixture.call('state'), perfStart: args => fixture.call('start', args),
    onPerformanceUpdate(fn) {
      fixture.events.on('performance:update', fn);
      return () => fixture.events.off('performance:update', fn);
    }
  };
  const doc = { nodeType: 9, addEventListener() {}, removeEventListener() {} };
  global.window = doc.defaultView = { document: doc, HTMLIFrameElement: class {}, electronAPI: api };
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const root = require('react-dom/client').createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: doc, addEventListener() {} });
  t.after(async () => {
    await React.act(async () => root.unmount());
    delete global.window;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  });
  const scope = { React, ...React, tr, useLocale: () => 'zh-CN', isDarkTheme: () => false,
    Date: fixture.Clock, document: doc, window: global.window, setTimeout, clearTimeout, flushSync: require('react-dom').flushSync,
    canUseMembershipFeature: () => fixture.vip, ...require('../electron/lib/performance-fps.mjs'),
    PerformanceTrendChart: 'chart', PerformanceIncidentEvidence: 'incident', buildPerformanceTimeline: rows => rows,
    inspect(type, props, ...children) {
      if (type?.name === 'CustomSelect') view[props.value === deviceId ? 'device' : 'interval'] = props;
      if (type === 'button' && ['开始', '停止'].includes(children.at(-1))) view.button = children.at(-1);
      if (type === 'chart') view.history = props.points;
      return null;
    }
  };
  for (const name of 'Activity AlertTriangle Check ChevronDown Cpu Database Download FileText FolderOpen Gauge Lock Play RefreshCw Save Smartphone Square Thermometer Zap'.split(' ')) scope[name] = 'i';
  const Dashboard = vm.runInNewContext(code + '\nPerformanceDashboard', scope);
  await React.act(async () => root.render(React.createElement(Dashboard, {
    devices: [{ id: deviceId, status: 'device' }], activeDeviceId: deviceId, onActiveDeviceChange() {}, theme: {}
  })));
  return view;
}

test('dashboard capture follows the sampler lifecycle and cannot leak into history or exports', async () => {
  const viewer = require('./helpers/log-capture-harness.cjs');
  const { createPerformanceLogBuffer } = require('../electron/lib/performance-log-buffer.cjs');
  const ref = { id:deviceId, status:'device', generation:4, transportId:'3', serverSession:'s' };
  let tail, opened=0, stopped=0;
  const logs = createPerformanceLogBuffer({now:()=>f.Clock.now(),open:(_,hooks,target)=>{
    assert.equal(target,ref);
    opened++; tail=hooks;
    return {stop(){stopped++;}};
  }});
  const capture = viewer({'./performance-log-buffer.cjs':{performanceLogs:logs}});
  const sender = capture.context.getMainWindow().webContents;
  const event = {sender,senderFrame:sender.mainFrame};
  const f = await monitor(false, {
    './performance-log-buffer.cjs': {performanceLogs:logs},
    './app-context.cjs': capture.context,
    './device-registry.cjs': {resolveDeviceRef(id,{deviceRef}){
      if(id!==deviceId || deviceRef?.generation!==ref.generation)throw Error('stale');
      return ref;
    }},
  });
  const args = {intervalMs:5000, includeLogs:true, logBinding:ref};
  await f.call('start',args,{sender,senderFrame:{}});
  await f.call('start',{...args,logBinding:{...ref,generation:1}},event);
  assert.equal(opened,0);
  assert.equal((await f.call('start',args,event)).includeLogs,true);
  await f.tick();
  tail.onLog({text:'12-22 15:02:01.000  111  222 W Choreographer: marker-for-incident'});
  const state = await f.call('state');
  assert.equal(state.monitor.includeLogs,true);
  const query = () => capture.handlers.get('log:incidentContext')(event,{deviceId,timestamp:state.history.at(-1).timestamp});
  assert.match(query().rows[0].raw,/marker-for-incident/);
  assert.doesNotMatch(JSON.stringify(state)+f.report(state.history),/marker-for-incident/);
  await f.call('start',{intervalMs:6000,updateInterval:true},event);
  assert.equal(opened,1);assert.equal(stopped,0);
  await f.call('stop',{},event);
  assert.equal(stopped,1);
  assert.equal(query().captureState,'stopped');
  assert.equal(query().rows.length,1);
  await f.call('start',{...args,includeLogs:false},event);
  assert.equal(opened,1);
});

test('cached manual samples do not duplicate history or threshold alerts', async () => {
  const f = await monitor();
  for (let i = 0; i < 2; i++) assert.equal((await f.call('snapshot')).ok, true);
  const { history } = await f.call('state');
  assert.equal(f.requests(), 1);
  assert.equal(history.length, 1);
  assert.equal(history.flatMap(row => row.warnings).length, 1);
  await f.tick();
  assert.equal((await f.call('state')).history.length, 2);
});

test('reselecting the same device preserves the stop button and chart', async t => {
  const view = await dashboard(t, await monitor());
  assert.equal(view.button, '停止');
  assert.equal(view.history.length, 1);
  await React.act(async () => view.device.onChange(deviceId));
  assert.equal(view.button, '停止');
  assert.equal(view.history.length, 1);
});

test('changing a live interval updates one timer without restarting or issuing an extra sample', async t => {
  const f = await monitor(), view = await dashboard(t, f);
  const initial = await f.call('state');
  assert.equal(view.interval.value, 5000);
  await React.act(async () => view.interval.onChange(10000));
  assert.equal(f.interval(), 10000);
  assert.equal(view.interval.value, 10000);
  const next = await f.call('state');
  assert.equal(next.monitor.intervalMs, 10000);
  assert.equal(next.monitor.startedAt, initial.monitor.startedAt);
  assert.equal(f.requests(), 1);
  await React.act(f.tick);
  const { history } = await f.call('state');
  assert.equal(history[1].timestamp - history[0].timestamp, 10000);
});

test('membership denial and failed timer changes preserve the old interval and running sampler', async t => {
  const f = await monitor(), view = await dashboard(t, f);
  assert.equal((await f.call('start', { intervalMs: 1000, updateInterval: true })).code, 'vip_required');
  f.refuse();
  await React.act(async () => view.interval.onChange(10000));
  assert.equal(view.interval.value, 5000);
  assert.equal(f.interval(), 5000);
  await React.act(f.tick);
  const { monitor: state, history } = await f.call('state');
  assert.equal(state.running, true);
  assert.equal(history.length, 2);
});

test('a lost acknowledgement restores the prior timer without sampling again', async t => {
  const f = await monitor(), view = await dashboard(t, f);
  f.loseReply();
  await React.act(async () => view.interval.onChange(10000));
  assert.equal(view.interval.value, 5000);
  assert.equal(f.interval(), 5000);
  assert.equal(f.requests(), 1);
});

for (const [vip, limit] of [[false, 60], [true, 720]]) {
  test('live history and restored IPC history share the ' + limit + '-sample limit', async t => {
    const f = await monitor(vip), view = await dashboard(t, f);
    await React.act(async () => {
      for (let i = 0; i < limit + 3; i++) await f.tick();
    });
    const { history } = await f.call('state');
    assert.equal(history.length, limit);
    assert.equal(view.history.length, limit);
    assert.equal(view.history[0].timestamp, history[0].timestamp);
  });
}

test('report counts all alerts even when details show the latest 50', async () => {
  const f = await monitor();
  for (let i = 1; i < 55; i++) await f.tick();
  const { history } = await f.call('state');
  const report = f.report(history);
  assert.equal(report.match(/内存 93%/g)?.length, 50);
  assert.equal(report.includes('采样期间触发 55 条阈值告警'), true);
});
