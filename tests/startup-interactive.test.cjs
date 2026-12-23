const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createStartupPresentation } = require('../electron/lib/startup-presentation.cjs');

const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

function harness(t, playIntro, retryLoad) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ipcMain = new EventEmitter(), overlays = [];
  class Window extends EventEmitter {
    constructor(config) {
      super();
      this.config = config;
      this.shown = 0;
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, isDestroyed: () => this.isDestroyed(), setWindowOpenHandler() {}, send() {},
      });
      if (config) overlays.push(this);
    }
    getBounds() { return { x: 20, y: 30, width: 980, height: 650 }; }
    isDestroyed() { return Boolean(this.destroyed); }
    destroy() { this.destroyed = true; this.emit('closed'); }
    setOpacity() {}
    setIgnoreMouseEvents(value) { this.ignored = value; }
    show() { this.shown++; }
    showInactive() { this.inactive = true; }
    loadFile() { return Promise.resolve(); }
  }
  const mainWindow = new Window();
  const screen = { getDisplayMatching: () => ({ bounds: mainWindow.getBounds() }) };
  const presentation = createStartupPresentation({ BrowserWindow: Window, ipcMain, screen, mainWindow, playIntro, retryLoad });
  t.after(() => presentation.dispose());
  function signal(channel, win = mainWindow, ...args) {
    ipcMain.emit(channel, { sender: win.webContents, senderFrame: win.webContents.mainFrame }, ...args);
  }
  function prefs(startupAnimation = true, reducedMotion = false) {
    signal('startup:prefs', mainWindow, { startupAnimation, reducedMotion });
  }
  return { mainWindow, overlays, signal, prefs, tick: ms => t.mock.timers.tick(ms) };
}

test('R07: same-version launch never waits for the 4.4-second scene or a device scan', t => {
  const h = harness(t, false);
  h.prefs();
  h.mainWindow.emit('ready-to-show');
  h.tick(400);
  assert.equal(h.mainWindow.shown, 0, 'native readiness alone is not application readiness');
  h.signal('startup:ready');
  assert.equal(h.mainWindow.shown, 1);
  assert.equal(h.overlays.length, 0);
  h.signal('startup:ready'); h.tick(10000);
  assert.equal(h.mainWindow.shown, 1);
});

test('R07: same-version launch respects a late native paint and slow-page recovery', t => {
  const h = harness(t, false);
  h.signal('startup:ready');
  h.prefs();
  assert.equal(h.mainWindow.shown, 0);
  h.mainWindow.emit('ready-to-show');
  assert.equal(h.mainWindow.shown, 1);
  assert.equal(h.overlays.length, 0);
});

test('R07: fresh install and upgrade play once without consuming the changelog', () => {
  for (const [last, shouldPlay] of [[null, true], ['5.0.16', true], ['5.0.17', false], ['6.0.0', false]]) {
    const module = { exports: {} };
    let marker = last;
    const modules = {
      electron: { app: { getVersion: () => '5.0.17', getPath: () => 'isolated' } },
      fs: { existsSync: () => !!marker, readFileSync: () => marker, writeFileSync: (_file, value) => { marker = value; } },
      path
    };
    vm.runInNewContext(source('electron/lib/version.cjs'), {
      module, require: k => modules[k], console: { log() {}, warn() {} }
    });
    const api = module.exports;
    assert.equal(api.checkVersionAndNotifyChangelog(), shouldPlay);
    assert.equal(api.getUpgradeSource(), last === '5.0.16' ? last : null);
    assert.equal(api.consumePendingChangelog().needsShow, last !== '5.0.17');
    assert.equal(api.consumePendingChangelog().needsShow, false);
    assert.equal(api.checkVersionAndNotifyChangelog(), false);
    assert.equal(api.getUpgradeSource(), null);
  }
  assert.match(source('electron/main.cjs'), /const playIntro = version\.checkVersionAndNotifyChangelog\(\)/);
  assert.match(source('electron/main.cjs'), /createWindow\(playIntro\);/);
});

test('R07: full intro is interactive until the first real handoff, skip cannot bypass restore', t => {
  const h = harness(t, true);
  h.prefs();
  const overlay = h.overlays[0];
  h.signal('startup-overlay:ready', overlay);
  assert.equal(overlay.config.focusable, true);
  assert.notEqual(overlay.ignored, true);
  assert.equal(overlay.shown, 1);
  h.signal('startup-overlay:finished', overlay);
  assert.equal(h.mainWindow.shown, 0);
  h.mainWindow.emit('ready-to-show');
  assert.equal(h.mainWindow.shown, 0);
  h.signal('startup:ready');
  assert.equal(h.mainWindow.shown, 1);
  assert.equal(overlay.ignored, true);
  h.tick(300);
  assert.equal(overlay.isDestroyed(), true);
});

test('R07: native boot fault offers a local, main-frame-only retry and never replays the intro', async t => {
  let attempts = 0;
  const h = harness(t, true, async () => { attempts++; });
  const wc = h.mainWindow.webContents;
  let retry;
  h.mainWindow.loadFile = async (file, { query }) => {
    assert.equal(path.basename(file), 'recovery.html');
    assert.ok(!JSON.stringify(query).includes('PRIVATE'));
    retry = require('node:url').pathToFileURL(file).href + '#retry';
  };
  h.prefs();
  wc.emit('did-fail-load', {}, -2, 'PRIVATE', 'file:///private', false);
  wc.emit('did-fail-load', {}, -3, 'aborted', 'file:///private', true);
  assert.equal(h.mainWindow.shown, 0);
  wc.emit('render-process-gone', {}, { reason: 'crashed' });
  assert.equal(h.mainWindow.shown, 1);
  assert.equal(h.overlays[0].isDestroyed(), true);
  assert.ok(retry);
  wc.emit('did-navigate-in-page', {}, 'file:///other#retry', true);
  wc.emit('did-navigate-in-page', {}, retry, false);
  assert.equal(attempts, 0);
  wc.emit('did-navigate-in-page', {}, retry, true);
  wc.emit('did-navigate-in-page', {}, retry, true);
  await Promise.resolve();
  assert.equal(attempts, 1);
  h.signal('startup:ready');
  assert.equal(wc.listenerCount('did-navigate-in-page'), 0);
  assert.equal(h.overlays.length, 1);
});
