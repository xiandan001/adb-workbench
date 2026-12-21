// 设置存储 IPC handlers
// 持久化用户设置：自定义主题、截图/录屏/巡检/性能/任务/质量中心路径、推送远程路径历史。

const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');
const { normalizeOnboardingState } = require('./task-center-onboarding-state.cjs');
const { normalizeMainTitleBarColor } = require('./main-titlebar.cjs');
const { tr } = require('./localization.cjs');
const { defaultLocale, supportedLocales } = require('../locales/locale-config.json');

const SETTINGS_FILE = 'settings.json';
const CUSTOM_THEMES_FILE = 'customThemes.json';
let settingsWriteQueue = Promise.resolve();
const PATH_KEYS = new Set(['screenshotPath', 'screenRecordPath', 'inspectionPath', 'performancePath', 'taskCenterPath', 'qualityCenterPath']);

const SETTING_KEYS = {
  mcpServiceEnabled: { fallback: null, sanitize: value => value === true },
  locale: { fallback: defaultLocale, sanitize: value => {
    if (!supportedLocales.includes(value)) throw new Error(tr('不支持的界面语言'));
    return value;
  } },
  languageSelectionPending: { fallback: false, sanitize: value => {
    if (typeof value !== 'boolean') throw new Error(tr('语言设置参数无效'));
    return value;
  } },
  screenshotPath: { fallback: null },
  screenRecordPath: { fallback: null },
  inspectionPath: { fallback: null },
  performancePath: { fallback: null },
  taskCenterPath: { fallback: null },
  qualityCenterPath: { fallback: null },
  pushRemotePathHistory: { fallback: [] },
  taskCenterOnboarding: { fallback: null, sanitize: normalizeOnboardingState },
  mainTitleBarColor: { fallback: null, sanitize: normalizeMainTitleBarColor }
};

