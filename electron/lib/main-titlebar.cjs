const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { createFrameCursor } = require('./frame-cursor.cjs');
const { titleBarSymbolColor } = require('./main-titlebar-contrast.mjs');

const HEIGHT = 32;
const DEFAULT_COLOR = '#ffffff';
const captionResource = 'veylo-main-caption.node';

function normalizeMainTitleBarColor(value) {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}

function mainTitleBarAppearance(value) {
  const color = normalizeMainTitleBarColor(value) || DEFAULT_COLOR;
  return { color, symbolColor: titleBarSymbolColor(color), height: HEIGHT };
}

function loadMainCaption({ packaged, resourcesPath, appRoot }) {
  try {
    const file = packaged ? join(resourcesPath, captionResource) : join(appRoot, 'build', 'generated', 'main-caption', captionResource);
    const bridge = require(file);
    if (typeof bridge.setMaximizeRect === 'function' && typeof bridge.clearMaximizeRect === 'function' &&
        Number.isInteger(bridge.stateMessage) && bridge.stateMessage >= 0x8000 && bridge.stateMessage < 0xc000) return bridge;
  } catch { /* Keep the OS caption in local builds without the bridge. */ }
  return null;
}

function createMainTitleBar({ getOwner, saveColor, initialColor, appRoot, isDev, snapBridge, graphics }) {
  let appearance = mainTitleBarAppearance(initialColor);
  let lastWrite = normalizeMainTitleBarColor(initialColor) ? { color: appearance.color } : null;
  const customControls = Boolean(snapBridge);
  const frameCursor = createFrameCursor(snapBridge);
  const page = pathToFileURL(resolve(appRoot, 'dist/index.html')).href;
  const windows = new WeakMap();
  const windowOptions = () => ({ titleBarStyle: 'hidden', ...(!customControls && { titleBarOverlay: { ...appearance } }) });
  const argument = () => `--veylo-main-titlebar=${appearance.color},${appearance.symbolColor}${customControls ? ',custom' : ''}`;
  const state = owner => ({ maximized: owner.isMaximized(), snapState: windows.get(owner)?.snapState ?? 0 });
  const snapshot = owner => ({ ...appearance, ...(customControls && { customControls, ...state(owner) }) });

  function trusted(frame) {
    try {
      const location = new URL(frame.url);
      location.hash = '';
      return location.href === page || isDev && location.href === 'http://localhost:5173/';
    } catch { return false; }
  }

  function ownerFor(event) {
    try {
      const owner = getOwner();
      if (owner && !owner.isDestroyed() && !owner.webContents.isDestroyed() && event?.sender === owner.webContents
        && event.senderFrame === owner.webContents.mainFrame && trusted(event.senderFrame)) return owner;
    } catch { /* The sender's window or frame may have been destroyed. */ }
    return null;
  }

  function syncFrameTone(owner) {
    if (!snapBridge?.setFrameTone || owner.isDestroyed()) return;
    try { snapBridge.setFrameTone(owner.getNativeWindowHandle(), appearance.symbolColor === '#ffffff'); }
    catch { /* Leave the system border unchanged if unavailable. */ }
  }

  function update(event, value) {
    const owner = ownerFor(event);
    const color = normalizeMainTitleBarColor(value);
    if (!owner || !color) return null;
    if (color !== appearance.color) {
      const next = mainTitleBarAppearance(color);
      if (!customControls) {
        try { owner.setTitleBarOverlay(next); } catch { return null; }
      }
      const toneChanged = next.symbolColor !== appearance.symbolColor;
      appearance = next;
      if (toneChanged) syncFrameTone(owner);
    }
    if (lastWrite?.color !== color) {
      const write = { color };
      lastWrite = write;
      void Promise.resolve().then(() => saveColor(color)).catch(() => {
        if (lastWrite === write) lastWrite = null;
      });
    }
    return snapshot(owner);
  }

  function notifyState(owner) {
    if (owner === getOwner() && !owner.isDestroyed() && !owner.webContents.isDestroyed() && trusted(owner.webContents.mainFrame)) {
      owner.webContents.send('main-titlebar:state', state(owner));
    }
  }

  function clearBounds(owner) {
    if (!owner.isDestroyed()) snapBridge.clearMaximizeRect(owner.getNativeWindowHandle());
    const tracked = windows.get(owner);
    if (tracked) tracked.snapState = 0;
  }

  function attachWindow(owner) {
    graphics?.track(owner);
    if (!customControls || windows.has(owner)) return;
    const tracked = { snapState: 0 };
    windows.set(owner, tracked);
    // Own the window shape independently of the renderer's maximize button.
    // It must survive route changes and caption hit-test detachment.
    try { snapBridge.installWindowCorners?.(owner.getNativeWindowHandle()); }
    catch { /* Keep the standard OS frame when unavailable. */ }
    if (snapBridge.setFrameTone) {
      syncFrameTone(owner);
      // WM_THEMECHANGED also covers entering and leaving high contrast.
      owner.hookWindowMessage(0x031a, () => syncFrameTone(owner));
    }
    const notify = () => notifyState(owner);
    for (const event of ['maximize', 'unmaximize', 'restore']) owner.on(event, notify);
    owner.hookWindowMessage(snapBridge.stateMessage, value => {
      if (!Buffer.isBuffer(value) || value.length < 4) return;
      const next = value.readUInt32LE(0);
      if (next > 2 || next === tracked.snapState) return;
      tracked.snapState = next;
      notify();
    });
    owner.webContents.on('did-start-navigation', detail => {
      if (detail.isMainFrame && !detail.isSameDocument) clearBounds(owner);
    });
    owner.webContents.on('render-process-gone', () => clearBounds(owner));
  }

  function updateBounds(event, rect) {
    const owner = ownerFor(event);
    if (!customControls || !owner) return false;
    if (rect === null) { clearBounds(owner); return true; }
    const { rightOffset, top, width, height } = rect || {};
    const within = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
    if (!within(rightOffset, 0, 144) || !within(top, 0, HEIGHT) || !within(width, 1, 96) || !within(height, 1, HEIGHT) || top + height > HEIGHT + 1) return false;
    const zoom = owner.webContents.getZoomFactor();
    if (!within(zoom, 0.25, 4)) return false;
    const installed = snapBridge.setMaximizeRect(owner.getNativeWindowHandle(), rightOffset * zoom, top * zoom, width * zoom, height * zoom);
    if (installed) notifyState(owner);
    return installed;
  }

  function command(event, verb) {
    const owner = ownerFor(event);
    if (!customControls || !owner) return false;
    if (verb === 'minimize' && owner.isMinimizable()) owner.minimize();
    else if (verb === 'toggle-maximize' && owner.isMaximizable() && !owner.isFullScreen()) {
      if (owner.isMaximized()) owner.unmaximize();
      else owner.maximize();
    } else if (verb === 'close' && owner.isClosable()) owner.close();
    else return false;
    return true;
  }

  function register(ipcMain) {
    ipcMain.on('main-titlebar:initial', event => {
      const owner = ownerFor(event);
      event.returnValue = owner ? snapshot(owner) : null;
    });
    ipcMain.handle('main-titlebar:set-theme', update);
    ipcMain.handle('main-titlebar:cursor', (event, id, hand, arrow) =>
      Boolean(snapBridge?.setResizeCursor && ownerFor(event) && frameCursor.update(id, hand, arrow)));
    ipcMain.handle('main-titlebar:command', command);
    ipcMain.handle('main-titlebar:maximize-bounds', updateBounds);
    ipcMain.handle('desktop-graphics:get', event => ownerFor(event) && graphics ? graphics.read() : null);
    ipcMain.handle('desktop-graphics:set', (event, enabled) => ownerFor(event) && graphics ? graphics.set(enabled) : null);
  }

  return { windowOptions, argument, attachWindow, attachCursor: frameCursor.attach, register };
}

module.exports = { createMainTitleBar, loadMainCaption, mainTitleBarAppearance, normalizeMainTitleBarColor };
