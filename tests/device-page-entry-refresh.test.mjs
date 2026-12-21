import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { resolveActiveDeviceId } from '../src/shared/deviceWorkflow.js';
import { tr } from '../src/shared/i18n.js';
import { centerPage } from '../src/shared/workbenchCenters.js';

const require = createRequire(import.meta.url), { parse } = require('@babel/parser'), traverse = require('@babel/traverse').default;
const source = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8'), ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
const declarations = new Map(), connectionDeclarations = new Map(), effects = [];
let discoveryNoticeGate, discoveryNoticeText, sidebarNavigation, settingsStickyClasses, toolbarRefresh;
traverse(ast, {
  VariableDeclarator({ node, parent }) {
    if (['setActiveTab', 'fetchDevices', 'refreshDevicesManually', 'previousDevicePageRef', 'refreshConnectionHistory', 'selectCenterLeaf', 'navigateSidebar'].includes(node.id.name)) declarations.set(node.id.name, parent);
    if (['hasOnlineDevice', 'hasConnectionRows', 'showConnectionForm'].includes(node.id.name)) connectionDeclarations.set(node.id.name, parent);
    if (node.id.name === 'error' && source.slice(node.init?.start, node.init?.end).includes('discoveryNotice')) discoveryNoticeText = source.slice(node.init.start, node.init.end);
  },
  CallExpression({ node, parent }) {
    if (node.callee.name !== 'useEffect') return;
    const body = source.slice(node.arguments[0].start, node.arguments[0].end);
    if (body.includes('previousDevicePageRef.current') || body.includes("document.addEventListener('visibilitychange'") || body.includes('loadInitialSettings();')) effects.push(parent);
  },
  JSXAttribute({ node, parent }) {
    if (parent.name?.name === 'WorkbenchSidebar' && node.name.name === 'onNavigate' &&
        node.value?.expression?.type === 'Identifier') sidebarNavigation = node.value.expression.name;
    if (parent.name?.name === 'button' && node.name.name === 'onClick' && node.value?.expression?.name === 'refreshDevicesManually') toolbarRefresh = node.value.expression.name;
  },
  JSXElement({ node }) {
    if (!node.children.some(child => child.type === 'JSXElement' && child.openingElement.name.name === 'SettingsCategoryTabs')) return;
    const classes = node.openingElement.attributes.find(attribute => attribute.name?.name === 'className');
    settingsStickyClasses = classes?.value?.expression?.quasis?.flatMap(quasi => quasi.value.cooked.trim().split(/\s+/));
  },
  JSXExpressionContainer({ node }) {
    const expression = node.expression;
    if (expression.type === 'LogicalExpression' && expression.right.type === 'JSXElement' &&
        source.slice(expression.right.start, expression.right.end).includes('data-device-discovery-warning')) {
      discoveryNoticeGate = source.slice(expression.left.start, expression.left.end);
    }
  },
});

