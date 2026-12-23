const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWriteAsync } = require('./ai-workspace-store-async.cjs');
const { tr } = require('./localization.cjs');
const { inspectSignedDriver, signedDriverInfName } = require('./firmware-driver-package.cjs');
const { registerFirmwareDirectWorkspace } = require('./firmware-direct-workspace.cjs');
const { createMtkBindingStore, createRkBindingStore } = require('./firmware-direct-binding.cjs');
const { recentFirmwareFiles, recentFileId } = require('./firmware-recent.cjs');

const PLATFORMS = Object.freeze({
  rk: ['img'],
  mtk: ['xml'],
});
const cancelled = () => ({ ok: false, cancelled: true });
const failure = error => ({ ok: false, error });

function detectPlatform(filePath) {
  if (path.extname(filePath).toLowerCase() === '.img') return 'rk';
  if (path.basename(filePath).toLowerCase() === 'flash.xml') return 'mtk';
  return '';
}

async function localDirectory(value) {
  if (typeof value !== 'string' || value.length > 1024 || !path.isAbsolute(value) || /^[\\/]{2}/.test(value)) return '';
  try {
    const real = await fs.realpath(value);
    return !/^[\\/]{2}/.test(real) && (await fs.stat(real)).isDirectory() ? real : '';
  } catch { return ''; }
}

