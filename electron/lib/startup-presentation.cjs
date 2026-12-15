const path = require('node:path');
const { types } = require('node:util');

function validPreferences(value) {
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
  const keys = Reflect.ownKeys(value); const descriptors = Object.getOwnPropertyDescriptors(value);
  return keys.length === 2 && keys.every(key => ['startupAnimation', 'reducedMotion'].includes(key)
    && descriptors[key].enumerable && Object.hasOwn(descriptors[key], 'value') && typeof descriptors[key].value === 'boolean');
}

function validRectangle(value) {
  return value && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(value[key]) && Math.abs(value[key]) <= 100000)
    && value.width > 0 && value.height > 0;
}

function createStartupPresentation({ BrowserWindow, ipcMain, screen, mainWindow }) {
  let ended = false; let preferences; let mainReady = false; let nativeReady = false;
  let overlay; let playing = false; let sceneFinished = false; let shown = false;
  let loadTimer; let playTimer;
  const listeners = []; const fadeTimers = [];
  const totalTimer = setTimeout(reveal, 10000);
  const listen = (source, name, handler) => { source.on(name, handler); listeners.push(() => source.removeListener(name, handler)); };
  function owns(event, window) {
    return !ended && window && !window.isDestroyed() && !window.webContents.isDestroyed()
      && window.webContents.mainFrame && event?.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
  }
  function cleanup() {
    clearTimeout(totalTimer); clearTimeout(loadTimer); clearTimeout(playTimer);
    for (const timer of fadeTimers.splice(0)) clearTimeout(timer);
    for (const detach of listeners.splice(0)) detach();
    if (overlay && !overlay.isDestroyed()) overlay.destroy();
    overlay = undefined;
  }
  function showMain() {
    if (shown || mainWindow.isDestroyed()) return;
    shown = true;
    mainWindow.show();
  }
  function reveal() {
    if (ended) return;
    ended = true;
    try { showMain(); }
    finally { cleanup(); }
  }
  function dispose() {
    if (ended) return;
    ended = true;
    cleanup();
  }
  function handoff() {
    if (ended || shown || !sceneFinished || !mainReady || !nativeReady) return;
    // The first visible frame must already be an ordinary opaque window.
    // Only the click-through animation fades; never layer the main HWND.
    showMain();
    if (ended) return;
    for (let step = 1; step <= 14; step++) fadeTimers.push(setTimeout(() => {
      if (ended) return;
      if (mainWindow.isDestroyed() || !overlay || overlay.isDestroyed()) { reveal(); return; }
      if (step === 14) { reveal(); return; }
      try { overlay.setOpacity(1 - step / 14); }
      catch { reveal(); }
    }, step * 20));
  }
  function createOverlay() {
    try {
      const mainBounds = mainWindow.getBounds();
      const displayBounds = screen.getDisplayMatching(mainBounds).bounds;
      const target = { x: mainBounds.x - displayBounds.x, y: mainBounds.y - displayBounds.y, width: mainBounds.width, height: mainBounds.height };
      if (!validRectangle(displayBounds) || !validRectangle(target)) { reveal(); return; }
      overlay = new BrowserWindow({ ...displayBounds, frame: false, transparent: true, backgroundColor: '#00000000',
        show: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, thickFrame: false,
        resizable: false, movable: false, minimizable: false, maximizable: false, fullscreen: false, fullscreenable: false,
        paintWhenInitiallyHidden: true,
        webPreferences: { preload: path.join(__dirname, '../startup/preload.cjs'), nodeIntegration: false,
          additionalArguments: require('./localization.cjs').windowArguments(),
          contextIsolation: true, sandbox: true, devTools: false, backgroundThrottling: false } });
      overlay.setIgnoreMouseEvents(true);
      overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      listen(overlay.webContents, 'will-navigate', event => event.preventDefault());
      listen(overlay.webContents, 'did-fail-load', reveal);
      listen(overlay.webContents, 'render-process-gone', reveal);
      listen(overlay, 'closed', reveal);
      listen(ipcMain, 'startup-overlay:ready', (event, ...args) => {
        if (args.length || !owns(event, overlay) || playing) return;
        playing = true; clearTimeout(loadTimer);
        try {
          overlay.showInactive();
          playTimer = setTimeout(reveal, 5400);
          overlay.webContents.send('startup-overlay:play', { target });
        } catch { reveal(); }
      });
      listen(ipcMain, 'startup-overlay:finished', (event, ...args) => {
        if (args.length || !playing || !owns(event, overlay) || sceneFinished) return;
        sceneFinished = true; clearTimeout(playTimer); handoff();
      });
      loadTimer = setTimeout(reveal, 2000);
      Promise.resolve(overlay.loadFile(path.join(__dirname, '../startup/scene.html'))).catch(reveal);
    } catch { reveal(); }
  }
  listen(ipcMain, 'startup:prefs', (event, ...args) => {
    if (!owns(event, mainWindow) || preferences || args.length !== 1 || !validPreferences(args[0])) return;
    preferences = { ...args[0] };
    if (preferences.startupAnimation && !preferences.reducedMotion) createOverlay();
    else if (mainReady) reveal();
  });
  listen(ipcMain, 'startup:ready', (event, ...args) => {
    if (args.length || !owns(event, mainWindow)) return;
    mainReady = true;
    if (preferences && (!preferences.startupAnimation || preferences.reducedMotion)) reveal();
    else handoff();
  });
  listen(mainWindow, 'ready-to-show', () => { nativeReady = true; handoff(); });
  listen(ipcMain, 'startup:failed', (event, ...args) => { if (!args.length && owns(event, mainWindow)) reveal(); });
  listen(mainWindow, 'closed', dispose);
  listen(mainWindow.webContents, 'did-fail-load', reveal);
  listen(mainWindow.webContents, 'render-process-gone', reveal);
  return { reveal, dispose };
}

module.exports = { createStartupPresentation };