test('device discovery warnings do not appear in preferences or independent transport workspaces', () => {
  assert.ok(discoveryNoticeGate, 'Evaluate the actual discovery banner render gate');
  const available = (activeTab, error) => noticeVisible(activeTab, error);
  for (const page of ['firmware', 'serial', 'ssh', 'settings']) assert.equal(available(page, 'HDC unavailable'), false, page);
  for (const page of ['devices', 'tasks', 'performance']) assert.equal(available(page, 'HDC unavailable'), true, page);
  assert.equal(available('devices', ''), false);
});
test('settings category tabs pin without pulling over preceding settings notices', () => {
  assert.ok(settingsStickyClasses?.includes('sticky'));
  assert.ok(settingsStickyClasses.includes('top-0'));
  assert.equal(settingsStickyClasses.some(token => /(?:^|:)-(?:mt|top)-/.test(token)), false);
  assert.match(source, /\{workspaceSaveError && <div role="status"/);
  assert.match(source, /\{applicationSaveError && <div role="status"/);
});
const noticeVisible = (activeTab, error) => Boolean(runInNewContext(discoveryNoticeGate, { activeTab, error }));

const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture({ page = 'devices', initialRows = [], discover = async () => initialRows } = {}) {
  assert.ok(declarations.get('previousDevicePageRef'), 'App must fence a real device-page transition');
  assert.ok(declarations.has(sidebarNavigation), 'Exercise the callback actually bound to the sidebar');
  assert.equal(effects.length, 3, 'Execute the actual entry, startup and polling effects');
  const ordered = [...declarations.values(), ...effects].sort((first, second) => first.start - second.start);
  const effectSlots = [], refs = [], memoSlots = [], jobs = [], listeners = new Map(), timers = new Map(), calls = [];
  const state = { devices: initialRows, active: initialRows[0]?.id || '', loading: false, discoveryNotice: { channels: [], failure: '' },
    get error() { return runInNewContext(discoveryNoticeText, { tr, discoveryNotice: this.discoveryNotice }); } };
  let navigation = { activeTab: page, sshVisited: false, aiToolsVisited: false, aiVisited: false }, effectIndex, refIndex, memoIndex, timerId = 0;
  const target = name => ({ addEventListener: (event, callback) => listeners.set(name + ':' + event, callback), removeEventListener: event => listeners.delete(name + ':' + event) });
  const membershipOriginRef = { current: null };
  const context = {
    tr, resolveActiveDeviceId, centerPage, rememberedCenterPages: { current: {} },
    performance, routeStart: { current: 0 },
    historyVersion: { current: 0 }, worksetTargetRef: { current: '' }, devicesRef: { current: initialRows },
    membershipOriginRef, rememberMembershipOrigin: origin => { membershipOriginRef.current = origin; },
    document: { ...target('document'), visibilityState: 'visible' },
    window: { ...target('window'), electronAPI: {
      getDevices: async (progress, options) => { calls.push('getDevices'); return discover(progress,options); }, loadAllSettings: async () => ({ success: true, data: {} }),
      loadConnectionHistory: async () => ({ success: true, data: [] }), loadTerminalHistory: async () => ({ success: true, data: [] }),
    } },
    setNavigation: update => { navigation = update(navigation); }, setDevices: update => { state.devices = update(state.devices); },
    setActiveDeviceId: update => { state.active = update(state.active); }, setLoading: value => { state.loading = value; },
    setDiscoveryNotice: value => { state.discoveryNotice = typeof value === 'function' ? value(state.discoveryNotice) : value; },
    useCallback(callback, deps) {
      const index = memoIndex++, previous = memoSlots[index];
      if (previous && deps.every((value, i) => value === previous.deps[i])) return previous.callback;
      memoSlots[index] = { callback, deps }; return callback;
    },
    useMemo(callback) { const index = memoIndex++; return memoSlots[index] || (memoSlots[index] = callback()); },
    useRef(value) { const index = refIndex++; return refs[index] || (refs[index] = { current: value }); },
    useEffect(callback, deps) {
      const index = effectIndex++, previous = effectSlots[index];
      if (previous && deps.every((value, dependency) => Object.is(value, previous.deps[dependency]))) return;
      const slot = { deps, cleanup: previous?.cleanup }; effectSlots[index] = slot;
      jobs.push(() => { slot.cleanup?.(); slot.cleanup = callback(); });
    },
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; }, clearTimeout: id => timers.delete(id),
    setCustomThemes() {}, setCustomThemesLoaded() {}, setConnectionHistory() {}, setTerminalCommandHistory() {}, setHarmonyTerminalCommandHistory() {},
    pathPreferences: { hydrate() {} },
  };
  assert.ok(toolbarRefresh, 'Exercise the actual manual refresh button handler');
  const program = `(function renderEntry(navigation) { const { activeTab } = navigation; ${ordered.map(node => source.slice(node.start, node.end)).join('\n')} return { manual: ${toolbarRefresh}, navigate: ${sidebarNavigation} }; })`;
  const renderActual = runInNewContext(program, context); let current;
  const render = () => { effectIndex = 0; refIndex = 0; memoIndex = 0; current = renderActual(navigation); for (const job of jobs.splice(0)) job(); return current; };
  render();
  return { state, calls, render, manual: () => current.manual(),
    notice: (page = navigation.activeTab) => noticeVisible(page, state.error),
    click: next => { current.navigate(next); render(); },
    fire: event => { assert.ok(listeners.has(event)); listeners.get(event)(); },
    tick: () => { const [id, job] = timers.entries().next().value; assert.equal(job.delay, 5000); timers.delete(id); return job.callback(); },
    dispose: () => { for (const slot of effectSlots) slot.cleanup?.(); },
  };
}

test('initial startup remains one discovery and actual same-page navigation or rerenders add none', async t => {
  for (const page of ['devices', 'settings']) {
    const h = fixture({ page }); t.after(h.dispose); await flush(); assert.equal(h.calls.length, 1);
    h.render(); h.click(page); h.render(); await flush(); assert.equal(h.calls.length, 1);
  }
});

test('repeated background failures never show a banner or mark retained rows confirmed', async t => {
  const online = { id: 'USB-A', model: 'Retained device', status: 'device' };
  const healthy = { devices: [online], channels: { adb: 'ready', hdc: 'ready' } };
  const unavailable = { devices: [{ ...online, status: 'unconfirmed' }], channels: { adb: 'unconfirmed', hdc: 'ready' } };
  let response = healthy;
  const h = fixture({ page: 'tasks', initialRows: [online], discover: async report => {
    report(response);
    report(response);
    return response;
  } });
  t.after(h.dispose);
  await flush();
  response = unavailable;
  await h.tick();
  assert.equal(h.notice(), false);
  assert.equal(h.notice('devices'), false);
  assert.equal(h.state.active, online.id);
  assert.equal(h.state.devices[0].status, 'unconfirmed', 'Presentation must not mark a failed ADB transport confirmed');
  await h.tick();
  assert.equal(h.notice(), false);
  response = healthy;
  await h.tick();
  assert.equal(h.notice(), false);
  assert.equal(h.state.devices[0].status, 'device');
  response = unavailable;
  await h.manual();
  assert.equal(h.notice(), true, 'Explicit refresh still reports a failed probe immediately');
});

test('background failures with no retained device stay quiet; manual IPC failures still give feedback', async t => {
  let fail = false;
  const h = fixture({ page: 'tasks', discover: async () => {
    if (fail) throw new Error('ADB unavailable');
    return [];
  } });
  t.after(h.dispose);
  await flush();
  fail = true;
  await h.tick();
  assert.equal(h.notice(), false);
  assert.deepEqual(h.state.devices, []);
  await h.manual();
  assert.equal(h.notice(), true);
  assert.match(h.state.error, /ADB unavailable/);
});

test('each committed other-page to devices transition uses the actual sidebar callback exactly once', async t => {
  const h = fixture(); t.after(h.dispose); await flush();
  h.click('settings'); await flush(); assert.equal(h.calls.length, 1);
  h.click('devices'); await flush(); assert.equal(h.calls.length, 2);
  h.render(); h.click('devices'); await flush(); assert.equal(h.calls.length, 2);
  h.click('serial'); h.click('devices'); await flush(); assert.equal(h.calls.length, 3);
});

test('entry, manual, polling and visibility discovery share one flight and retain displayed rows while pending', async t => {
  const rows = [{ id: 'USB-A', model: 'Named fixture', status: 'device' }]; let release, pending = false;
  const h = fixture({ initialRows: rows, discover: () => pending ? new Promise(resolve => { release = resolve; }) : Promise.resolve(rows) }); t.after(h.dispose); await flush();
  pending = true; h.click('settings'); const manual = h.manual(); await flush();
  assert.equal(h.calls.length, 2); assert.equal(h.state.devices, rows); assert.equal(h.state.loading, true);
  const poll = h.tick(); h.click('devices'); h.fire('window:focus'); h.fire('document:visibilitychange'); await flush();
  assert.equal(h.calls.length, 2); assert.equal(h.state.devices, rows);
  release(rows); await manual; await poll; await flush(); assert.equal(h.state.loading, false); assert.equal(h.state.active, 'USB-A');
});

test('failed page-entry refresh keeps prior identities and selection and the next entry can recover', async t => {
  const rows = [{ id: 'WiFi-A:5555', model: 'Retained board', status: 'device' }]; let reject = false;
  const h = fixture({ initialRows: rows, discover: async () => { if (reject) throw Error('isolated discovery failure'); return rows; } }); t.after(h.dispose); await flush();
  reject = true; h.click('settings'); h.click('devices'); await flush();
  assert.equal(h.calls.length, 2); assert.equal(h.state.devices.length, 1); assert.equal(h.state.devices[0].id, rows[0].id);
  assert.equal(h.state.devices[0].model, rows[0].model); assert.equal(h.state.devices[0].status, 'unconfirmed');
  assert.equal(h.state.active, rows[0].id); assert.equal(h.state.loading, false); assert.equal(h.state.error, '');
  reject = false; h.click('serial'); h.click('devices'); await flush(); assert.equal(h.calls.length, 3);
  assert.deepEqual(h.state.devices, rows); assert.equal(h.state.error, '');
});

test('manual refresh joins the ongoing automatic probe and reports its complete failure only once', async t => {
  const row = { id: 'USB-A', status: 'device' };
  let complete, publish, suspend = false;
  const h = fixture({ initialRows: [row], discover: async progress => {
    if (!suspend) return [row];
    publish = progress;
    return new Promise(resolve => { complete = resolve; });
  } });
  t.after(h.dispose); await flush(); suspend = true;
  const pending = h.tick(); await flush();
  const manual = h.manual(); const duplicate = h.manual(); await flush();
  assert.equal(h.calls.length, 2);
  assert.equal(manual, duplicate);
  assert.equal(h.state.loading, true);
  const failed = { devices: [{ ...row, status: 'unconfirmed' }], channels: { adb: 'unconfirmed', hdc: 'ready' } };
  publish(failed); publish(failed);
  assert.equal(h.notice(), false, 'Only the complete IPC result creates the manual notice');
  complete(failed); await pending; await manual;
  assert.equal(h.state.active, row.id);
  assert.equal(h.state.loading, false);
  assert.match(h.state.error, /ADB/);
});

test('manual refresh replaces a stalled auto request; neither its late progress nor its result can overwrite the newer list', async t => {
  const row = {id:'USB-A',status:'device',transport:'adb'};
  let release, stale, pending=false;
  const h=fixture({initialRows:[row],discover:(progress, options)=>{
    if (!pending) return [row];
    if (options.manual) {
      progress({devices:[{...row,status:'unconfirmed'}],channels:{adb:'pending',hdc:'ready'}});
      assert.equal(h.state.devices[0].status,'device');
      return {devices:[row],channels:{adb:'ready',hdc:'ready'}};
    }
    stale=progress;
    return new Promise(resolve=>{release=resolve;});
  }});
  t.after(h.dispose); await flush();
  pending=true;
  const tick=h.tick(); await flush();
  await new Promise(resolve=>setTimeout(resolve,530));
  const first=h.manual(); assert.equal(first,h.manual());
  await first;
  assert.equal(h.calls.length,3);
  stale([]); release([]); await tick;
  assert.equal(h.state.active,row.id);
  assert.deepEqual(h.state.devices,[row]);
  assert.equal(h.state.loading,false);
});

test('exhausted ADB retries show one compact hint that clears on recovery without changing the selected target',async t=>{
  const row={id:'USB-A',status:'device',transport:'adb'};
  let value=[row];
  const h=fixture({initialRows:[row],discover:async()=>value});
  t.after(h.dispose); await flush();
  value={devices:[{...row,status:'unconfirmed'}],channels:{adb:'unconfirmed',hdc:'ready'},adbIssue:'TIMEOUT'};
  await h.tick();
  assert.equal(h.state.discoveryNotice.adbIssue,'TIMEOUT');
  const firstCheck=h.state.discoveryNotice.checkedAt;
  assert.ok(firstCheck > 0);
  assert.equal(h.state.active,row.id);
  await new Promise(resolve=>setTimeout(resolve,10));
  await h.manual();
  assert.ok(h.state.discoveryNotice.checkedAt>firstCheck);
  assert.equal(h.state.error,'');
  value={devices:[row],channels:{adb:'ready',hdc:'ready'}};
  await h.tick();
  assert.equal(h.state.discoveryNotice.adbIssue,undefined);
  assert.equal(h.state.discoveryNotice.checkedAt,undefined);
  assert.equal(h.state.devices[0].status,'device');
});

test('an already recovered channel clears its manual warning while another channel is still pending', async t => {
  const android = { id: 'USB-A', status: 'device' };
  const harmony = { id: 'hdc:B', status: 'device' };
  let mode = 'initial', publish, complete;
  const h = fixture({ initialRows: [android, harmony], discover: async progress => {
    if (mode === 'initial') return [android, harmony];
    if (mode === 'manual-failure') return { devices: [{ ...android, status: 'unconfirmed' }, harmony], channels: { adb: 'unconfirmed', hdc: 'ready' } };
    publish = progress;
    return new Promise(resolve => { complete = resolve; });
  } });
  t.after(h.dispose); await flush(); mode = 'manual-failure'; await h.manual();
  assert.match(h.state.error, /ADB/);
  mode = 'partial-progress'; const pending = h.tick(); await flush();
  publish({ devices: [android, harmony], channels: { adb: 'ready', hdc: 'pending' } });
  assert.equal(h.state.error, '', 'Clear recovered ADB without waiting for HDC');
  complete({ devices: [android, { ...harmony, status: 'unconfirmed' }], channels: { adb: 'ready', hdc: 'unconfirmed' } });
  await pending;
  assert.equal(h.state.error, '', 'A different channel failing in the background must not replace the manual warning');
  assert.equal(h.state.active, android.id);
});

test('retained unconfirmed rows keep the existing connection layout without counting as online', () => {
  const evaluate = (devices, connectionFormOpen = false, initial = false) => runInNewContext(
    `${[...connectionDeclarations.values()].sort((a, b) => a.start - b.start).map(node => source.slice(node.start, node.end)).join('\n')} JSON.stringify({ hasOnlineDevice, hasConnectionRows, showConnectionForm });`,
    { devices, connectionFormOpen, discoveryNotice:{initial} });
  const unconfirmed = [{ id: 'USB-A', status: 'unconfirmed' }];
  assert.deepEqual(JSON.parse(evaluate(unconfirmed)), { hasOnlineDevice: false, hasConnectionRows: true, showConnectionForm: false });
  assert.equal(JSON.parse(evaluate(unconfirmed, true)).showConnectionForm, true);
  assert.deepEqual(JSON.parse(evaluate([])), { hasOnlineDevice: false, hasConnectionRows: false, showConnectionForm: true });
  assert.equal(JSON.parse(evaluate([], false, true)).showConnectionForm, false);
  assert.equal(JSON.parse(evaluate([], true, true)).showConnectionForm, true);
});
