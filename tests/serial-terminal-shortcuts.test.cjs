const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const test = require('node:test');
const { registerSerialTerminalShortcuts } = require('../electron/lib/serial-terminal-shortcuts.cjs');

test('only the main-frame writable serial terminal bypasses the Windows copy accelerator', () => {
  const calls = [];
  const ipcMain = new EventEmitter();
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, mainFrame: {}, setIgnoreMenuShortcuts: value => calls.push(value),
  });
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents: contents });
  const attach = registerSerialTerminalShortcuts({ ipcMain, getMainWindow: () => window, platform: 'win32' });
  attach(window);
  const owner = { sender: contents, senderFrame: contents.mainFrame };
  const send = (input = {}) => contents.emit('before-input-event',
    { preventDefault: () => assert.fail('the renderer must still see the key') },
    { type: 'keyDown', key: 'c', control: true, shift: false, alt: false, meta: false, ...input });
  const report = (focused, sender = owner) => ipcMain.emit('serial:terminal-focus', sender, focused);
  send();
  report(true, { ...owner, senderFrame: {} });
  send();
  assert.deepEqual(calls, []);
  report(true);
  send({ shift: true });
  send();
  send({ key: 'r' });
  assert.deepEqual(calls, [true, false]);
  send();
  report(false);
  send();
  assert.deepEqual(calls, [true, false, true, false]);
  report(true);
  send();
  contents.emit('did-start-loading');
  send();
  assert.deepEqual(calls, [true, false, true, false, true, false]);
});
