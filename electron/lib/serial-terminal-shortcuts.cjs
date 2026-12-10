'use strict';

function registerSerialTerminalShortcuts({ ipcMain, getMainWindow, platform = process.platform }) {
  if (platform !== 'win32') return () => {};
  const views = new WeakMap();

  ipcMain.on('serial:terminal-focus', (event, focused, ...extra) => {
    const window = getMainWindow();
    if (typeof focused !== 'boolean' || extra.length || !window || window.isDestroyed() ||
        event.sender !== window.webContents || !event.senderFrame ||
        event.senderFrame !== window.webContents.mainFrame) return;
    views.get(event.sender)?.setFocus(focused ? event.senderFrame : null);
  });

  return window => {
    const contents = window.webContents;
    let frame = null;
    let ignoringMenu = false;
    function ignoreMenu(ignore) {
      if (ignoringMenu === ignore || contents.isDestroyed()) return;
      ignoringMenu = ignore;
      contents.setIgnoreMenuShortcuts(ignore);
    }
    function setFocus(next) {
      frame = next;
      if (!next) ignoreMenu(false);
    }
    views.set(contents, { setFocus });
    contents.on('before-input-event', (_event, input) => {
      // Preserve the renderer's key event. Only the native Copy shortcut
      // is bypassed for the currently focused, writable serial terminal.
      const interrupt = input.type === 'keyDown' && input.key?.toLowerCase() === 'c' &&
        input.control && !input.shift && !input.alt && !input.meta;
      ignoreMenu(Boolean(frame && frame === contents.mainFrame && window === getMainWindow() && interrupt));
    });
    const clear = () => setFocus(null);
    window.on('blur', clear);
    contents.on('did-start-loading', clear);
    contents.on('render-process-gone', clear);
    contents.once('destroyed', () => { views.delete(contents); window.removeListener('blur', clear); });
  };
}

module.exports = { registerSerialTerminalShortcuts };