function register(ipcMain, getOwner) {
  // Unload only: the calling renderer waits for the same asynchronous, ordered, atomic write used by ordinary saves.
  // Do not block the main process or accept other settings via this channel.
  ipcMain.on?.('settings:flushPathPreferences', async (event, patch) => {
    try {
      const owner = getOwner?.(), keys = Object.keys(patch || {});
      if (!owner || owner.isDestroyed() || event.sender !== owner.webContents || !event.senderFrame || event.senderFrame !== owner.webContents.mainFrame ||
          !keys.length || keys.some(key => !PATH_KEYS.has(key) || typeof patch[key] !== 'string' || patch[key].length > 32767)) {
        event.returnValue = { success: false }; return;
      }
      await writeSettingsPatch(patch);
      event.returnValue = { success: true };
    } catch { event.returnValue = { success: false }; }
  });
  ipcMain.handle('settings:loadAll', async () => {
    try {
      const [settings, customThemes] = await Promise.all([
        readSettings(),
        readCustomThemes()
      ]);
      return { success: true, data: { settings, customThemes } };
    } catch (error) {
      console.error('Failed to load all settings:', error);
      return { success: false, error: error.message, data: { settings: {}, customThemes: [] } };
    }
  });

  ipcMain.handle('settings:savePatch', async (event, patch) => {
    try {
      if (patch && Object.hasOwn(patch, 'mainTitleBarColor')) return { success: false, error: 'MAIN_TITLEBAR_SETTING' };
      if (patch && Object.hasOwn(patch, 'mcpServiceEnabled')) return { success: false, error: 'MCP_SERVICE_SETTING' };
      if (patch && (Object.hasOwn(patch, 'locale') || Object.hasOwn(patch, 'languageSelectionPending'))) throw new Error(tr('请通过语言设置修改界面语言'));
      await writeSettingsPatch(patch || {});
      return { success: true };
    } catch (error) {
      console.error('Failed to save settings patch:', error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('themes:saveCustomThemes', async (event, customThemes) => {
    try {
      await writeJson(getCustomThemesPath(), Array.isArray(customThemes) ? customThemes : []);
      return { success: true };
    } catch (error) {
      console.error('Failed to save custom themes:', error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('themes:loadCustomThemes', async () => {
    try {
      return { success: true, data: await readCustomThemes() };
    } catch (error) {
      console.error('Failed to load custom themes:', error);
      return { success: false, error: error.message, data: [] };
    }
  });

  registerSettingHandlers(ipcMain, 'ScreenshotPath', 'screenshotPath');
  registerSettingHandlers(ipcMain, 'ScreenRecordPath', 'screenRecordPath');
  registerSettingHandlers(ipcMain, 'InspectionPath', 'inspectionPath');
  registerSettingHandlers(ipcMain, 'PerformancePath', 'performancePath');
  registerSettingHandlers(ipcMain, 'TaskCenterPath', 'taskCenterPath');
  registerSettingHandlers(ipcMain, 'QualityCenterPath', 'qualityCenterPath');
  registerSettingHandlers(ipcMain, 'PushRemotePathHistory', 'pushRemotePathHistory');
}

function registerSettingHandlers(ipcMain, channelSuffix, key) {
  const saveChannel = `settings:save${channelSuffix}`;
  const loadChannel = `settings:load${channelSuffix}`;
  const fallback = SETTING_KEYS[key]?.fallback ?? null;

  ipcMain.handle(saveChannel, async (event, value) => {
    try {
      await writeSettingsPatch({ [key]: value });
      return { success: true };
    } catch (error) {
      console.error(`Failed to save ${key}:`, error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle(loadChannel, async () => {
    try {
      const settings = await readSettings();
      return { success: true, data: settings[key] ?? cloneFallback(fallback) };
    } catch (error) {
      console.error(`Failed to load ${key}:`, error);
      return { success: false, error: error.message, data: cloneFallback(fallback) };
    }
  });
}

async function readSettings() {
  const settings = await readJson(getSettingsPath(), {});
  return {
    ...settings,
    taskCenterOnboarding: normalizeOnboardingState(settings.taskCenterOnboarding)
  };
}

async function writeSettingsPatch(patch, guard = () => {}) {
  const task = settingsWriteQueue.then(() => writeSettingsPatchNow(patch, guard));
  settingsWriteQueue = task.catch(() => {});
  return task;
}

async function writeSettingsPatchNow(patch, guard) {
  guard();
  const current = await readSettings();
  // For path-only writes the empty string and a never-configured path both mean the default directory.
  const keys = Object.keys(patch || {});
  if (keys.length && keys.every(key => PATH_KEYS.has(key) && (current[key] ?? '') === patch[key])) return current;
  const next = { ...current };
  for (const [key, value] of Object.entries(patch || {})) {
    if (!Object.prototype.hasOwnProperty.call(SETTING_KEYS, key)) continue;
    const config = SETTING_KEYS[key];
    const sanitized = typeof config.sanitize === 'function' ? config.sanitize(value) : value;
    if (key === 'taskCenterOnboarding' && value !== null && sanitized === null) {
      throw new Error('invalid_task_center_onboarding');
    }
    next[key] = sanitized;
  }
  guard();
  await writeSettingsJson(next, guard);
  return next;
}

async function readCustomThemes() {
  const data = await readJson(getCustomThemesPath(), []);
  return Array.isArray(data) ? data : [];
}

async function readJson(filePath, fallback) {
  try {
    const data = await fs.promises.readFile(filePath, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    if (error?.code === 'ENOENT') return cloneFallback(fallback);
    throw error;
  }
}

async function writeJson(filePath, value) {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  await fs.promises.writeFile(filePath, JSON.stringify(value, null, 2), 'utf8');
}

async function writeSettingsJson(value, guard) {
  const file = getSettingsPath(); const temporary = path.join(path.dirname(file), `.settings-${randomUUID()}.tmp`);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  let handle; let owned = false;
  try {
    handle = await fs.promises.open(temporary, 'wx', 0o600); owned = true;
    await handle.writeFile(JSON.stringify(value, null, 2) + '\n', 'utf8');
    await handle.sync(); await handle.close(); handle = undefined;
    guard(); await fs.promises.rename(temporary, file); owned = false;
  } finally {
    if (handle) await handle.close().catch(() => {});
    if (owned) await fs.promises.unlink(temporary).catch(() => {});
  }
}

function getSettingsPath() {
  return path.join(app.getPath('userData'), SETTINGS_FILE);
}

function hasExistingLanguageProfile() {
  return fs.existsSync(getSettingsPath()) || fs.existsSync(path.join(app.getPath('userData'), 'Local Storage'));
}

function getCustomThemesPath() {
  return path.join(app.getPath('userData'), CUSTOM_THEMES_FILE);
}

function cloneFallback(value) {
  return Array.isArray(value) ? value.slice() : value;
}

module.exports = { register, readSettings, writeSettingsPatch, hasExistingLanguageProfile };
