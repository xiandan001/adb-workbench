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

test('only the main frame can change native cursors, including on newly opened log windows', () => {
  const frame = { url: mainPage };
  const webContents = { mainFrame: frame, isDestroyed: () => false };
  const windowFor = handle => Object.assign(new EventEmitter(), {
    webContents, isDestroyed: () => false, getNativeWindowHandle: () => handle
  });
  const main = windowFor('main'), log = windowFor('log');
  const calls = [], handlers = {};
  const bar = createMainTitleBar({ appRoot, getOwner: () => main,
    snapBridge: { setResizeCursor: (...args) => calls.push(args) } });
  bar.register({ handle: (name, fn) => { handlers[name] = fn; }, on() {} });
  bar.attachCursor(main);
  const update = handlers['main-titlebar:cursor'];
  const event = { sender: webContents, senderFrame: frame };
  const rgba = new Uint8Array(44 * 44 * 4);
  rgba.set([255, 128, 64, 128]);
  const arrow = new Uint8Array(rgba.length);
  arrow.set([128, 64, 255, 255]);
  assert.equal(update({ ...event, senderFrame: {} }, 'cat', rgba), false);
  assert.equal(update(event, 'unknown', rgba), false);
  assert.equal(update(event, 'cat', rgba.subarray(1)), false);
  assert.equal(update(event, 'cat', rgba, arrow.subarray(1)), false);
  assert.equal(calls.length, 0);
  assert.equal(update(event, 'cat', rgba, arrow), true);
  bar.attachCursor(log);
  bar.attachCursor(log);
  assert.deepEqual(calls.map(c => c[0]), ['main', 'log']);
  const [, start, end, bitmap, x, y] = calls[0];
  assert.deepEqual([start, end, x, y], [0xffe091, 0xff924d, 11, 3]);
  assert.ok(Buffer.isBuffer(bitmap));
  assert.deepEqual([...bitmap.subarray(0, 4)], [32, 64, 128, 128]);
  assert.equal(bitmap, calls[1][3]);
  assert.deepEqual([...calls[0][6].subarray(0, 4)], [255, 64, 128, 255]);
  assert.deepEqual(calls[0].slice(7), [2, 2]);
  assert.equal(calls[0][6], calls[1][6]);
  log.emit('closed');
  assert.equal(update(event, 'system', null), true);
  assert.deepEqual(calls.slice(2), [['main', null, null]]);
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

test('only the native frame is styled, never a shadow popup on show, focus or same-tone navigation', () => {
  const handlers = {}, calls = [], clips = [], handle = Buffer.alloc(8, 1);
  const hooks = new Map();
  const webContents = Object.assign(new EventEmitter(), { mainFrame:{url:mainPage}, isDestroyed:()=>false });
  const owner = Object.assign(new EventEmitter(), {
    webContents, getNativeWindowHandle:()=>handle, isVisible:()=>true, getOpacity:()=>1,
    isDestroyed:()=>false, hookWindowMessage:(id,fn)=>hooks.set(id,fn), isMaximized:()=>false
  });
  const snapBridge = {
    stateMessage:0x8617,
    installWindowCorners(hwnd) { clips.push(hwnd); return true; },
    setFrameTone(hwnd, dark) { calls.push([hwnd,dark]); return true; },
    setWindowShadow() { calls.push('legacy-overlay'); }
  };
  const titleBar = createMainTitleBar({appRoot, getOwner:()=>owner, snapBridge, saveColor() {}});
  titleBar.register({handle:(name, fn)=>{handlers[name]=fn;}, on() {}});
  titleBar.attachWindow(owner);
  const event = {sender:webContents, senderFrame:webContents.mainFrame};
  const theme = handlers['main-titlebar:set-theme'];
  titleBar.attachWindow(owner);
  assert.deepEqual(calls, [[handle,false]]);
  assert.deepEqual(clips, [handle], 'the region is installed once, before first show');
  owner.emit('show');
  theme(event, '#181818');
  for (let i=0; i<30; ++i) {
    owner.emit('blur'); owner.emit('focus');
    webContents.emit('did-start-navigation', {isMainFrame:true, isSameDocument:true});
  }
  theme(event, '#252525');
  theme({...event,senderFrame:{}}, '#ffffff');
  assert.deepEqual(calls, [[handle,false],[handle,true]]);
  hooks.get(0x031a)();
  assert.deepEqual(calls.at(-1), [handle,true]);
  theme(event, '#fafafa');
  assert.deepEqual(calls.at(-1), [handle,false]);
  snapBridge.setFrameTone = () => { throw Error('Native border unavailable'); };
  assert.equal(theme(event, '#131313').color, '#131313');
  assert.deepEqual(clips, [handle], 'focus and theme changes do not rebuild the region');
  assert.ok(!Object.keys(handlers).some(key => /corner|shape|region/i.test(key)), 'no renderer-supplied window shape');
});

test('even with an older bridge the main window never fades through a layered surface', () => {
  const owner = Object.assign(new EventEmitter(), {
    webContents:new EventEmitter(), isDestroyed:()=>false, hookWindowMessage() {}
  });
  const snapBridge = {
    setStartupOpacity() { assert.fail('only the animation overlay may fade'); },
    setWindowShadow() { assert.fail('no layered shadow popups'); }
  };
  const bar = createMainTitleBar({appRoot,getOwner:()=>owner,snapBridge});
  bar.attachWindow(owner);
  owner.emit('show');
  owner.emit('focus');
  assert.equal(bar.setStartupOpacity,undefined);
});
