const test = require('node:test');
const assert = require('node:assert/strict');
const { createMainTitleBar, mainTitleBarAppearance } = require('../electron/lib/main-titlebar.cjs');

test('title bar uses an opaque theme color and picks a contrasting symbol color', () => {
  assert.deepEqual(mainTitleBarAppearance('#181818'), { color: '#181818', symbolColor: '#ffffff', height: 32 });
  assert.equal(mainTitleBarAppearance('#FFDDEE').symbolColor, '#000000');
  assert.equal(mainTitleBarAppearance('#AABBCC').color, '#aabbcc');
  assert.equal(mainTitleBarAppearance('#ffffff00').color, '#ffffff');
  assert.equal(mainTitleBarAppearance('red').color, '#ffffff');
});

test('only the live main frame can set or read the native overlay', async () => {
  const frame = {};
  const colors = [], writes = [];
  const webContents = { mainFrame: frame, isDestroyed: () => false };
  let owner = { webContents, isDestroyed: () => false, setTitleBarOverlay: value => colors.push(value) };
  const event = { sender: webContents, senderFrame: frame };
  const handlers = {}, listeners = {};
  const titleBar = createMainTitleBar({ initialColor: '#212121', getOwner: () => owner, saveColor: async value => { writes.push(value); } });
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
