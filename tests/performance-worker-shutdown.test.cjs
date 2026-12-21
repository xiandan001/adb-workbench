const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const vm = require('node:vm');

function load(name, imports, globals = {}) {
  const filename = require.resolve('../electron/lib/' + name + '.cjs');
  const module = { exports: {} };
  const requireStub = key => {
    if (Object.hasOwn(imports, key)) return imports[key];
    if (key === 'node:path' || key === 'path' || key === 'fs') return require(key);
    return {};
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    __dirname: require('node:path').dirname(filename),
    require: requireStub, module, setTimeout, clearTimeout, AbortController, console, ...globals
  });
  return module.exports;
}

test('Perfetto IPC cancels an in-flight capture parser, drains both workers and rejects late requests', async () => {
  const parser = Promise.withResolvers(), file = Promise.withResolvers();
  let terminations = 0, reads = 0, parse;
  class Worker extends EventEmitter {
    postMessage() { reads++; }
    terminate() { terminations++; return parser.promise; }
  }
  const { createTraceIpc } = load('performance-trace-ipc', {
    './workbench-resources.cjs': require('../electron/lib/workbench-resources.cjs').createResourceQueue(),
    'node:worker_threads': { Worker },
    './performance-trace-device.cjs': { createTraceDevice: () => ({}) },
    './performance-trace.cjs': { createTraceService: options => {
      parse = options.parse;
      return { state: () => null, cleanup: () => file.promise };
    } }
  });
  const sender = { mainFrame: {} }, event = { sender, senderFrame: sender.mainFrame };
  const ipc = createTraceIpc({ app: { getPath: () => 'fixture' }, workerPath: () => '',
    ctx: { getMainWindow: () => ({ isDestroyed: () => false, webContents: sender }) } });
  await ipc.handle(event, { action: 'state' });
  const pending = assert.rejects(parse(Buffer.from('fixture'), {}), /unreadable_trace/);
  await Promise.resolve(); // Start the scheduled worker before exercising in-flight shutdown.
  const drain = ipc.cleanup();
  assert.equal(ipc.cleanup(), drain);
  assert.equal(terminations, 1);
  assert.equal((await ipc.handle(event, { action: 'state' })).ok, false);
  await assert.rejects(parse(Buffer.alloc(0), {}), /cancelled/);
  assert.equal(reads, 1);
  let done = false;
  drain.then(() => { done = true; });
  parser.resolve(1);
  await pending;
  assert.equal(done, false);
  file.resolve();
  await drain;
  assert.equal(done, true);
});

test('the sampler acknowledges shutdown before its thread is joined, with no restart during quit', async () => {
  const joined = Promise.withResolvers();
  let stop, terminations = 0, starts = 0;
  class Worker extends EventEmitter {
    constructor() { super(); starts++; }
    postMessage(message) {
      if (message.action === 'shutdown') stop = () => this.emit('message', { type: 'response', id: message.id, ok: true });
      else queueMicrotask(() => this.emit('message', { type: 'response', id: message.id, ok: true }));
    }
    terminate() { terminations++; return joined.promise; }
  }
  const monitor = load('performance-monitor', {
    worker_threads: { Worker }, electron: { app: { isPackaged: false, getPath: () => 'fixture' } },
    './localization.cjs': { getLocale: () => 'zh-CN', tr: x => x },
    './vip.cjs': { getStatusAsync: async () => ({}) },
    './membership-entitlements.cjs': { canUseMembershipFeature: () => false },
    './device-platform.cjs': { isHarmonyDevice: () => false },
    './adb-runtime.cjs': { getAdbCommand: () => 'fixture' }
  });
  const handlers = {};
  monitor.register({ handle: (name, fn) => { handlers[name] = fn; } });
  const args = { deviceId: 'A', intervalMs: 5000 };
  assert.equal((await handlers['perf:start']({}, args)).ok, true);
  const drain = monitor.cleanup();
  assert.equal(monitor.cleanup(), drain);
  assert.equal(terminations, 0);
  stop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(terminations, 1);
  assert.equal((await handlers['perf:start']({}, args)).ok, false);
  assert.equal(starts, 1);
  assert.equal((await handlers['perf:trace']({}, {})).ok, false);
  joined.resolve(1);
  await drain;
});

