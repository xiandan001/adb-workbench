const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const { createMainTitleBar } = require('../electron/lib/main-titlebar.cjs');

function graphics(storage, driver = '8086:ABCD:32.0.101.10', release = '10.0.22621') {
  const { configureDesktopGraphics } = require('../electron/lib/desktop-graphics.cjs');
  const app = new EventEmitter(), switches = [];
  app.getPath = () => __dirname;
  app.commandLine = { appendSwitch: key => switches.push(key) };
  const policy = configureDesktopGraphics({ app, platform: 'win32', release, storage, driver: () => driver });
  return { app, policy, switches };
}

test('only a locally confirmed Win11 display/driver combination uses the reversible redirected compositor', () => {
  let saved = '';
  const store = { readFileSync: () => saved, writeFileSync: (_, value) => { saved = value; } };
  const first = graphics(store);
  assert.deepEqual(first.switches, []);
  assert.equal(first.policy.read().enabled, false);
  assert.equal(first.policy.set('yes'), null);
  assert.equal(first.policy.set(true).enabled, true);
  assert.equal(first.policy.read().applied, false);
  assert.doesNotMatch(saved, /8086:ABCD|32\.0\.101/);
  const again = graphics(store);
  assert.deepEqual(again.switches, ['disable-direct-composition']);
  assert.equal(again.policy.read().applied, true);
  for (const [driver, os] of [['8086:ABCD:32.0.101.11'], ['10DE:ABCD:32.0.101.10'], [''], [undefined, '10.0.19045'], [undefined, '10.0.26100']]) {
    assert.deepEqual(graphics(store, driver, os).switches, []);
  }
  assert.equal(again.policy.set(false).enabled, false);
  assert.deepEqual(graphics(store).switches, []);
  assert.equal(graphics(store, '').policy.set(true), null);
  saved = 'malformed';
  assert.deepEqual(graphics(store).switches, []);
  store.writeFileSync = () => { throw Error('disk full'); };
  assert.equal(graphics(store).policy.set(true), null);
});

test('graphics IPC validates top frame, measures first paint once and records only confirmed GPU restarts', () => {
  const { app, policy } = graphics({ readFileSync: () => '', writeFileSync() {} });
  const frame = { url: pathToFileURL(join(__dirname, 'dist/index.html')).href };
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents: { mainFrame: frame, isDestroyed: () => false } });
  const handlers = {};
  const title = createMainTitleBar({ appRoot: __dirname, getOwner: () => owner, graphics: policy });
  title.register({ on() {}, handle: (name, fn) => { handlers[name] = fn; } });
  title.attachWindow(owner); owner.emit('ready-to-show');
  const event = { sender: owner.webContents, senderFrame: frame };
  const update = handlers['desktop-graphics:set'], read = handlers['desktop-graphics:get'];
  assert.equal(update({ ...event, senderFrame: { ...frame } }, true), null);
  assert.equal(read({ ...event, sender: {} }), null);
  assert.ok(Number.isInteger(read(event).firstPaintMs));
  let pid = 101;
  app.getAppMetrics = () => [{ type: 'GPU', pid }];
  app.emit('gpu-info-update'); app.emit('gpu-info-update');
  app.emit('child-process-gone', {}, { type:'Utility' });
  assert.equal(read(event).gpuExits, 0);
  app.emit('child-process-gone', {}, { type:'GPU' });
  assert.equal(read(event).gpuExits, 1);
  assert.equal(read(event).gpuRestarts, 0);
  pid++; app.emit('gpu-info-update'); app.emit('gpu-info-update');
  assert.equal(read(event).gpuRestarts, 1);
});

test('progress bursts are committed once per frame; failure, completion and final cursor survive visibility changes', async t => {
  const { subscribeTaskState } = await import('../src/shared/taskStateFeed.js');
  const frames = new Map(), events = [], listeners = new EventEmitter();
  let next = 0, send, reads = 0;
  const previous = global.document;
  t.after(() => { if (previous) global.document = previous; else delete global.document; });
  global.document = { hidden: false,
    addEventListener: listeners.on.bind(listeners), removeEventListener: listeners.off.bind(listeners),
    defaultView: { requestAnimationFrame(fn) { frames.set(++next, fn); return next; }, cancelAnimationFrame(id) { frames.delete(id); } } };
  const api = { onTaskCenterUpdate(fn) { send = fn; }, async taskState() { reads++; return { revision:1, activeTasks:[], history:[] }; } };
  const off = subscribeTaskState(api, event => events.push(event));
  await new Promise(resolve => setImmediate(resolve));
  const progress = (revision, status = 'running') => send({ revision, upserts:[{ id:'task', status, progress:revision }] });
  for (let i = 2; i <= 401; i++) progress(i);
  assert.equal(events.length, 1);
  assert.equal(frames.size, 1);
  const flush = [...frames.values()][0]; frames.clear(); flush();
  assert.equal(events.at(-1).activeTasks[0].progress, 401);
  progress(402);
  document.hidden = true; listeners.emit('visibilitychange');
  for (let i = 403; i <= 802; i++) progress(i);
  assert.equal(events.length, 2); assert.equal(frames.size, 0);
  document.hidden = false; listeners.emit('visibilitychange');
  assert.equal(events.at(-1).revision, 802);
  progress(803); progress(804, 'failed');
  assert.equal(events.at(-1).activeTasks[0].status, 'failed');
  send({ revision:805, activeTasks:[], history:[{ id:'task', status:'failed' }] });
  assert.equal(events.at(-1).history.length, 1);
  assert.equal(frames.size, 0); assert.equal(reads, 1);
  progress(806); off();
  assert.equal(frames.size, 0); assert.equal(listeners.listenerCount('visibilitychange'), 0);
});