function register(ipcMain, options = {}) {
  const { app, dialog } = options.electron || require('electron');
  const getMainWindow = options.getMainWindow || require('./app-context.cjs').getMainWindow;
  const tools = options.tools || require('./firmware-tools.cjs').createFirmwareTools();
  const validateDriver = options.inspectSignedDriver || inspectSignedDriver;
  const preflight = options.preflight || require('./firmware-preflight.cjs').preflightFirmware;
  const isWindows = (options.hostPlatform || process.platform) === 'win32';
  const configFile = path.join(app.getPath('userData'), 'firmware-tools.v1.json');
  const recentFiles = recentFirmwareFiles(app.getPath('userData'), preflight, options.direct?.profiles);
  const driverObservations = new Map();
  const fileRevision = new Map();
  let choosingFile = false;
  const mtkBindings = createMtkBindingStore(path.join(app.getPath('userData'), 'firmware-direct-mtk-binding.v1.json'));
  const rkBindings = createRkBindingStore(path.join(app.getPath('userData'), 'firmware-direct-rk-binding.v1.json'));
  let configuring = false;
  let installing = false;
  let openingVendor = false;

  function ownerFor(event) {
    const main = getMainWindow();
    if (main && !main.isDestroyed() && main.webContents === event?.sender &&
      event.senderFrame && main.webContents.mainFrame === event.senderFrame) return main;
    return null;
  }

  async function readToolConfig() {
    try {
      if ((await fs.stat(configFile)).size <= 8192) {
        const config = JSON.parse(await fs.readFile(configFile, 'utf8'));
        if (config?.version === 1) {
          return { rk: config.rk, mtk: config.mtk, rkDriver: config.rkDriver, mtkDriver: config.mtkDriver,
            rkDirect: config.rkDirect, mtkDirect: config.mtkDirect };
        }
      }
    } catch { /* An empty or moved setup can be selected again. */ }
    return {};
  }

  async function toolRoot(platform) {
    const config = await readToolConfig();
    return localDirectory(config[platform]);
  }

  const cachedRkTool = path.join(app.getPath('userData'), 'firmware-direct-tools', 'rk-2.46');
  async function directRoots(platform) {
    const config = await readToolConfig();
    const bundledResources = app.isPackaged && (options.resourcesPath || process.resourcesPath);
    const candidates = [
      bundledResources && path.join(bundledResources, 'firmware-direct-tools', platform),
      platform === 'rk' && cachedRkTool,
      config[platform + 'Direct'],
      config[platform],
    ];
    const local = await Promise.all(candidates.map(localDirectory));
    return [...new Map(local.filter(Boolean).map(directory => [directory.toLowerCase(), directory])).values()];
  }

  async function prepareDirectTool(platform, { owner, frame, signal, local, findExisting, inspect }) {
    if (configuring || installing || openingVendor || signal.aborted) return cancelled();
    const stillOwned = () => !signal.aborted && getMainWindow() === owner &&
      !owner.isDestroyed() && owner.webContents.mainFrame === frame;
    const unavailable = { ok: false, code: 'flash-tool-unavailable' };
    configuring = true;
    try {
      const previous = await findExisting();
      if (!stillOwned()) return cancelled();
      if (previous.ok) return previous;
      if (platform === 'rk' && !local) {
        const installRk = options.installRkDirectTool || require('./firmware-rk-tool-download.cjs').installRkDirectTool;
        if (!await installRk(cachedRkTool, { signal })) return stillOwned() ? unavailable : cancelled();
        if (!stillOwned()) return cancelled();
        const installed = await inspect(cachedRkTool);
        return installed.ok ? installed : unavailable;
      }
      const config = await readToolConfig();
      const priorRoot = await localDirectory(config[platform + 'Direct']) || await toolRoot(platform);
      if (!stillOwned()) return cancelled();
      const picked = await dialog.showOpenDialog(owner, {
        title: tr('选择刷机工具目录'), defaultPath: priorRoot || app.getPath('desktop'), properties: ['openDirectory'],
      });
      if (!stillOwned() || picked.canceled || !picked.filePaths?.[0]) return cancelled();
      const root = await localDirectory(picked.filePaths[0]);
      if (!root) return unavailable;
      const selected = await inspect(root);
      if (!stillOwned()) return cancelled();
      if (!selected.ok) return unavailable;
      const updated = { version: 1, ...await readToolConfig(), [platform + 'Direct']: root };
      if (!stillOwned()) return cancelled();
      await fs.mkdir(path.dirname(configFile), { recursive: true });
      if (!stillOwned()) return cancelled();
      await atomicWriteAsync(configFile, JSON.stringify(updated));
      return selected;
    } finally { configuring = false; }
  }

  async function driverRoot(platform) {
    const config = await readToolConfig();
    const saved = await localDirectory(config[platform + 'Driver']);
    if (saved) return saved;
    if (!app.isPackaged || !process.resourcesPath) return '';
    return localDirectory(path.join(process.resourcesPath, 'firmware-drivers', platform));
  }

  const workspaceStatus = async (platform, root, refresh = false) => {
    const driverDirectory = await driverRoot(platform);
    const report = await tools.status(platform, root, { refresh, ...(driverDirectory ? { driverDirectory } : {}) });
    driverObservations.set(platform, { state: report.state, observedAt: Date.now() });
    return { ok: true, ...report, toolRoot: root };
  };
  const operationResult = response => response.message && !response.error ? { ...response, error: response.message } : response;
  const direct = registerFirmwareDirectWorkspace(ipcMain, {
    journal: options.journal,
    mtkBindings,
    rkBindings,
    ownerFor, isWindows, getOwnerFrame: () => getMainWindow()?.webContents?.mainFrame,
    canStart: () => !options.automationStation && !choosingFile && !configuring && !installing && !openingVendor && options.canStartDirect?.() !== false,
    toolRoots: directRoots,
    prepareTool: prepareDirectTool,
    ...options.direct,
  });
  const flashBusy = () => failure(tr('设备正在刷机，请保持连接。'));
  const automationStation = () => failure(tr('此工位已启用 MCP 刷机执行器，请勿同时使用桌面或厂商工具刷机。'));

  function handle(name, action, requiresPlatform = true) {
    ipcMain.handle(`firmware:${name}`, async (event, input, extra) => {
      const owner = ownerFor(event);
      const validPlatform = typeof input === 'string' && (Object.hasOwn(PLATFORMS, input) || name === 'chooseFile' && input === 'auto');
      if (!owner || requiresPlatform && !validPlatform) return { ok: false, code: 'invalid-request' };
      if (!isWindows) return failure(tr('固件刷机工作区目前仅支持 Windows。'));
      try { return await action(input, owner, event, extra); }
      catch { return failure(tr('固件刷机操作未完成，请重试。')); }
    });
  }

  handle('status', async (platform, _owner, _event, refresh) =>
    workspaceStatus(platform, await toolRoot(platform), refresh === true));
  handle('chooseTools', async (platform, owner, event) => {
    if (direct.isActive()) return flashBusy();
    if (configuring || installing) return cancelled();
    configuring = true;
    try {
      const existing = await toolRoot(platform);
      const selected = await dialog.showOpenDialog(owner, {
        title: tr('选择刷机工具目录'),
        defaultPath: existing || app.getPath('desktop'),
        properties: ['openDirectory']
      });
      if (selected.canceled || !selected.filePaths?.[0] || ownerFor(event) !== owner) return cancelled();
      const root = await localDirectory(selected.filePaths[0]);
      if (!root) return failure(tr('请选择本机的刷机工具目录。'));
      const other = platform === 'rk' ? 'mtk' : 'rk';
      const [result, otherStatus] = await Promise.all([workspaceStatus(platform, root), tools.status(other, root)]);
      const available = state => state.tool?.available;
      if (!available(result)) {
        return failure(tr('未在选定目录找到受支持的 RK 或 MTK 工具。'));
      }
      if (ownerFor(event) !== owner) return cancelled();
      const config = { version: 1, ...await readToolConfig(), [platform]: root };
      if (available(otherStatus)) config[other] = root;
      await fs.mkdir(path.dirname(configFile), { recursive: true });
      await atomicWriteAsync(configFile, JSON.stringify(config));
      return result;
    } finally { configuring = false; }
  });
  async function checkSelection({ platform, filePath }, event, current, remember) {
    const checked = await preflight(platform, filePath, { requireCanonical: true });
    if (!current()) return cancelled();
    if (!checked.ok) direct.forgetFile(platform, event.senderFrame);
    else if (remember) await recentFiles.remember(platform, filePath).catch(() => {});
    if (!current()) return cancelled();
    return { ...checked, platform, filePath, recentId: recentFileId(platform, filePath),
      ...(checked.ok ? { firmwareId: direct.rememberFile(platform, filePath, event.senderFrame) } : {}) };
  }

  async function choose(owner, event, pick) {
    if (direct.isActive()) return flashBusy();
    if (choosingFile) return cancelled();
    choosingFile = true;
    fileRevision.clear();
    const current = () => ownerFor(event) === owner && !direct.isActive();
    try {
      const selected = await pick();
      if (!current() || selected?.cancelled) return cancelled();
      if (!selected) return { ok: false, code: 'file-unavailable' };
      if (!selected.platform) {
        if (path.extname(selected.filePath).toLowerCase() === '.xml') direct.forgetFile('mtk', event.senderFrame);
        return { ok: false, code: 'unsupported-format', fileName: path.basename(selected.filePath) };
      }
      return await checkSelection(selected, event, current, true);
    } finally { choosingFile = false; }
  }

  handle('recentFiles', async (hints, owner, event) => {
    const items = await recentFiles.list(hints);
    return ownerFor(event) === owner ? { ok: true, items } : cancelled();
  }, false);
  async function clearFiles(ids, owner, event, invalidOnly, firmwareId) {
    if (choosingFile || !direct.canClearFile()) return cancelled();
    const frame = event.senderFrame;
    const current = () => ownerFor(event) === owner && direct.canClearFile();
    const forget = row => {
      fileRevision.delete(row.platform);
      direct.forgetFile(row.platform, frame, row.filePath);
    };
    // Preflight may succeed even if saving the recent entry failed.
    let selection;
    if (!invalidOnly) {
      for (const platform of Object.keys(PLATFORMS)) {
        const saved = direct.selectedFile(platform, frame);
        if (saved && recentFileId(platform, saved.filePath) === ids[0]) {
          selection = { platform, ...saved };
          break;
        }
      }
      if (firmwareId !== undefined && firmwareId !== selection?.id) return cancelled();
    }
    choosingFile = true;
    try {
      const result = await recentFiles.clear(ids, current, forget, { invalidOnly });
      if (!result.ok || invalidOnly || result.removed.length) return result;
      if (!selection || !current()) return cancelled();
      forget(selection);
      return { ok: true, removed: ids };
    } finally { choosingFile = false; }
  }
  handle('clearAllRecent', async (input, owner, event, extra) => {
    if (input !== undefined || extra !== undefined) return { ok: false, code: 'invalid-request' };
    if (choosingFile || !direct.canClearFile()) return cancelled();
    choosingFile = true;
    fileRevision.clear();
    try {
      return await recentFiles.clearAll(() => ownerFor(event) === owner && direct.canClearFile());
    } finally { choosingFile = false; }
  }, false);
  handle('clearInvalid', (ids, owner, event) => clearFiles(ids, owner, event, true), false);
  handle('clearRecent', (id, owner, event, firmwareId) => clearFiles([id], owner, event, false, firmwareId), false);
  handle('chooseRecent', (id, owner, event) => choose(owner, event, () => recentFiles.find(id)), false);
  handle('chooseFile', (platform, owner, event, options) => choose(owner, event, async () => {
    let filePath;
    if (options?.dropToken) {
      filePath = require('./workbench-drop.cjs').consumeDrop(event, options.dropToken, platform);
    } else {
      const selected = await dialog.showOpenDialog(owner, {
        title: tr('选择待预检的固件'),
        properties: ['openFile'],
        filters: [{ name: tr('固件文件'), extensions: platform === 'auto' ? ['img', 'xml'] : PLATFORMS[platform] }]
      });
      if (selected.canceled || !selected.filePaths?.[0]) return cancelled();
      filePath = selected.filePaths[0];
    }
    return { platform: platform === 'auto' ? detectPlatform(filePath) : platform, filePath };
  }));
  handle('restoreFile', async (platform, owner, event) => {
    if (direct.isActive() || choosingFile) return cancelled();
    const revision = Symbol();
    fileRevision.set(platform, revision);
    const current = () => fileRevision.get(platform) === revision && ownerFor(event) === owner && !direct.isActive();
    const selected = await recentFiles.latest(platform);
    if (!current()) return cancelled();
    return selected ? checkSelection(selected, event, current, false) : { ok: false, empty: true };
  });
  handle('installDriver', async (platform, owner, event) => {
    if (options.automationStation) return automationStation();
    if (direct.isActive()) return flashBusy();
    if (installing || configuring) return failure(tr('正在处理另一个驱动或工具设置操作。'));
    installing = true;
    driverObservations.delete(platform);
    try {
      const root = await toolRoot(platform);
      let driverDirectory = await driverRoot(platform);
      const previous = await tools.status(platform, root, driverDirectory ? { driverDirectory } : {});
      if (!previous.installer?.available) {
        const chosen = await dialog.showOpenDialog(owner, {
          title: tr('选择已签名的刷机驱动 INF 文件'),
          properties: ['openFile'],
          filters: [{ name: tr('驱动文件'), extensions: ['inf'] }]
        });
        if (chosen.canceled || !chosen.filePaths?.[0] || ownerFor(event) !== owner) return cancelled();
        const file = chosen.filePaths[0];
        const directory = await localDirectory(path.dirname(file));
        if (!directory || path.basename(file).toLowerCase() !== signedDriverInfName(platform) ||
          !(await validateDriver(platform, directory)).length) return failure(tr('驱动包校验失败，请选择受支持的原厂 INF 和同目录配套文件。'));
        if (ownerFor(event) !== owner) return cancelled();
        driverDirectory = directory;
        const config = { version: 1, ...await readToolConfig(), [platform + 'Driver']: directory };
        await fs.mkdir(path.dirname(configFile), { recursive: true });
        await atomicWriteAsync(configFile, JSON.stringify(config));
      }
      if (ownerFor(event) !== owner) return cancelled();
      const result = operationResult(await tools.install(platform, root, {
        confirmed: true, ...(driverDirectory ? { driverDirectory } : {})
      }));
      return { ...result, status: result.status ? { ...result.status, ok: true, toolRoot: root } : undefined };
    } finally { installing = false; }
  });
  handle('openTool', async (platform, owner, event) => {
    if (options.automationStation) return automationStation();
    if (direct.isActive() || openingVendor) return flashBusy();
    openingVendor = true;
    try {
      const root = await toolRoot(platform);
      return ownerFor(event) === owner ? operationResult(await tools.open(platform, root)) : cancelled();
    } finally { openingVendor = false; }
  });
  return { warmup: () => isWindows ? tools.warmup() : undefined, direct,
    mcpSnapshot(platform) {
      const snapshot = direct.mcpSnapshot(platform);
      return snapshot ? { ...snapshot, driver: driverObservations.get(platform) } : null;
    },
  };
}

module.exports = { register };
