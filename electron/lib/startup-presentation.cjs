const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { tr, getLocale } = require('./localization.cjs');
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

function createStartupPresentation({ BrowserWindow, ipcMain, screen, mainWindow, playIntro = false, retryLoad }) {
  let ended = false; let preferences; let mainReady = false; let nativeReady = false;
  let overlay; let playing = false; let sceneFinished = false; let shown = false;
  let loadTimer; let playTimer;
  let stopRecovery;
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
    stopRecovery?.();
    if (ended) return;
    ended = true;
    cleanup();
  }
  function loadFailed() {
    if (ended) return;
    reveal();
    if (!mainReady && retryLoad && !mainWindow.isDestroyed()) {
      stopRecovery = recoverWorkspace(mainWindow, ipcMain, retryLoad);
    }
  }
  function handoff() {
    if (ended || shown || !preferences || !mainReady) return;
    if (!preferences.startupAnimation || preferences.reducedMotion) { reveal(); return; }
    if (!nativeReady) return;
    if (!playIntro) { reveal(); return; }
    if (!sceneFinished) return;
    // The first visible frame must already be an ordinary opaque window.
    // Only the click-through animation fades; never layer the main HWND.
    try { overlay.setIgnoreMouseEvents(true); }
    catch { reveal(); return; }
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
        show: false, focusable: true, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, thickFrame: false,
        resizable: false, movable: false, minimizable: false, maximizable: false, fullscreen: false, fullscreenable: false,
        paintWhenInitiallyHidden: true,
        webPreferences: { preload: path.join(__dirname, '../startup/preload.cjs'), nodeIntegration: false,
          additionalArguments: require('./localization.cjs').windowArguments(),
          contextIsolation: true, sandbox: true, devTools: false, backgroundThrottling: false } });
      overlay.setMenu?.(null);
      overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      listen(overlay.webContents, 'will-navigate', event => event.preventDefault());
      listen(overlay.webContents, 'did-fail-load', reveal);
      listen(overlay.webContents, 'render-process-gone', reveal);
      listen(overlay, 'closed', reveal);
      listen(ipcMain, 'startup-overlay:ready', (event, ...args) => {
        if (args.length || !owns(event, overlay) || playing) return;
        playing = true; clearTimeout(loadTimer);
        try {
          overlay.show();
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
    if (playIntro && preferences.startupAnimation && !preferences.reducedMotion) createOverlay();
    else handoff();
  });
  listen(ipcMain, 'startup:ready', (event, ...args) => {
    if (args.length || !owns(event, mainWindow)) return;
    mainReady = true;
    handoff();
  });
  listen(mainWindow, 'ready-to-show', () => { nativeReady = true; handoff(); });
  listen(ipcMain, 'startup:failed', (event, ...args) => { if (!args.length && owns(event, mainWindow)) reveal(); });
  listen(mainWindow, 'closed', dispose);
  listen(mainWindow.webContents, 'did-fail-load', (_event, code, _detail, _url, main) => {
    if (main !== false && code !== -3) loadFailed();
  });
  listen(mainWindow.webContents, 'render-process-gone', loadFailed);
  return { reveal, dispose, loadFailed };
}

// If the document never loaded, public/startup.js cannot expose its retry
// button. Keep the same window and allow exactly one fixed local destination.
function recoverWorkspace(mainWindow, ipcMain, retryLoad) {
  const file = path.join(__dirname, '../startup/recovery.html');
  const page = pathToFileURL(file).href;
  const wc = mainWindow.webContents;
  let active = true, waiting = false;
  function stop() {
    active = false;
    wc.removeListener('did-navigate-in-page', retry);
    wc.removeListener('render-process-gone', show);
    mainWindow.removeListener('closed', stop);
    ipcMain.removeListener('startup:ready', ready);
  }
  function ready(event) {
    if (!waiting && event.sender === wc && event.senderFrame === wc.mainFrame) stop();
  }
  function show() {
    if (!active || waiting || mainWindow.isDestroyed()) return;
    waiting = true;
    const query = { lang: getLocale(), title: tr('启动未完成'), retry: tr('重新尝试'),
      detail: tr('工作区未能完成加载，请重新尝试；如果问题持续，请重新启动应用。') };
    mainWindow.loadFile(file, { query }).catch(stop);
  }
  function retry(_event, location, main) {
    if (!active || !waiting || !main || mainWindow.isDestroyed()) return;
    const url = new URL(location);
    if (url.hash !== '#retry') return;
    url.search = ''; url.hash = '';
    if (url.href !== page) return;
    waiting = false;
    retryLoad().catch(show);
  }
  wc.on('did-navigate-in-page', retry);
  wc.on('render-process-gone', show);
  mainWindow.on('closed', stop);
  ipcMain.on('startup:ready', ready);
  show();
  return stop;
}

module.exports = { createStartupPresentation };
