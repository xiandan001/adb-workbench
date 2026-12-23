const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const source = fs.readFileSync(path.join(__dirname, '../electron/main.cjs'), 'utf8');
test('Windows 11 applies only a matching compositor preference before startup, never disabling GPU rendering', () => {
  for (const [platform, release, enabled] of [
    ['win32', '10.0.22621', true], ['win32', '10.0.22621', false],
    ['win32', '10.0.22000', true], ['win32', '10.0.19045', false], ['linux', '6.8.0', false], ['darwin', '23.4.0', false],
  ]) {
    const switches = [];
    const stop = new Error('stop before setting up services');
    const app = Object.assign(new EventEmitter(), { commandLine:{appendSwitch:key=>switches.push(key)}, getPath:()=>__dirname,
      setPath() {}, getAppPath:()=>__dirname });
    const version = '8086:ABCD:32.0.101.10';
    const redirect = require('node:crypto').createHash('sha256').update(release + ':' + version).digest('hex');
    const storage = { readFileSync: () => JSON.stringify({ redirect:enabled ? redirect : '' }) };
    assert.throws(() => vm.runInNewContext(source, {
      process:{platform},
      require(name) {
        if (name === 'electron') return { app };
        if (name === 'path') return path;
        if (name === 'fs') return { existsSync:()=>true };
        if (name === './lib/main-titlebar.cjs') return { loadMainCaption:()=>({ displaySignature:()=>version }) };
        if (name === './lib/desktop-graphics.cjs') return { configureDesktopGraphics: options =>
          require('../electron/lib/desktop-graphics.cjs').configureDesktopGraphics({ ...options, platform, release, storage }) };
        if (name === './lib/application-log.cjs') throw stop;
        if (name === './lib/installer-startup-guard.cjs') return {runUnlessInstalling:(_ctx,start)=>start()};
        return {};
      },
    }), err=>err===stop);
    assert.deepEqual(switches, enabled ? ['disable-direct-composition'] : []);
  }
});
const ast = parser.parse(source, { sourceType: 'script' });
function extract(select) {
  let found;
  traverse(ast, { enter({ node }) { const result = select(node); if (result) found = result; } });
  assert.ok(found);
  return '(' + source.slice(found.start, found.end) + ')';
}
const createSource = extract(node => node.type === 'FunctionDeclaration' && node.id.name === 'createWindow' ? node : null);
const secondSource = extract(node => node.type === 'CallExpression' && node.callee.property?.name === 'on' && node.arguments[0]?.value === 'second-instance' ? node.arguments[1] : null);
const cleanupSource = extract(node => node.type === 'FunctionDeclaration' && node.id.name === 'cleanupRuntimeResources' ? node : null);
const beforeQuitSource = extract(node => node.type === 'FunctionDeclaration' && node.id.name === 'cleanupBeforeQuit' ? node : null);

function harness() {
  const calls = []; const windows = []; const presentations = [];
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.webContents = new EventEmitter(); this.webContents.setWindowOpenHandler=handler=>{this.panelHandler=handler;}; windows.push(this);
      this.menuVisible = true; this.menuVisibilityCalls = []; this.menuReplacements = [];
      this.webContents.getURL = () => 'file:///app/dist/index.html';
      this.webContents.openDevTools = () => calls.push('devtools');
    }
    loadFile(file) { this.menuVisibleAtLoad = this.menuVisible; calls.push('load:' + file); return Promise.resolve(); }
    loadURL(url) { this.menuVisibleAtLoad = this.menuVisible; calls.push('url:' + url); return Promise.resolve(); }
    setMenuBarVisibility(value) { this.menuVisible = value; this.menuVisibilityCalls.push(value); }
    setMenu(value) { this.menuReplacements.push(value); }
    isDestroyed() { return false; }
    isMinimized() { return false; }
    show() { calls.push('show'); }
    focus() { calls.push('focus'); }
  }
  const ctx = { setMainWindow(win) { ctx.current = win; calls.push('context'); }, getMainWindow: () => ctx.current, getLogAnalyzerWindow: () => null };
  const cleanupModule = label => ({ cleanup: () => calls.push(label) });
  const context = { BrowserWindow: Window, path, __dirname: path.resolve('electron'), ctx, isDev: false,
    localization: require('../electron/lib/localization.cjs'), tr: require('../electron/lib/localization.cjs').tr,
    feedback: { record() {}, cleanup() {} }, applicationLog: { cleanup: async () => {} }, setTimeout, clearTimeout,
    flashJournal: { flush: async () => {} },
    directFirmware: { isProtected: () => false, cancelPending: () => calls.push('flash-wait-cancelled') },
    require(name) {
      if (name === './lib/workbench-bounds.cjs') return require('../electron/lib/workbench-bounds.cjs');
      if (name === './lib/desk-ide.cjs') return {cleanup:async()=>{}};
      if (name === './lib/workbench-resources.cjs') return {shutdown:async()=>{}};
      if (name === './lib/lab-network.cjs') return { close() {} };
      assert.equal(name, './lib/harmony-media-window.cjs');
      return { shutdownAll: async () => { calls.push('harmony-media'); } };
    },
    startupPresentation: null, startupPresented: false, ipcMain: {},
    mainTitleBar: {
      windowOptions: () => ({ titleBarStyle: 'hidden' }),
      argument: () => '--veylo-main-titlebar=#ffffff,#000000,custom',
      attachWindow(window) { window.captionAttached = true; },
    },
    attachSerialTerminalShortcuts() {},
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1.25 }) },
    getMainWindowBounds: require('../electron/lib/main-window-bounds.cjs').getMainWindowBounds,
    console: { log() {} },
    attachWindowRenderContinuity(window) { window.continuityAttached = true; },
    createStartupPresentation({ mainWindow }) {
      assert.equal(ctx.current, mainWindow); calls.push('controller');
      const item = { reveals: 0, disposals: 0, reveal() { this.reveals++; calls.push('reveal'); }, dispose() { this.disposals++; calls.push('dispose'); } };
      presentations.push(item); return item;
    },
    startupSettings: cleanupModule('settings'), aiAnalyze: { resetAiState: () => {} }, aiWorkspace: cleanupModule('ai-workspace'), mcp: { closeMcpServer: () => {} },
    aiHandoff: cleanupModule('ai-handoff'), aiOutbound: cleanupModule('ai-outbound'), workbenchActivity: cleanupModule('activity'),
    reproduction: { cleanup: async () => calls.push('reproduction') },
    performanceMonitor: cleanupModule('performance'), taskCenter: cleanupModule('tasks'), deviceGuard: cleanupModule('guard'), adb: { stopAllShellProcs: () => {}, saveUpdateConnections: async () => {} },
  };
  vm.createContext(context);
  return { calls, windows, presentations, context, create: vm.runInContext(createSource, context), second: vm.runInContext(secondSource, context), cleanup: vm.runInContext(cleanupSource, context) };
}