function utilityFixture({ bridge = false, unresponsive = false, activities } = {}) {
  const children = [], commands = [], updates = [], handlers = {};
  const locale = { getLocale: () => 'zh-TW', tr: x => x, withLocale: (_, fn) => fn(), setLocale() {}, normalizeLocale: x => x };
  const platform = { isHarmonyDevice: () => false };
  const utilityProcess = { fork(filename) {
    assert.match(filename, /performance-worker\.cjs$/);
    const child = new EventEmitter(), port = new EventEmitter();
    children.push(child);
    child.sent = [];
    child.kills = 0;
    child.kill = () => { child.kills++; if (!unresponsive) child.emit('exit', 0); return true; };
    port.postMessage = value => child.emit('message', structuredClone(value));
    child.postMessage = message => {
      child.sent.push(message);
      if (bridge) port.emit('message', { data: structuredClone(message) });
      else if (message.action === 'start' || message.action === 'shutdown' && !unresponsive) {
        port.postMessage({ type: 'response', id: message.id, ok: true });
      }
    };
    if (bridge) load('performance-worker', {
      './localization.cjs': locale, './device-platform.cjs': platform,
      child_process: { execFile(command, args, opts, done) {
        commands.push({ command, args: Array.from(args) });
        queueMicrotask(() => done(null, '__SCRCPY_GUI_MEMINFO__\nMemTotal: 1000\nMemAvailable: 500\n', ''));
        return { kill() {} };
      } }
    }, { process: { type: 'utility', parentPort: port }, setInterval: () => 1, clearInterval() {} });
    return child;
  } };
  const service = load('performance-monitor', {
    electron: { app: { isPackaged: false, getPath: () => 'fixture' }, utilityProcess },
    worker_threads: { Worker: class { constructor() { throw Error('Windows host must not launch worker threads'); } } },
    fs: { readFileSync: () => '{"memory":45}' },
    './localization.cjs': locale, './device-platform.cjs': platform,
    './vip.cjs': { getStatusAsync: async () => ({}) },
    './membership-entitlements.cjs': { canUseMembershipFeature: () => false },
    './adb-runtime.cjs': { getAdbCommand: () => 'fixture-adb' },
    './device-registry.cjs': { resolveDeviceRef: (_, options) => {
      assert.equal(options.requireBinding, true);
      return { ...options.deviceRef, transportId: '27' };
    } },
    './app-context.cjs': { broadcastToAllWindows: (_, value) => updates.push(value) }
  }, { process: { type: 'browser', platform: 'win32' }, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 100)) });
  service.register({ handle: (name, fn) => { handlers[name] = fn; } }, activities);
  const call = name => handlers['perf:' + name]({}, { deviceId: 'A', intervalMs: 5000 });
  return { call, service, children, commands, updates };
}

test('performance activity cancellation cannot stop a replacement monitor and broadcasts the stop',async()=>{
  const registry = require('../electron/lib/workbench-activity.cjs').createActivityRegistry();
  const activities = require('../electron/lib/runtime-activity.cjs').createRuntimeActivities(registry);
  const f = utilityFixture({bridge:true,activities});
  assert.equal((await f.call('start')).ok,true);
  const [first] = registry.list().items;
  assert.equal((await f.call('start')).ok,true);
  assert.equal((await registry.cancel(first.id)).ok,false);
  const [next] = registry.list().items;
  assert.equal((await registry.cancel(next.id)).ok,true);
  assert.equal(f.updates.at(-1).running,false);
  assert.equal((await f.call('state')).monitor,null);
  await f.service.cleanup();
});

test('Windows sampler uses the utility port, persisted thresholds and verified transport on its first requests', async () => {
  const f = utilityFixture({ bridge: true });
  const start = await f.call('start');
  assert.equal(start.ok, true, start.error);
  await new Promise(resolve => setImmediate(resolve));
  const { history } = await f.call('state');
  assert.equal(history[0].warnings[0].type, 'memory');
  assert.equal(f.children[0].sent[0].locale, 'zh-TW');
  assert.equal(f.commands[0].command, 'fixture-adb');
  assert.deepEqual(f.commands[0].args.slice(0, 2), ['-s', 'A']);
  const snapshot = await f.service.collectSnapshot('A', false, {
    deviceRef: { transport: 'adb', transportId: 'unverified', generation: 9 }, captureId: 'case', includeFps: false
  });
  assert.deepEqual(f.commands.at(-1).args.slice(0, 2), ['-t', '27']);
  assert.equal(snapshot.warnings[0].type, 'memory');
  assert.equal(f.children[0].sent.at(-1).captureId, 'case');
  await f.service.cleanup();
  assert.equal(f.children[0].sent.at(-1).action, 'shutdown');
  assert.equal(f.children[0].kills, 1);
});

test('utility failure rejects pending work once and late replies cannot affect a fresh monitor', async () => {
  const f = utilityFixture();
  assert.equal((await f.call('start')).ok, true);
  const old = f.children[0];
  const pending = assert.rejects(f.service.collectSnapshot('A', false));
  old.emit('error', 'FatalError', 'location', 'private diagnostic');
  await pending;
  assert.equal(old.kills, 1);
  assert.equal(f.children.length, 1);
  assert.equal(f.updates.length, 1);
  assert.equal((await f.call('state')).monitor.running, false);
  assert.equal((await f.call('start')).ok, true);
  const current = f.children[1];
  assert.deepEqual(current.sent.map(m => m.action), ['start']);
  const { startedAt } = (await f.call('state')).monitor;
  old.emit('message', { type: 'snapshot', deviceId: 'A', startedAt, snapshot: { timestamp: 1 } });
  old.emit('exit', 1);
  current.emit('message', { type: 'snapshot', deviceId: 'A', startedAt, snapshot: { timestamp: 2 } });
  const restored = await f.call('state');
  assert.equal(restored.monitor.running, true);
  assert.deepEqual(Array.from(restored.history, item => item.timestamp), [2]);
  current.emit('exit', 0);
  assert.equal((await f.call('state')).monitor.running, false);
  assert.equal(f.children.length, 2);
  await f.service.cleanup();
});

test('a nonresponsive Windows sampler is killed on shutdown with no automatic restart', async () => {
  const f = utilityFixture({ unresponsive: true });
  assert.equal((await f.call('start')).ok, true);
  const drain = f.service.cleanup();
  assert.equal(drain, f.service.cleanup());
  await drain;
  assert.equal(f.children[0].kills, 1);
  assert.equal((await f.call('start')).ok, false);
  assert.equal(f.children.length, 1);
});