function loadEffect(file, token, context) {
  const source = fs.readFileSync(join(__dirname, '../src/components', file), 'utf8');
  let effect;
  traverse(parser.parse(source, { sourceType:'module', plugins:['jsx'] }), {
    CallExpression({node}) {
      if (node.callee.name !== 'useEffect') return;
      const fn = node.arguments[0];
      const snippet = source.slice(fn.start, fn.end);
      if (snippet.includes(token)) effect = snippet;
    },
  });
  assert.ok(effect);
  return vm.runInNewContext('(' + effect + ')', context);
}

test('hidden performance charts read one authoritative history on restore, errors and invalidation remain immediate', () => {
  const events = new EventEmitter(), snapshots = [], reads = [], failures = [], timers = new Map();
  const context = {
    selectedDeviceId:'A', deviceContextRef:{current:{deviceId:'A'}}, runningDeviceRef:{current:''},
    lastUiUpdateRef:{current:0}, latestEventRevision:{current:0}, uiUpdateTimerRef:{current:null}, pendingUpdateRef:{current:null},
    window:{electronAPI:{ onPerformanceUpdate(fn) { events.on('sample', fn); return () => events.off('sample', fn); } }},
    document:{ hidden:false, addEventListener:events.on.bind(events), removeEventListener:events.off.bind(events) },
    setTimeout(fn) { timers.set(1,fn); return 1; }, clearTimeout(id) { timers.delete(id); },
    setDataDeviceId(){}, setRunning(){}, setHasMonitorSample(){}, setHistory(){}, setSnapshot(){},
    setSampleError: error => { if (error) failures.push(error); },
    applyPerformanceSnapshot: sample => snapshots.push(sample.timestamp), refreshPerformanceState:async id => reads.push(id),
  };
  const dispose = loadEffect('PerformanceDashboard.jsx', 'onPerformanceUpdate', context)();
  const emit = n => events.emit('sample',{ ok:true, running:true, revision:n, deviceId:'A', snapshot:{timestamp:n} });
  emit(1); emit(2);
  assert.equal(timers.size,1);
  context.document.hidden = true; events.emit('visibilitychange');
  assert.equal(timers.size,0);
  for (let i=3;i<=50;i++) emit(i);
  assert.deepEqual(snapshots,[1]);
  context.document.hidden = false; events.emit('visibilitychange'); events.emit('visibilitychange');
  assert.deepEqual(reads,['A']); assert.equal(snapshots.at(-1),50);
  context.document.hidden = true; events.emit('visibilitychange');
  emit(51); events.emit('sample',{ ok:false, deviceId:'A', error:'lost', revision:52, historyInvalidated:true });
  assert.deepEqual(failures,['lost']); assert.equal(snapshots.at(-1),50);
  dispose();
  assert.equal(events.listenerCount('visibilitychange'),0);
});

test('an unchanged SSH session and history revision do not reread local commands on every route switch', async () => {
  const reads = [], cache = { current:null }, historyTicket = {current:0};
  const context = {
    active:true, historyRevision:0, session:{id:'A'}, loadedHistory:cache, historyTicket,
    setHistory(){}, setHistoryError(){}, sshResult:x=>x,
    window:{electronAPI:{sshHistoryList: async ({sessionId})=>{reads.push(sessionId);return {success:true,entries:[]};}}},
  };
  const run = async () => {
    const cleanup = loadEffect('ssh/SshTerminal.jsx','sshHistoryList',context)();
    await new Promise(resolve => setImmediate(resolve));
    cleanup?.();
  };
  await run(); await run();
  assert.deepEqual(reads,['A']);
  context.historyRevision++; await run();
  context.session.id='B'; await run();
  context.session.profileId='new-profile'; await run();
  context.session.username='other'; await run();
  context.session.port=2200; await run();
  context.session.host='another'; await run();
  assert.deepEqual(reads,['A','A','B','B','B','B','B']);
});

test('a failed task cursor repair is visible, retries only the snapshot and never replays a command', async () => {
  const { subscribeTaskState, refreshTaskState } = await import('../src/shared/taskStateFeed.js');
  let listen, reads=0;
  const states = [];
  const api = {
    onTaskCenterUpdate(cb) { listen = cb; },
    taskState:async () => {
      if (++reads === 2) throw Error('read denied');
      return { revision:reads, activeTasks:[], history:reads === 3 ? [{status:'failed'}] : [] };
    },
  };
  const off = subscribeTaskState(api, state => states.push(state));
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  listen({revision:3, upserts:[{status:'running', id:'task'}]});
  await settle();
  assert.equal(states.at(-1).progressGap, true);
  assert.equal(states.at(-1).revision,1);
  refreshTaskState(api); refreshTaskState(api); await settle();
  assert.equal(reads,3); assert.equal(states.at(-1).history[0].status,'failed');
  assert.ok(!states.at(-1).progressGap);
  off(); refreshTaskState(api); await settle(); assert.equal(reads,3);
});