test('first native window loads concurrently while hidden with unthrottled first frame and context before IPC', () => {
  const h = harness(); h.create();
  assert.equal(h.windows[0].options.show, false);
  assert.equal(h.windows[0].options.paintWhenInitiallyHidden, true);
  assert.equal(h.windows[0].options.titleBarStyle, 'hidden');
  assert.ok(h.windows[0].captionAttached);
  assert.equal(h.windows[0].options.height, 960); assert.equal(h.windows[0].options.width, 1600);
  assert.equal(h.windows[0].options.x, 160); assert.equal(h.windows[0].options.y, 40);
  assert.equal(h.windows[0].options.webPreferences.backgroundThrottling, false);
  assert.deepEqual(h.calls.slice(0, 2), ['context', 'controller']); assert.match(h.calls[2], /^load:/);
  assert.equal(h.presentations.length, 1);
});

test('main window uses the display work area rather than physical bounds or DPI scaling', () => {
  const h = harness();
  h.context.screen.getPrimaryDisplay = () => ({
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    workArea: { x: -1280, y: 40, width: 1280, height: 680 }, scaleFactor: 2,
  });
  h.create();
  const options = h.windows[0].options;
  assert.equal(options.width, 1264); assert.equal(options.height, 664);
  assert.equal(options.x, -1272); assert.equal(options.y, 48);
  assert.equal(options.minWidth, 900); assert.equal(options.minHeight, 600);
  assert.equal(options.show, false); assert.ok(h.windows[0].continuityAttached);
});

test('subsequent created main windows do not replay native startup', () => {
  const h = harness(); h.create(); h.windows[0].emit('closed');
  assert.equal(h.presentations[0].disposals, 1); assert.equal(h.context.startupPresentation, null);
  h.create(); assert.equal(h.presentations.length, 1);
  assert.equal(h.windows[1].options.show, true); assert.equal(h.windows[1].options.webPreferences.backgroundThrottling, false);
  assert.ok(h.windows.every(window => window.continuityAttached));
});

test('main windows hide the native menu before loading without removing its Alt access or accelerator menu', () => {
  for (const isDev of [false, true]) {
    const h = harness(); h.context.isDev = isDev; h.create(); h.windows[0].emit('closed'); h.create();
    for (const window of h.windows) {
      assert.equal(window.options.autoHideMenuBar, true);
      assert.deepEqual(window.menuVisibilityCalls, [false]); assert.equal(window.menuVisibleAtLoad, false);
      assert.deepEqual(window.menuReplacements, [], 'hiding must not remove the application menu or its accelerators');
    }
  }
});

test('second-instance activation reveals the existing main and cancels the presentation instead of replaying', () => {
  const h = harness(); h.create(); h.second({}, [], '');
  assert.equal(h.presentations[0].reveals, 1); assert.deepEqual(h.calls.slice(-3), ['reveal', 'show', 'focus']);
  assert.equal(h.windows.length, 1);
});

test('confirmed quit disposes the presentation without revealing any window', () => {
  const h = harness(); h.create(); h.cleanup();
  assert.equal(h.presentations[0].disposals, 1); assert.equal(h.presentations[0].reveals, 0);
  assert.equal(h.context.startupPresentation, null);
  assert.ok(!h.calls.includes('show'));
});

