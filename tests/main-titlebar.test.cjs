const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { createMainTitleBar, loadMainCaption, mainTitleBarAppearance } = require('../electron/lib/main-titlebar.cjs');

const appRoot = __dirname;
const mainPage = pathToFileURL(join(appRoot, 'dist/index.html')).href;

test('title bar uses an opaque theme color and picks a contrasting symbol color', () => {
  assert.deepEqual(mainTitleBarAppearance('#181818'), { color: '#181818', symbolColor: '#ffffff', height: 32 });
  assert.equal(mainTitleBarAppearance('#FFDDEE').symbolColor, '#000000');
  assert.equal(mainTitleBarAppearance('#AABBCC').color, '#aabbcc');
  assert.equal(mainTitleBarAppearance('#ffffff00').color, '#ffffff');
  assert.equal(mainTitleBarAppearance('red').color, '#ffffff');
});

test('only the live main frame can set or read the native overlay', async () => {
  const frame = { url: mainPage };
  const colors = [], writes = [];
  const webContents = { mainFrame: frame, isDestroyed: () => false };
  let owner = { webContents, isDestroyed: () => false, setTitleBarOverlay: value => colors.push(value) };
  const event = { sender: webContents, senderFrame: frame };
  const handlers = {}, listeners = {};
  const titleBar = createMainTitleBar({ appRoot, initialColor: '#212121', getOwner: () => owner, saveColor: async value => { writes.push(value); } });
  titleBar.register({ handle: (name, handler) => { handlers[name] = handler; }, on: (name, listener) => { listeners[name] = listener; } });
  assert.deepEqual(titleBar.windowOptions(), { titleBarStyle: 'hidden', titleBarOverlay: mainTitleBarAppearance('#212121') });
  const get = listeners['main-titlebar:initial'];
  const set = handlers['main-titlebar:set-theme'];
  get(event);
  assert.deepEqual(event.returnValue, mainTitleBarAppearance('#212121'));
  const foreign = { sender: {}, senderFrame: frame };
  get(foreign);
  assert.equal(foreign.returnValue, null);
  assert.equal(set(foreign, '#ffffff'), null);
  assert.equal(set({ ...event, senderFrame: {} }, '#ffffff'), null);
  assert.equal(set(event, 'rgb(15 14 13)'), null);
  assert.equal(set(event, '#212121').color, '#212121');
  assert.deepEqual(set(event, '#AADDEE'), mainTitleBarAppearance('#aaddee'));
  assert.equal(set(event, '#aaddee').color, '#aaddee');
  await Promise.resolve();
  assert.deepEqual(colors, [mainTitleBarAppearance('#aaddee')]);
  assert.deepEqual(writes, ['#aaddee']);
  owner = null;
  assert.equal(set(event, '#000000'), null);
  assert.equal(titleBar.windowOptions().titleBarOverlay.color, '#aaddee');
});

test('custom caption exposes only three live main-frame commands, keeps native state, and bounds its hit region', async () => {
  const handle = Buffer.alloc(8);
  const trace = [], broadcasts = [], handlers = {}, listeners = {};
  const frame = { url: `${mainPage}#devices` };
  const webContents = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: () => false, getZoomFactor: () => 1.25,
    send: (channel, value) => broadcasts.push([channel, value]) });
  let max = false, fullscreen = false, notifyNative;
  const owner = Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false, getNativeWindowHandle: () => handle,
    isMaximizable: () => true, isMaximized: () => max, isFullScreen: () => fullscreen, isMinimizable: () => true, isClosable: () => true,
    hookWindowMessage: (message, callback) => { assert.equal(message, 0x8617); notifyNative = callback; },
    maximize: () => { trace.push('maximize'); max = true; owner.emit('maximize'); },
    unmaximize: () => { trace.push('unmaximize'); max = false; owner.emit('unmaximize'); },
    minimize: () => trace.push('minimize'), close: () => trace.push('close') });
  const snapBridge = { stateMessage: 0x8617, setMaximizeRect: (...args) => { trace.push(args); return true; },
    clearMaximizeRect: value => { assert.equal(value, handle); trace.push('clear'); return true; } };
  const titleBar = createMainTitleBar({ appRoot, getOwner: () => owner, saveColor: () => {}, snapBridge });
  titleBar.register({ handle: (name, handler) => { handlers[name] = handler; }, on: (name, listener) => { listeners[name] = listener; } });
  titleBar.attachWindow(owner);
  assert.deepEqual(titleBar.windowOptions(), { titleBarStyle: 'hidden' });
  assert.match(titleBar.argument(), /,custom$/);
  const event = { sender: webContents, senderFrame: frame };
  listeners['main-titlebar:initial'](event);
  assert.deepEqual(event.returnValue, { ...mainTitleBarAppearance('#ffffff'), customControls: true, maximized: false, snapState: 0 });
  const command = handlers['main-titlebar:command'];
  const bounds = handlers['main-titlebar:maximize-bounds'];
  const rect = { rightOffset: 46, top: 2, width: 46, height: 28 };
  for (const invalid of [{ ...rect, width: 200 }, { ...rect, top: 40 }, { ...rect, rightOffset: -2 }, { ...rect, width: '46' }]) assert.equal(bounds(event, invalid), false);
  assert.equal(bounds({ ...event, senderFrame: {} }, rect), false);
  frame.url = 'https://example.com';
  assert.equal(command(event, 'close'), false);
  assert.equal(bounds(event, rect), false);
  frame.url = mainPage;
  assert.equal(bounds(event, rect), true);
  assert.deepEqual(trace, [[handle, 57.5, 2.5, 57.5, 35]]);
  const value = Buffer.from([2, 0, 0, 0]);
  notifyNative(value);
  assert.deepEqual(broadcasts.at(-1), ['main-titlebar:state', { maximized: false, snapState: 2 }]);
  assert.equal(command(event, 'toggle-maximize'), true);
  assert.deepEqual(broadcasts.at(-1), ['main-titlebar:state', { maximized: true, snapState: 2 }]);
  assert.equal(command(event, 'toggle-maximize'), true);
  assert.equal(command(event, 'minimize'), true);
  assert.equal(command(event, 'close'), true);
  assert.equal(command(event, 'destroy'), false);
  fullscreen = true;
  assert.equal(command(event, 'toggle-maximize'), false);
  assert.equal(handlers['main-titlebar:set-theme'](event, '#212121').symbolColor, '#ffffff');
  webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  assert.deepEqual(trace.slice(1), ['maximize', 'unmaximize', 'minimize', 'close']);
  webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  assert.equal(trace.at(-1), 'clear');
  assert.equal(bounds(event, null), true);
});

test('a missing development or packaged caption module keeps the existing system overlay', () => {
  assert.equal(loadMainCaption({ appRoot, packaged: false }), null);
  assert.equal(loadMainCaption({ resourcesPath: appRoot, appRoot, packaged: true }), null);
});