test('confirmed quit cancels animation before awaiting potentially slow device cleanup', async () => {
  const h = harness(); h.create(); let finish;
  Object.assign(h.context, { appMessageDialog: { cleanup() {} }, aiTools: { cleanup: async () => {} },
    serial: { cleanup: () => new Promise(resolve => { finish = resolve; }) }, ssh: { cleanup: async () => {} },
    cleanupRuntimeResources: h.cleanup, cleanupAndroidToolProcesses: async () => {},
  });
  const pending = vm.runInContext(beforeQuitSource, h.context)();
  assert.ok(h.calls.includes('flash-wait-cancelled'));
  assert.equal(h.presentations[0].disposals, 1); assert.equal(h.context.startupPresentation, null);
  assert.equal(h.presentations[0].reveals, 0); await new Promise(resolve => setImmediate(resolve)); finish(); await pending;
  assert.equal(h.presentations[0].disposals, 1);
});

test('regular preload exposes only fixed one-way startup signals, never overlay controls', () => {
  const sent = []; const exposed = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../electron/preload.cjs'), 'utf8'), {
    process: { argv: [] },
    require: () => ({ contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } }, ipcRenderer: { send: (...args) => sent.push(args) }, webUtils: {} }),
  });
  const api = exposed.electronAPI; const flags = { startupAnimation: true, reducedMotion: false };
  api.startupPresentationPreferences(flags); api.startupPresentationReady('ignored'); api.startupPresentationFailed('ignored');
  assert.deepEqual(sent, [['startup:prefs', flags], ['startup:ready'], ['startup:failed']]);
  assert.ok(!Object.keys(api).some(key => /overlay/i.test(key)));
});

test('quit flushes reproduction evidence before closing serial and SSH sources', async () => {
  const h = harness(); h.create(); const order = []; let finish;
  Object.assign(h.context, { appMessageDialog: { cleanup() {} }, aiTools: { cleanup: async () => {} },
    reproduction: { cleanup: () => new Promise(resolve => { finish = () => { order.push('evidence-saved'); resolve(); }; }) },
    serial: { cleanup: async () => order.push('serial') }, ssh: { cleanup: async () => order.push('ssh') },
    cleanupRuntimeResources: h.cleanup, cleanupAndroidToolProcesses: async () => {},
  });
  const pending = vm.runInContext(beforeQuitSource, h.context)();
  assert.deepEqual(order, []); finish(); await pending;
  assert.deepEqual(order, ['evidence-saved', 'serial', 'ssh']);
});

test('normal quit awaits owned Harmony media cleanup before clearing runtime resources without sweeping shared Android tools', async () => {
  const h = harness(); h.create(); const order = []; let finish;
  Object.assign(h.context, { appMessageDialog: { cleanup() {} }, aiTools: { cleanup: async () => {} },
    serial: { cleanup: async () => order.push('serial') }, ssh: { cleanup: async () => order.push('ssh') },
    require(name) { if(name==='./lib/desk-ide.cjs')return {cleanup:async()=>{}};assert.equal(name, './lib/harmony-media-window.cjs'); return { shutdownAll: () => new Promise(resolve => { order.push('harmony-start'); finish = resolve; }) }; },
    cleanupRuntimeResources: () => order.push('runtime'), cleanupAndroidToolProcesses: async () => order.push('android') });
  const pending = vm.runInContext(beforeQuitSource, h.context)();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['serial', 'ssh', 'harmony-start']);
  finish({ success: true }); await pending;
  assert.deepEqual(order, ['serial', 'ssh', 'harmony-start', 'runtime']);
  assert.equal(order.includes('android'), false, 'Ordinary quit preserves the shared ADB server and its transports');
});

test('a stalled optional diagnostic flush cannot block starting device cleanup or hold exit forever', async () => {
  const h = harness(); h.create(); let deadline; const cleaned = [];
  Object.assign(h.context, { feedback: { record() {}, cleanup: () => new Promise(() => {}) }, appMessageDialog: { cleanup() {} },
    applicationLog: { cleanup: () => new Promise(() => {}) },
    flashJournal: { flush: () => { cleaned.push('journal'); return new Promise(() => {}); } },
    aiTools: { cleanup: async () => cleaned.push('ai') }, serial: { cleanup: async () => cleaned.push('serial') }, ssh: { cleanup: async () => cleaned.push('ssh') },
    cleanupRuntimeResources: h.cleanup, cleanupAndroidToolProcesses: async () => cleaned.push('android'),
    setTimeout: (fn, ms) => { assert.equal(ms, 1000); deadline = fn; return 1; }, clearTimeout() {},
  });
  const pending = vm.runInContext(beforeQuitSource, h.context)();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(cleaned.includes('serial') && cleaned.includes('ssh') && cleaned.includes('ai') && cleaned.includes('journal'));
  assert.equal(typeof deadline, 'function'); deadline(); await pending;
  assert.equal(cleaned.includes('android'), false, 'Diagnostic timeout must not fall back to sweeping shared ADB processes');
});
