const { contextBridge, ipcRenderer, webUtils } = require('electron');
const supportedLanguages = ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR'];
let pendingLogSourceClick = false;
if (typeof document !== 'undefined') document.addEventListener?.('click', event => {
  pendingLogSourceClick = Boolean(event.isTrusted && event.target?.closest?.('button[data-log-source]:enabled'));
  if (pendingLogSourceClick) setTimeout(() => { pendingLogSourceClick = false; }, 0);
}, true);

// Keep click provenance in the isolated preload world. The renderer cannot
// set a flag on an IPC payload to approve writes. A fast check may be awaited
// between this trusted click and arm(), so bind and consume exactly once.
let firmwareButton;
if (typeof document !== 'undefined') document.addEventListener?.('click', event => {
  firmwareButton = null;
  if (!event.isTrusted) return;
  const button = event.target?.closest?.('button[data-firmware-start]');
  if (!button?.isConnected || button.disabled) return;
  const { firmwareStart:platform, firmwareId, firmwareMode:mode, firmwareBoard:board, firmwareFile:file } = button.dataset;
  if (platform && firmwareId && mode && board && file && mode !== 'format-all-download') {
    const {firmwareCount,previousJobId}=button.dataset;
    const batchSize=firmwareCount?Number(firmwareCount):undefined;
    if(batchSize!==undefined&&(!Number.isInteger(batchSize)||batchSize<2||batchSize>99))return;
    firmwareButton = { platform, firmwareId, mode, board, file, expires:performance.now()+60000,
      ...(batchSize&&{batchSize}),...(previousJobId&&{previousJobId}) };
  }
}, true);
function armDirectFirmware(platform, request) {
  const click = firmwareButton;
  firmwareButton = null;
  if (click && click.expires > performance.now() && click.platform === platform && click.firmwareId === request?.firmwareId &&
      click.mode === request?.mode && request?.coldStart === true &&
      click.batchSize===request?.batchSize && click.previousJobId===request?.previousJobId) {
    return ipcRenderer.invoke('firmware:direct:arm', platform, request, click);
  }
  return ipcRenderer.invoke('firmware:direct:arm', platform, request);
}
let initialLanguage = supportedLanguages.find(locale => typeof process !== 'undefined' && process.argv?.includes(`--app-language=${locale}`)) || 'zh-CN';
let initialLanguagePending = false;
try {
  // A same-window reload keeps its original argv. This fixed, read-only memory lookup prevents a stale first frame.
  const current = ipcRenderer.sendSync?.('language:initial');
  if (supportedLanguages.includes(current?.locale)) initialLanguage = current.locale;
  initialLanguagePending = current?.languageSelectionPending === true;
} catch { /* The validated launch argument remains the fail-open default. */ }

const titleBarArgument = process.argv.find(arg => arg.startsWith('--veylo-main-titlebar='))
  ?.match(/^--veylo-main-titlebar=(#[\da-f]{6}),(#[\da-f]{6})(,custom)?$/i);
let initialMainTitleBar = null;
if (titleBarArgument) {
  initialMainTitleBar = { color: titleBarArgument[1], symbolColor: titleBarArgument[2], height: 32,
    ...(titleBarArgument[3] && { customControls: true, maximized: false, snapState: 0 }) };
  try { initialMainTitleBar = ipcRenderer.sendSync('main-titlebar:initial') || initialMainTitleBar; }
  catch { /* Keep the appearance supplied when the window was created. */ }
}

// 安全 listener 包装：隔离 callback 异常，避免影响后续 IPC 事件处理
const safeListener = (callback) => (event, ...args) => {
  try {
    callback(...args);
  } catch (e) {
    console.error('[Preload] IPC listener error:', e);
  }
};

function projectAiSource(status) {
  const ok = status?.ok === true;
  const result = { ok, external: ok && status.external === true };
  const model = status?.modelSource;
  if (ok && status.unavailable === true) result.unavailable = true;
  if (result.external && ['chatgpt', 'api'].includes(model?.source)
    && typeof model.label === 'string' && typeof model.model === 'string') {
    result.modelSource = { source: model.source, label: model.label, model: model.model };
  }
  return result;
}

let deviceDiscoveryRequest = 0;
async function getDevices(onProgress, { manual = false, retry = false } = {}) {
  if (typeof onProgress !== 'function') return ipcRenderer.invoke('adb:getDevices');
  const requestId = ++deviceDiscoveryRequest;
  const listener = safeListener((id, result) => { if (id === requestId) onProgress(result); });
  ipcRenderer.on('adb:devicesProgress', listener);
  try { return await ipcRenderer.invoke('adb:getDevices', requestId, manual === true); }
  catch (failure) {
    if (!retry || requestId !== deviceDiscoveryRequest) throw failure;
    ipcRenderer.off('adb:devicesProgress', listener);
    return getDevices(onProgress, { manual });
  }
  finally { ipcRenderer.off('adb:devicesProgress', listener); }
}

let wifiViewSequence = 0;
async function deviceWifiView(args, onStatus) {
  const id = ++wifiViewSequence;
  const listener = safeListener((requestId, status) => { if (requestId === id) onStatus?.(status); });
  ipcRenderer.on('device-wifi:view-status', listener);
  try { return await ipcRenderer.invoke('device-wifi:view', args, id); }
  finally { ipcRenderer.off('device-wifi:view-status', listener); }
}

contextBridge.exposeInMainWorld('electronAPI', {
  desktopVitals: () => ipcRenderer.invoke('desktop:vitals'),
  cancelResource: id => ipcRenderer.invoke('desktop:cancel-resource',id),
  deskPanel: data => ipcRenderer.invoke('desktop:panel',data),
  onDeskReturned: fn => {
    const listener=()=>fn();
    ipcRenderer.on('desktop:returned',listener);
    return ()=>ipcRenderer.removeListener('desktop:returned',listener);
  },
  deskFindTurns: query => ipcRenderer.invoke('desktop:find-turns', query),
  aiWorkspaceHistorySearch: input => ipcRenderer.invoke('desktop:history-search',input),
  deskFindLogs: query => ipcRenderer.invoke('desktop:find-logs', query),
  deskReadLogMatch: data => ipcRenderer.invoke('desktop:read-log-match', data),
  deskDropped: files => ipcRenderer.invoke('desktop:dropped', Array.from(files, file => webUtils.getPathForFile(file))),
  deskDropLog: token => ipcRenderer.invoke('log:openFile',{token}),
  deskDropFirmware: (platform,token) => ipcRenderer.invoke('firmware:chooseFile',platform,{dropToken:token}),
  initialLanguage,
  initialLanguagePending,
  initialMainTitleBar,
  deviceWifiStatus: request => ipcRenderer.invoke('device-wifi:status', request),
  deviceWifiView,
  studioProbe: request => ipcRenderer.invoke('device-studio:probe', request),
  deskIde: request => ipcRenderer.invoke('desk:ide', request),
  onIdeFinish:callback=>{
    const receive=(_,result)=>callback(result);
    ipcRenderer.on('desk:ide-finish',receive);
    return ()=>ipcRenderer.removeListener('desk:ide-finish',receive);
  },
  studioFrame: request => ipcRenderer.invoke('device-studio:frame', request),
  studioOcr: png => ipcRenderer.invoke('device-studio:ocr', { png }),
  studioDebug: (file,{binding,application})=>ipcRenderer.invoke('device-studio:debug',{
    binding,application,path:webUtils.getPathForFile(file),size:file.size,modified:file.lastModified,
  }),
  studioArchive: (file,id) => ipcRenderer.invoke('device-studio:archive', {
    path:webUtils.getPathForFile(file),size:file.size,modified:file.lastModified,id,
  }),
  studioVideo: request => ipcRenderer.invoke('device-studio:video', request),
  studioApply: ({ targets, action }) => {
    const { files, ...params } = action;
    const packages = action.type === 'install' && files
      ? Array.from(files, file => ({ path:webUtils.getPathForFile(file), size:file.size, modified:file.lastModified }))
      : undefined;
    return ipcRenderer.invoke('device-studio:apply', { targets, action:params, packages });
  },
  deviceWifiDetails: request => ipcRenderer.invoke('device-wifi:details', request),
  deviceWifiScan: request => ipcRenderer.invoke('device-wifi:scan', request),
  deviceWifiSetEnabled: request => ipcRenderer.invoke('device-wifi:set-enabled', request),
  deviceWifiConnect: request => ipcRenderer.invoke('device-wifi:connect', request),
  deviceWifiOpenSettings: request => ipcRenderer.invoke('device-wifi:open-settings', request),
  ...(initialMainTitleBar ? {
    setMainTitleBarTheme: color => ipcRenderer.invoke('main-titlebar:set-theme', color),
    desktopGraphicsGet: () => ipcRenderer.invoke('desktop-graphics:get'),
    desktopGraphicsSet: enabled => ipcRenderer.invoke('desktop-graphics:set', enabled),
  } : {}),
  ...(initialMainTitleBar?.customControls ? {
    setMainTitleBarCursor: (id, hand, arrow) => ipcRenderer.invoke('main-titlebar:cursor', id, hand, arrow),
    mainTitleBarCommand: command => ipcRenderer.invoke('main-titlebar:command', command),
    setMainTitleBarMaximizeBounds: bounds => ipcRenderer.invoke('main-titlebar:maximize-bounds', bounds),
    onMainTitleBarState: callback => {
      const listener = safeListener(callback);
      ipcRenderer.on('main-titlebar:state', listener);
      return () => ipcRenderer.off('main-titlebar:state', listener);
    }
  } : {}),
  languageGet: () => ipcRenderer.invoke('language:get'),
  languageSet: value => ipcRenderer.invoke('language:set', value),
  onLanguageChanged: callback => {
    const listener = safeListener(callback); ipcRenderer.on('language:changed', listener);
    return () => ipcRenderer.off('language:changed', listener);
  },
  feedbackContext: () => ipcRenderer.invoke('feedback:context'),
  feedbackAuthStart: () => ipcRenderer.invoke('feedback:auth-start'),
  feedbackAuthStatus: () => ipcRenderer.invoke('feedback:auth-status'),
  feedbackAuthCancel: () => ipcRenderer.invoke('feedback:auth-cancel'),
  feedbackAuthLogout: () => ipcRenderer.invoke('feedback:auth-logout'),
  feedbackPreview: value => ipcRenderer.invoke('feedback:preview', value),
  feedbackSubmit: value => ipcRenderer.invoke('feedback:submit', value),
  feedbackOpenIssue: value => ipcRenderer.invoke('feedback:open-issue', value),
  appLogStatus: () => ipcRenderer.invoke('app-log:status'),
  appLogStart: () => ipcRenderer.invoke('app-log:start'),
  appLogStop: () => ipcRenderer.invoke('app-log:stop'),
  appLogExport: () => ipcRenderer.invoke('app-log:export'),
  startupPresentationPreferences: value => ipcRenderer.send('startup:prefs', value),
  startupPresentationReady: () => ipcRenderer.send('startup:ready'),
  startupPresentationFailed: () => ipcRenderer.send('startup:failed'),
  startupSettingsGet: () => ipcRenderer.invoke('startup-settings:get'),
  startupSettingsSet: value => ipcRenderer.invoke('startup-settings:set', value),
  appMessageDialogReady: () => ipcRenderer.invoke('app-message-dialog:ready'),
  appMessageDialogUnready: () => ipcRenderer.invoke('app-message-dialog:unready'),
  appMessageDialogReply: value => ipcRenderer.invoke('app-message-dialog:reply', value),
  onAppMessageDialog: callback => {
    const listener = safeListener(callback); ipcRenderer.on('app-message-dialog:event', listener);
    return () => ipcRenderer.off('app-message-dialog:event', listener);
  },
  aiToolsRequest: args => ipcRenderer.invoke('ai-tools:request', args),
  aiProjectDrop: file => ipcRenderer.invoke('ai-tools:project-drop', webUtils.getPathForFile(file)),
  sshSnapshot: () => ipcRenderer.invoke('ssh:snapshot'),
  sshSubscribe: args => ipcRenderer.invoke('ssh:subscribe', args),
  sshConnectionStatusSubscribe: args => ipcRenderer.invoke('ssh:connection-status-subscribe', args),
  onSshConnectionStatus: callback => {
    const listener = safeListener(callback); ipcRenderer.on('ssh:connection-status', listener);
    return () => ipcRenderer.off('ssh:connection-status', listener);
  },
  sshConnect: args => ipcRenderer.invoke('ssh:connect', args),
  sshReconnect: args => ipcRenderer.invoke('ssh:reconnect', args),
  sshDisconnect: args => ipcRenderer.invoke('ssh:disconnect', args),
  sshCloseSession: args => ipcRenderer.invoke('ssh:close-session', args),
  sshSaveProfile: args => ipcRenderer.invoke('ssh:save-profile', args),
  sshDeleteProfile: args => ipcRenderer.invoke('ssh:delete-profile', args),
  sshSelectKey: () => ipcRenderer.invoke('ssh:select-key'),
  sshOpenTerminal: args => ipcRenderer.invoke('ssh:open-terminal', args),
  sshCloseTerminal: args => ipcRenderer.invoke('ssh:close-terminal', args),
  sshTerminalRead: args => ipcRenderer.invoke('ssh:terminal-read', args),
  onSshTerminalOutput: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('ssh:terminal-output', listener);
    return () => ipcRenderer.off('ssh:terminal-output', listener);
  },
  sshTerminalWrite: args => ipcRenderer.invoke('ssh:terminal-write', args),
  sshTerminalResize: args => ipcRenderer.invoke('ssh:terminal-resize', args),
  sshTerminalFocus: args => ipcRenderer.invoke('ssh:terminal-focus', args),
  sshEnableShellIntegration: args => ipcRenderer.invoke('ssh:enable-shell-integration', args),
  sshHistoryList: args => ipcRenderer.invoke('ssh:history-list', args),
  sshHistoryFavorite: args => ipcRenderer.invoke('ssh:history-favorite', args),
  sshHistoryRemove: args => ipcRenderer.invoke('ssh:history-remove', args),
  sshHistoryClear: args => ipcRenderer.invoke('ssh:history-clear', args),
  sshHistoryPause: args => ipcRenderer.invoke('ssh:history-pause', args),
  sshSetDrafts: args => ipcRenderer.invoke('ssh:set-drafts', args),
  sshList: args => ipcRenderer.invoke('ssh:list', args),
  sshPreview: args => ipcRenderer.invoke('ssh:preview', args),
  sshOpenDocument: args => ipcRenderer.invoke('ssh:open-document', args),
  sshCloseDocument: args => ipcRenderer.invoke('ssh:close-document', args),
  sshSaveDocument: args => ipcRenderer.invoke('ssh:save-document', args),
  sshMkdir: args => ipcRenderer.invoke('ssh:mkdir', args),
  sshCreateFile: args => ipcRenderer.invoke('ssh:create-file', args),
  sshMove: args => ipcRenderer.invoke('ssh:move', args),
  sshDelete: args => ipcRenderer.invoke('ssh:delete', args),
  sshUpload: args => ipcRenderer.invoke('ssh:upload', args),
  sshUploadDropped: (args, files) => ipcRenderer.invoke('ssh:upload-dropped', {
    sessionId: args.sessionId, destination: args.destination, paths: Array.from(files).map(file => webUtils.getPathForFile(file))
  }),
  sshDownload: args => ipcRenderer.invoke('ssh:download', args),
  sshCancelTransfer: args => ipcRenderer.invoke('ssh:cancel-transfer', args),
  sshClearTransfer: args => ipcRenderer.invoke('ssh:clear-transfer', args),
  sshClearTransfers: () => ipcRenderer.invoke('ssh:clear-transfers'),
  sshOpenTransferLocation: args => ipcRenderer.invoke('ssh:open-transfer-location', args),
  sshRetryTransfer: args => ipcRenderer.invoke('ssh:retry-transfer', args),
  onSshChanged: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('ssh:changed', listener);
    return () => ipcRenderer.off('ssh:changed', listener);
  },
  serialChannelRequest: (channelId, action, args) => ipcRenderer.invoke('serial:extra', { channelId, action, args }),
  ipChannelRequest: (channelId, action, args) => ipcRenderer.invoke('ip-control:extra', { channelId, action, args }),
  onSerialChannelEvent: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('serial:channel-event', listener);
    return () => ipcRenderer.off('serial:channel-event', listener);
  },
  serialListPorts: () => ipcRenderer.invoke('serial:list'),
  ipControlConnect: args => ipcRenderer.invoke('ip-control:connect', args),
  ipControlDisconnect: args => ipcRenderer.invoke('ip-control:disconnect', args),
  ipControlSend: args => ipcRenderer.invoke('ip-control:send', args),
  ipControlRead: args => ipcRenderer.invoke('ip-control:read', args),
  onIpControlViewChanged: callback => {
    const listener = safeListener(() => callback());
    ipcRenderer.on('ip-control:view-changed', listener);
    return () => ipcRenderer.off('ip-control:view-changed', listener);
  },
  ipControlSaveRecords: scope => ipcRenderer.invoke('ip-control:save-records', scope),
  ipControlClearRecords: scope => ipcRenderer.invoke('ip-control:clear-records', scope),
  ipControlConnectionStatusSubscribe: args => ipcRenderer.invoke('ip-control:connection-status-subscribe', args),
  onIpControlConnectionStatus: callback => {
    const listener = safeListener(callback); ipcRenderer.on('ip-control:connection-status', listener);
    return () => ipcRenderer.off('ip-control:connection-status', listener);
  },
  ipControlHistory: () => ipcRenderer.invoke('ip-control:history'),
  ipControlRemoveHistory: args => ipcRenderer.invoke('ip-control:remove-history', args),
  ipControlClearHistory: () => ipcRenderer.invoke('ip-control:clear-history'),
  serialSnapshot: args => ipcRenderer.invoke('serial:snapshot', args),
  serialDriverStatus: () => ipcRenderer.invoke('serial-driver:status'),
  serialDriverInstall: () => ipcRenderer.invoke('serial-driver:install'),
  serialDriverSource: () => ipcRenderer.invoke('serial-driver:source'),
  serialConnect: args => ipcRenderer.invoke('serial:connect', args),
  serialDisconnect: args => ipcRenderer.invoke('serial:disconnect', args),
  serialSend: args => ipcRenderer.invoke('serial:send', args),
  serialSelfCheck: args => ipcRenderer.invoke('serial:self-check', args),
  serialTerminalRead: args => ipcRenderer.invoke('serial:terminal-read', args),
  serialTerminalWrite: args => ipcRenderer.invoke('serial:terminal-write', args),
  serialTerminalFocus: focused => { if (typeof focused === 'boolean') ipcRenderer.send('serial:terminal-focus', focused); },
  serialClear: args => ipcRenderer.invoke('serial:clear', args),
  serialSave: args => ipcRenderer.invoke('serial:save', args),
  serialSubscribe: args => ipcRenderer.invoke('serial:subscribe', args),
  serialConnectionStatusSubscribe: args => ipcRenderer.invoke('serial:connection-status-subscribe', args),
  onSerialConnectionStatus: callback => {
    const listener = safeListener(callback); ipcRenderer.on('serial:connection-status', listener);
    return () => ipcRenderer.off('serial:connection-status', listener);
  },
  onSerialChanged: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('serial:changed', listener);
    return () => ipcRenderer.off('serial:changed', listener);
  },
  getDevices,
  onAdbConnectionsRestored: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('adb:connections-restored', listener);
    return () => ipcRenderer.off('adb:connections-restored', listener);
  },
  firmwareStatus: (platform, refresh) => ipcRenderer.invoke('firmware:status', platform, refresh === true),
  firmwareChooseTools: platform => ipcRenderer.invoke('firmware:chooseTools', platform),
  firmwareChooseFile: platform => ipcRenderer.invoke('firmware:chooseFile', platform),
  firmwareRecentFiles: hints => ipcRenderer.invoke('firmware:recentFiles', hints),
  firmwareChooseRecent: id => ipcRenderer.invoke('firmware:chooseRecent', id),
  firmwareClearAllRecent: () => ipcRenderer.invoke('firmware:clearAllRecent'),
  firmwareClearInvalid: ids => ipcRenderer.invoke('firmware:clearInvalid', ids),
  firmwareClearRecent: (id, firmwareId) => ipcRenderer.invoke('firmware:clearRecent', id, firmwareId),
  firmwareHistory: () => ipcRenderer.invoke('firmware:history'),
  firmwareRestoreFile: platform => ipcRenderer.invoke('firmware:restoreFile', platform),
  firmwareInstallDriver: platform => ipcRenderer.invoke('firmware:installDriver', platform),
  firmwareOpenTool: platform => ipcRenderer.invoke('firmware:openTool', platform),
  firmwareDirectState: platform => ipcRenderer.invoke('firmware:direct:state', platform),
  firmwareAcceptance: (platform, request) => ipcRenderer.invoke('firmware:direct:acceptance', platform, request),
  firmwareLibrary: (platform, request) => ipcRenderer.invoke('firmware:direct:library', platform, request),
  firmwareDirectValidateFile: (platform, request) => ipcRenderer.invoke('firmware:direct:validate-file', platform, request),
  firmwareDirectReviewFile: (platform, request) => ipcRenderer.invoke('firmware:direct:review-file', platform, request),
  firmwareDirectPrepareTool: (platform, options) => ipcRenderer.invoke('firmware:direct:prepare-tool', platform, options),
  firmwareDirectArm: armDirectFirmware,
  firmwareDirectCancel: (platform, jobId) => ipcRenderer.invoke('firmware:direct:cancel', platform, jobId),
  firmwareStopBatch: (platform, jobId) => ipcRenderer.invoke('firmware:direct:stop-batch', platform, jobId),
  startScrcpy: (deviceId, settings, options) => ipcRenderer.invoke('scrcpy:start', { deviceId, settings, ...(options ? { options } : {}) }),
  mirrorGetState: () => ipcRenderer.invoke('mirror:state'),
  mirrorDiagnose: ({ deviceId, sessionId }) => ipcRenderer.invoke('mirror:diagnose', { deviceId, sessionId }),
  mirrorConfirmProfile: args => ipcRenderer.invoke('mirror:confirm', args),
  mirrorForgetProfile: args => ipcRenderer.invoke('mirror:forget', args),
  onMirrorStateChanged: callback => {
    const listener = safeListener(callback); ipcRenderer.on('mirror:changed', listener);
    return () => ipcRenderer.off('mirror:changed', listener);
  },
  adbShell: (deviceId, command, binding) => ipcRenderer.invoke('adb:shell', { deviceId, command, ...(binding && { binding }) }),
  adbShellCancel: (deviceId) => ipcRenderer.invoke('adb:shell:cancel', { deviceId }),
  adbScreenshot: (deviceId, localPath) => ipcRenderer.invoke('adb:screenshot', { deviceId, localPath }),
  screenshotAction: (args) => ipcRenderer.invoke('adb:screenshotAction', args),
  adbScreenRecordStart: (deviceId, options = {}) => ipcRenderer.invoke('adb:screenrecord:start', { deviceId, withLogs: options.withLogs === true }),
  adbScreenRecordStop: (deviceId, localPath) => ipcRenderer.invoke('adb:screenrecord:stop', { deviceId, localPath }),
  adbScreenRecordStatus: (deviceId) => ipcRenderer.invoke('adb:screenrecord:status', { deviceId }),
  recordingSessionsList: (args) => ipcRenderer.invoke('screenrecord:list', args),
  recordingRetry: (id) => ipcRenderer.invoke('screenrecord:retry', { id }),
  onRecordingState: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('screenrecord:state', listener);
    return () => ipcRenderer.off('screenrecord:state', listener);
  },
  deviceMediaList: (args) => ipcRenderer.invoke('device-media:list', args),
  deviceMediaAction: (args) => ipcRenderer.invoke('device-media:action', args),
  deviceShortcutsCheck: (args) => ipcRenderer.invoke('device-shortcuts:check', args),
  onDeviceMediaChanged: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('device-media:changed', listener);
    return () => ipcRenderer.off('device-media:changed', listener);
  },
  adbReboot: (deviceId, binding) => ipcRenderer.invoke('adb:reboot', { deviceId, binding }),
  adbRebootLoader: (deviceId, binding) => ipcRenderer.invoke('adb:rebootLoader', { deviceId, binding }),
  adbUnlock: (deviceId, binding) => ipcRenderer.invoke('adb:unlock', { deviceId, binding }),
  adbRoot: (deviceId) => ipcRenderer.invoke('adb:root', { deviceId }),
  adbRemount: (deviceId) => ipcRenderer.invoke('adb:remount', { deviceId }),
  adbConnect: (ipAddress, options) => options?.adbOnly === true ? ipcRenderer.invoke('adb:connect', ipAddress, { adbOnly: true, source: options.source }) : ipcRenderer.invoke('adb:connect', ipAddress),
  adbDisconnect: (deviceId, binding) => ipcRenderer.invoke('adb:disconnect', deviceId, binding),
  adbInstall: (deviceId, apkPath) => ipcRenderer.invoke('adb:install', { deviceId, apkPath }),
  adbPush: (deviceId, localPath, remotePath, binding) => ipcRenderer.invoke('adb:push', { deviceId, localPath, remotePath, ...(binding && { binding }) }),
  adbPull: (deviceId, remotePath, localPath) => ipcRenderer.invoke('adb:pull', { deviceId, remotePath, localPath }),
  adbShellLs: (deviceId, path) => ipcRenderer.invoke('adb:shellLs', { deviceId, path }),
  showOpenDialog: (options) => ipcRenderer.invoke('dialog:openFile', options),
  showSaveDialog: (options) => ipcRenderer.invoke('dialog:saveFile', options),
  getDroppedFilePath: (fileName) => ipcRenderer.invoke('dialog:getDroppedFilePath', fileName),
  onDroppedFile: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('drop:file', listener);
    return () => ipcRenderer.off('drop:file', listener);
  },
  onUpdate: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('update-status', listener);
    return () => ipcRenderer.off('update-status', listener);
  },
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  maximizeWindow: () => ipcRenderer.invoke('window:maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  saveCustomThemes: (customThemes) => ipcRenderer.invoke('themes:saveCustomThemes', customThemes),
  loadCustomThemes: () => ipcRenderer.invoke('themes:loadCustomThemes'),
  loadAllSettings: () => ipcRenderer.invoke('settings:loadAll'),
  migrationExport: (args) => ipcRenderer.invoke('migration:export', args),
  migrationPreview: (args) => ipcRenderer.invoke('migration:preview', args),
  migrationImport: (args) => ipcRenderer.invoke('migration:import', args),
  migrationBootstrap: () => ipcRenderer.invoke('migration:bootstrap'),
  migrationAcknowledge: (args) => ipcRenderer.invoke('migration:acknowledge', args),
  migrationRollback: (args) => ipcRenderer.invoke('migration:rollback', args),
  saveSettingsPatch: (patch) => ipcRenderer.invoke('settings:savePatch', patch),
  flushPathPreferences: patch => ipcRenderer.sendSync('settings:flushPathPreferences', patch),
  // 截图保存路径设置
  saveScreenshotPath: (path) => ipcRenderer.invoke('settings:saveScreenshotPath', path),
  loadScreenshotPath: () => ipcRenderer.invoke('settings:loadScreenshotPath'),
  saveScreenRecordPath: (path) => ipcRenderer.invoke('settings:saveScreenRecordPath', path),
  loadScreenRecordPath: () => ipcRenderer.invoke('settings:loadScreenRecordPath'),
  // 巡检保存路径设置
  saveInspectionPath: (path) => ipcRenderer.invoke('settings:saveInspectionPath', path),
  loadInspectionPath: () => ipcRenderer.invoke('settings:loadInspectionPath'),
  savePerformancePath: (path) => ipcRenderer.invoke('settings:savePerformancePath', path),
  loadPerformancePath: () => ipcRenderer.invoke('settings:loadPerformancePath'),
  saveTaskCenterPath: (path) => ipcRenderer.invoke('settings:saveTaskCenterPath', path),
  loadTaskCenterPath: () => ipcRenderer.invoke('settings:loadTaskCenterPath'),
  saveQualityCenterPath: (path) => ipcRenderer.invoke('settings:saveQualityCenterPath', path),
  loadQualityCenterPath: () => ipcRenderer.invoke('settings:loadQualityCenterPath'),
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),
  getUserDataPath: () => ipcRenderer.invoke('app:getUserDataPath'),
  // 版本号统一管理：渲染进程获取应用版本
  getVersion: () => ipcRenderer.invoke('app:getVersion'),
  // 渲染进程主动查询是否需要显示更新说明（拉取模式）
  checkChangelog: () => ipcRenderer.invoke('app:checkChangelog'),
  // 更新说明弹窗：main 进程检测版本升级后主动推送
  onChangelogShow: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('changelog:show', listener);
    return () => ipcRenderer.off('changelog:show', listener);
  },
  // 自动更新 API
  configureAutoUpdates: enabled => ipcRenderer.invoke('updater:configure-auto', { enabled }),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  getUpdaterStatus: () => ipcRenderer.invoke('updater:status'),
  onUpdaterEvent: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('updater:event', handler);
    return () => ipcRenderer.removeListener('updater:event', handler);
  },
  openFolder: (path) => ipcRenderer.invoke('shell:openPath', path),
  ensureFolder: (path) => ipcRenderer.invoke('shell:ensureFolder', path),
  // 连接历史记录
  saveConnectionHistory: (entry) => ipcRenderer.invoke('history:save', entry),
  loadConnectionHistory: () => ipcRenderer.invoke('history:load'),
  removeConnectionHistory: entry => ipcRenderer.invoke('history:remove', entry),
  clearConnectionHistory: () => ipcRenderer.invoke('history:clear'),
  // 终端命令历史记录
  saveTerminalCommand: (command) => ipcRenderer.invoke('terminalHistory:save', command),
  loadTerminalHistory: (args) => ipcRenderer.invoke('terminalHistory:load', args),
  clearTerminalHistory: (args) => ipcRenderer.invoke('terminalHistory:clear', args),
  // Android Log Analyzer 集成
  adbListDevices: () => ipcRenderer.invoke('adb:listDevices'),
  adbStartLog: (args) => ipcRenderer.invoke('adb:startLog', args),
  adbStopLog: args => ipcRenderer.invoke('adb:stopLog', args),
  logOpenFile: input => {
    const kind = input?.kind;
    if (kind === 'drop') {
      const files = Array.from(input.files || []);
      if (!files.length || files.length > 64) return Promise.resolve({ok:false});
      return ipcRenderer.invoke('log:openFile', { kind, files: files.map(file => webUtils.getPathForFile(file)) });
    }
    return ipcRenderer.invoke('log:openFile', kind === 'directory' ? {kind} : undefined);
  },
  logIncidentForeground: args => ipcRenderer.invoke('logIncident:context', args),
  logIncidentOpenTrace: args => ipcRenderer.invoke('logIncident:open-trace', args),
  onLogIncidentTrace: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('logIncident:trace', listener);
    return () => ipcRenderer.off('logIncident:trace', listener);
  },
  logSourceQuery: args => ipcRenderer.invoke('logSources:query', args),
  logSourceCancel: () => ipcRenderer.invoke('logSources:cancel'),
  logSourcesMedia: args => ipcRenderer.invoke('logSources:media', args),
  onLogSourceTrace: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('logSources:trace', listener);
    return () => ipcRenderer.off('logSources:trace', listener);
  },
  onLogSourceStatus: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('logSources:status', listener);
    return () => ipcRenderer.off('logSources:status', listener);
  },
  logBridge: input => {
    if (input?.action === 'source') {
      if (!pendingLogSourceClick) return Promise.resolve({ ok: false });
      pendingLogSourceClick = false;
    }
    return ipcRenderer.invoke('logBridge:request', input);
  },
  onLogBridge: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('logBridge:open', listener);
    return () => ipcRenderer.off('logBridge:open', listener);
  },
  logCancelImport: args => ipcRenderer.invoke('log:cancelImport', args),
  logClearBoth: args => ipcRenderer.invoke('log:clearBoth', args),
  logOpenArchiveDirectory: () => ipcRenderer.invoke('log:openArchiveDirectory'),
  onLogImportState: callback => {
    const listener = safeListener(callback); ipcRenderer.on('log:import-state', listener);
    return () => ipcRenderer.off('log:import-state', listener);
  },
  onLogArchiveState: callback => {
    const listener = safeListener(callback); ipcRenderer.on('log:archive-state', listener);
    return () => ipcRenderer.off('log:archive-state', listener);
  },
  logClear: (args) => ipcRenderer.invoke('log:clear', args),
  logGetState: options => options?.metadataOnly === true
    ? ipcRenderer.invoke('log:getState', { metadataOnly: true }) : ipcRenderer.invoke('log:getState'),
  logIncidentContext: args => ipcRenderer.invoke('log:incidentContext', args),
  logIde: text => typeof text === 'string' && text.length <= 64 * 1024
    ? ipcRenderer.invoke('log:ide', text) : Promise.resolve({ ok: false }),
  onLogIde: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('log:ide', listener);
    return () => ipcRenderer.off('log:ide', listener);
  },
  onLogCaptureState: callback => {
    const listener = safeListener(callback); ipcRenderer.on('log:capture-state', listener);
    return () => ipcRenderer.off('log:capture-state', listener);
  },
  logFilterInMain: (args) => ipcRenderer.invoke('log:filterInMain', args),
  logExportToFile: (args) => ipcRenderer.invoke('log:exportToFile', args),
  onLogReset: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('log:reset', listener);
    return () => ipcRenderer.off('log:reset', listener);
  },
  onLogAppendBatch: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('log:appendBatch', listener);
    return () => ipcRenderer.off('log:appendBatch', listener);
  },
  mcpGetInfo: () => ipcRenderer.invoke('mcp:getInfo'),
  mcpOpenSettings: () => ipcRenderer.invoke('mcp:openSettings'),
  onMcpSettingsRequested: callback => {
    const listener = () => callback();
    ipcRenderer.on('mcp:settingsRequested',listener);
    return () => ipcRenderer.removeListener('mcp:settingsRequested',listener);
  },
  mcpStart: () => ipcRenderer.invoke('mcp:start'),
  mcpStop: () => ipcRenderer.invoke('mcp:stop'),
  logAnalyzerOpen: (context) => ipcRenderer.invoke('logAnalyzer:open', context),
  logAnalyzerApplyContext: context => ipcRenderer.invoke('logAnalyzer:applyContext', context),
  logAnalyzerGetContext: () => ipcRenderer.invoke('logAnalyzer:getContext'),
  logSessionSave: (payload) => ipcRenderer.invoke('logSession:save', payload),
  logSessionList: args => ipcRenderer.invoke('logSession:list', args),
  logSessionLoad: (args) => ipcRenderer.invoke('logSession:load', args),
  logSessionRename: (args) => ipcRenderer.invoke('logSession:rename', args),
  logSessionDelete: (args) => ipcRenderer.invoke('logSession:delete', args),
  logSessionCompare: args => ipcRenderer.invoke('logSession:compare', args),
  logSessionExport: args => ipcRenderer.invoke('logSession:export', args),
  logSessionExportPreview: args => ipcRenderer.invoke('logSession:exportPreview', args),
  logSessionCancel: args => ipcRenderer.invoke('logSession:cancel', args),
  logDocumentState: args => ipcRenderer.invoke('log:documentState', args),
  logCloseDecision: args => ipcRenderer.invoke('log:closeDecision', args),
  onLogCloseRequested: callback => {
    const listener = safeListener(callback); ipcRenderer.on('log:closeRequested', listener);
    return () => ipcRenderer.off('log:closeRequested', listener);
  },
  onLogCloseCancelled: callback => {
    const listener = safeListener(callback); ipcRenderer.on('log:closeCancelled', listener);
    return () => ipcRenderer.off('log:closeCancelled', listener);
  },
  onLogAnalyzerContext: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('logAnalyzer:context', listener);
    return () => ipcRenderer.off('logAnalyzer:context', listener);
  },
  logAnalyzerClose: () => ipcRenderer.invoke('logAnalyzer:close'),
  logAnalyzerIsAlive: () => ipcRenderer.invoke('logAnalyzer:isAlive'),
  // 推送远程路径历史记录
  savePushRemotePathHistory: (historyList) => ipcRenderer.invoke('settings:savePushRemotePathHistory', historyList),
  loadPushRemotePathHistory: () => ipcRenderer.invoke('settings:loadPushRemotePathHistory'),
  // AI 日志分析
  aiAnalyzeLog: (args) => ipcRenderer.invoke('ai:analyzeLog', args),
  aiWorkspaceSources: (args) => ipcRenderer.invoke('ai-workspace:sources', args),
  aiWorkspacePlan: args => ipcRenderer.invoke('ai-workspace:plan', args),
  aiWorkspaceCollect: args => ipcRenderer.invoke('ai-workspace:collect', args),
  aiWorkspaceMaterialPart: args => ipcRenderer.invoke('ai-workspace:materialPart', args),
  aiWorkspaceRefreshPreview: args => ipcRenderer.invoke('ai-workspace:refreshPreview', args),
  aiWorkspaceAnalyze: args => ipcRenderer.invoke('ai-workspace:analyze', args),
  aiWorkspaceGenerateTask: args => ipcRenderer.invoke('ai-workspace:generateTask', args),
  aiWorkspaceSaveTask: args => ipcRenderer.invoke('ai-workspace:saveTask', args),
  aiWorkspaceCancel: args => ipcRenderer.invoke('ai-workspace:cancel', args),
  aiWorkspaceClose: args => ipcRenderer.invoke('ai-workspace:close', args),
  aiWorkspaceHistoryList: () => ipcRenderer.invoke('ai-workspace:historyList', {}),
  aiWorkspaceResumeList: () => ipcRenderer.invoke('ai-workspace:resumeList', {}),
  aiWorkspaceResumeLoad: args => ipcRenderer.invoke('ai-workspace:resumeLoad', args),
  aiWorkspaceResumeDiscard: args => ipcRenderer.invoke('ai-workspace:resumeDiscard', args),
  aiWorkspaceKnowledgeImport: () => ipcRenderer.invoke('ai-workspace:knowledgeImport', {}),
  aiWorkspaceKnowledgeExport: args => ipcRenderer.invoke('ai-workspace:knowledgeExport', args),
  aiWorkspaceKnowledgeMatches: args => ipcRenderer.invoke('ai-workspace:knowledgeMatches', args),
  aiReviewList: () => ipcRenderer.invoke('ai-review:list'),
  aiReviewOpen: args => ipcRenderer.invoke('ai-review:open', args),
  aiReviewSave: args => ipcRenderer.invoke('ai-review:save', args),
  aiReviewRemove: args => ipcRenderer.invoke('ai-review:remove', args),
  aiReviewJump: args => ipcRenderer.invoke('ai-review:jump', args),
  aiReviewTake: () => ipcRenderer.invoke('ai-review:take'),
  onAiReviewAvailable: callback => {
    const listener = () => callback();
    ipcRenderer.on('ai-review:available', listener);
    return () => ipcRenderer.removeListener('ai-review:available', listener);
  },
  aiWorkspaceHistoryLoad: args => ipcRenderer.invoke('ai-workspace:historyLoad', args),
  aiWorkspaceHistorySave: args => ipcRenderer.invoke('ai-workspace:historySave', args),
  aiWorkspaceHistoryDelete: args => ipcRenderer.invoke('ai-workspace:historyDelete', args),
  aiWorkspaceReportText: args => ipcRenderer.invoke('ai-workspace:reportText', args),
  aiWorkspaceHistoryExport: args => ipcRenderer.invoke('ai-workspace:historyExport', args),
  aiWorkspaceComparisonPreview: args => ipcRenderer.invoke('ai-workspace:comparisonPreview', args),
  aiWorkspaceCasebookList: args => ipcRenderer.invoke('ai-workspace:casebookList', args),
  aiWorkspaceKnowledgeTeam: args => ipcRenderer.invoke('ai-workspace:knowledgeTeam', args),
  aiWorkspaceCasebookSave: args => ipcRenderer.invoke('ai-workspace:casebookSave', args),
  aiWorkspaceCasebookLoad: args => ipcRenderer.invoke('ai-workspace:casebookLoad', args),
  aiWorkspaceCasebookUpdate: args => ipcRenderer.invoke('ai-workspace:casebookUpdate', args),
  aiWorkspaceCasebookDelete: args => ipcRenderer.invoke('ai-workspace:casebookDelete', args),
  aiWorkspaceCasebookSimilar: args => ipcRenderer.invoke('ai-workspace:casebookSimilar', args),
  aiHandoffCreate: args => ipcRenderer.invoke('ai-handoff:create', args),
  aiHandoffGet: args => ipcRenderer.invoke('ai-handoff:get', args),
  aiHandoffList: () => ipcRenderer.invoke('ai-handoff:list'),
  aiHandoffRemove: args => ipcRenderer.invoke('ai-handoff:remove', args),
  aiHandoffClear: () => ipcRenderer.invoke('ai-handoff:clear'),
  worksetList: () => ipcRenderer.invoke('worksets:list'),
  worksetSave: args => ipcRenderer.invoke('worksets:save', args),
  worksetRemove: args => ipcRenderer.invoke('worksets:remove', args),
  worksetRecover: item => ipcRenderer.invoke('worksets:recover',item),
  worksetRemember: args => ipcRenderer.invoke('worksets:remember', args),
  testStationsList: () => ipcRenderer.invoke('workbench:test-stations:list'),
  testStationsSave: payload => ipcRenderer.invoke('workbench:test-stations:save', payload),
  testStationsRemove: id => ipcRenderer.invoke('workbench:test-stations:remove', { id }),
  onAiHandoffAvailable: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('ai-handoff:available', listener);
    return () => ipcRenderer.off('ai-handoff:available', listener);
  },
  onAiWorkspaceMaterialBudget: callback => {
    const listener = safeListener(callback); ipcRenderer.on('ai-workspace:materialBudget', listener);
    return () => ipcRenderer.off('ai-workspace:materialBudget', listener);
  },
  onAiWorkspaceStream: callback => {
    const listener = safeListener(callback); ipcRenderer.on('ai-workspace:stream', listener);
    return () => ipcRenderer.off('ai-workspace:stream', listener);
  },
  onAiWorkspaceProgress: callback => {
    const listener = safeListener(callback); ipcRenderer.on('ai-workspace:progress', listener);
    return () => ipcRenderer.off('ai-workspace:progress', listener);
  },
  aiOutboundSource: () => ipcRenderer.invoke('ai-outbound:source').then(projectAiSource),
  onAiOutboundSourceChanged: callback => {
    const listener = safeListener(status => callback(projectAiSource(status)));
    ipcRenderer.on('ai-outbound:sourceChanged', listener);
    return () => ipcRenderer.off('ai-outbound:sourceChanged', listener);
  },
  aiOutboundList: () => ipcRenderer.invoke('ai-outbound:list'),
  aiOutboundGet: args => ipcRenderer.invoke('ai-outbound:get', args),
  aiOutboundDecide: args => ipcRenderer.invoke('ai-outbound:decide', args),
  onAiOutboundChanged: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('ai-outbound:changed', listener);
    return () => ipcRenderer.off('ai-outbound:changed', listener);
  },
  aiStopAnalyze: () => ipcRenderer.invoke('ai:stopAnalyze'),
  aiClearConversation: () => ipcRenderer.invoke('ai:clearConversation'),
  aiGetContextUsage: () => ipcRenderer.invoke('ai:getContextUsage'),
  aiExportResult: (args) => ipcRenderer.invoke('ai:exportResult', args),
  onAiStreamStart: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('ai:streamStart', listener);
    return () => ipcRenderer.off('ai:streamStart', listener);
  },
  onAiStreamChunk: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('ai:streamChunk', listener);
    return () => ipcRenderer.off('ai:streamChunk', listener);
  },
  onAiStreamEnd: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('ai:streamEnd', listener);
    return () => ipcRenderer.off('ai:streamEnd', listener);
  },
  onAiStreamError: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('ai:streamError', listener);
    return () => ipcRenderer.off('ai:streamError', listener);
  },
  onAiMapReduceProgress: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('ai:mapReduceProgress', listener);
    return () => ipcRenderer.off('ai:mapReduceProgress', listener);
  },
  // AI 自动诊断：实时检测崩溃/ANR/OOM 并提示用户
  autoDiagnoseAnalyze: (args) => ipcRenderer.invoke('auto-diagnose:analyze', args),
  autoDiagnoseToggle: (enabled) => ipcRenderer.invoke('auto-diagnose:toggle', { enabled }),
  autoDiagnoseStatus: () => ipcRenderer.invoke('auto-diagnose:status'),
  autoDiagnoseClear: () => ipcRenderer.invoke('auto-diagnose:clear'),
  // 日志显示区域变更时重新扫描（搜索完成 / 返回原日志）
  autoDiagnoseRescan: (args) => ipcRenderer.invoke('auto-diagnose:rescan', args),
  // 日志诊断规则库
  autoDiagnoseRulesList: () => ipcRenderer.invoke('auto-diagnose:rules:list'),
  autoDiagnoseRulesSave: (args) => ipcRenderer.invoke('auto-diagnose:rules:save', args),
  autoDiagnoseRulesDelete: (args) => ipcRenderer.invoke('auto-diagnose:rules:delete', args),
  autoDiagnoseRulesReset: () => ipcRenderer.invoke('auto-diagnose:rules:reset'),
  autoDiagnoseRulesTest: (args) => ipcRenderer.invoke('auto-diagnose:rules:test', args),
  autoDiagnoseRulesExport: () => ipcRenderer.invoke('auto-diagnose:rules:export'),
  autoDiagnoseRulesImport: (args) => ipcRenderer.invoke('auto-diagnose:rules:import', args),
  onAutoDiagnose: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('auto-diagnose:detected', listener);
    return () => ipcRenderer.off('auto-diagnose:detected', listener);
  },
  // 扫描完成事件：渲染进程据此从"监控中"切换到"扫描完成（无异常）"状态
  onAutoDiagnoseScanComplete: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('auto-diagnose:scan-complete', listener);
    return () => ipcRenderer.off('auto-diagnose:scan-complete', listener);
  },
  onAutoDiagnoseIncomplete: callback => {
    const listener = safeListener(callback); ipcRenderer.on('auto-diagnose:incomplete', listener);
    return () => ipcRenderer.off('auto-diagnose:incomplete', listener);
  },
  // 智能日志搜索
  smartSearch: (args) => ipcRenderer.invoke('smart-search:search', args),
  smartSearchStop: () => ipcRenderer.invoke('smart-search:stop'),
  onSmartSearchStart: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('smart-search:start', listener);
    return () => ipcRenderer.off('smart-search:start', listener);
  },
  onSmartSearchProgress: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('smart-search:progress', listener);
    return () => ipcRenderer.off('smart-search:progress', listener);
  },
  onSmartSearchChunk: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('smart-search:chunk', listener);
    return () => ipcRenderer.off('smart-search:chunk', listener);
  },
  onSmartSearchComplete: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('smart-search:complete', listener);
    return () => ipcRenderer.off('smart-search:complete', listener);
  },
  // VIP 会员体系
  vipGetStatus: () => ipcRenderer.invoke('vip:getStatus'),
  vipGetMachineId: () => ipcRenderer.invoke('vip:getMachineId'),
  vipOpenSupport: () => ipcRenderer.invoke('vip:openSupport'),
  vipActivate: (token) => ipcRenderer.invoke('vip:activate', token),
  vipDeactivate: () => ipcRenderer.invoke('vip:deactivate'),
  onVipStatusChanged: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('vip:statusChanged', listener);
    return () => ipcRenderer.off('vip:statusChanged', listener);
  },
  // 会员激活记录、备注与复制历史
  vipGetActivationRecords: () => ipcRenderer.invoke('vip:getActivationRecords'),
  vipUpdateActivationRecordNote: (args) => ipcRenderer.invoke('vip:updateActivationRecordNote', args),
  vipAddCopyHistory: (args) => ipcRenderer.invoke('vip:addCopyHistory', args),
  vipClearCopyHistory: () => ipcRenderer.invoke('vip:clearCopyHistory'),
  // App 包管理增强
  packageList: (args) => ipcRenderer.invoke('package:list', args),
  packageDetail: (args) => ipcRenderer.invoke('package:detail', args),
  packagePermissions: (args) => ipcRenderer.invoke('package:permissions', args),
  packageExportApk: (args) => ipcRenderer.invoke('package:exportApk', args),
  packageSnapshot: (args) => ipcRenderer.invoke('package:snapshot', args),
  packageLaunch: (args) => ipcRenderer.invoke('package:launch', args),
  packageBatch: (args) => ipcRenderer.invoke('package:batch', args),
  packageUninstall: (args) => ipcRenderer.invoke('package:uninstall', args),
  packageClearData: (args) => ipcRenderer.invoke('package:clearData', args),
  packageForceStop: (args) => ipcRenderer.invoke('package:forceStop', args),
  packageSetEnabled: (args) => ipcRenderer.invoke('package:setEnabled', args),
  // 性能监控面板
  perfStart: (args) => ipcRenderer.invoke('perf:start', args),
  perfStop: (args) => ipcRenderer.invoke('perf:stop', args),
  perfSnapshot: (args) => ipcRenderer.invoke('perf:snapshot', args),
  perfHistory: (args) => ipcRenderer.invoke('perf:history', args),
  perfState: (args) => ipcRenderer.invoke('perf:state', args),
  perfTrace: args => ipcRenderer.invoke('perf:trace', args),
  perfExport: (args) => ipcRenderer.invoke('perf:export', args),
  perfReport: (args) => ipcRenderer.invoke('perf:report', args),
  perfReportState: (args) => ipcRenderer.invoke('perf:reportState', args),
  perfGetThresholds: () => ipcRenderer.invoke('perf:getThresholds'),
  perfSetThresholds: (args) => ipcRenderer.invoke('perf:setThresholds', args),
  onPerformanceUpdate: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('performance:update', listener);
    return () => ipcRenderer.off('performance:update', listener);
  },
  onPerfReportProgress: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('perf:reportProgress', listener);
    return () => ipcRenderer.off('perf:reportProgress', listener);
  },
  onPerfReportDone: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('perf:reportDone', listener);
    return () => ipcRenderer.off('perf:reportDone', listener);
  },
  // 设备巡检报告与证据包导出
  inspectionStart: (args) => ipcRenderer.invoke('inspection:start', args),
  inspectionCancel: () => ipcRenderer.invoke('inspection:cancel'),
  inspectionState: (args) => ipcRenderer.invoke('inspection:state', args),
  inspectionOpenFolder: (folderPath) => ipcRenderer.invoke('inspection:openFolder', folderPath),
  onInspectionProgress: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('inspection:progress', listener);
    return () => ipcRenderer.off('inspection:progress', listener);
  },
  onInspectionDone: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('inspection:done', listener);
    return () => ipcRenderer.off('inspection:done', listener);
  },
  // 一键问题排查向导
  troubleshootingStart: (args) => ipcRenderer.invoke('troubleshooting:start', args),
  troubleshootingCancel: () => ipcRenderer.invoke('troubleshooting:cancel'),
  troubleshootingState: () => ipcRenderer.invoke('troubleshooting:state'),
  troubleshootingChooseReport: () => ipcRenderer.invoke('troubleshooting:chooseReport'),
  troubleshootingGenerateSummary: (report) => ipcRenderer.invoke('troubleshooting:generateSummary', report),
  troubleshootingCancelSummary: (taskId) => ipcRenderer.invoke('troubleshooting:cancelSummary', taskId),
  troubleshootingOpenFolder: (folderPath) => ipcRenderer.invoke('troubleshooting:openFolder', folderPath),
  onTroubleshootingProgress: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('troubleshooting:progress', listener);
    return () => ipcRenderer.off('troubleshooting:progress', listener);
  },
  onTroubleshootingDone: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('troubleshooting:done', listener);
    return () => ipcRenderer.off('troubleshooting:done', listener);
  },
  // 任务中心：复现脚本、多设备批量任务和运行历史
  taskScriptsList: () => ipcRenderer.invoke('task-center:scripts:list'),
  taskScriptSave: (args) => ipcRenderer.invoke('task-center:scripts:save', args),
  taskScriptDelete: (args) => ipcRenderer.invoke('task-center:scripts:delete', args),
  taskStressImport: (args) => ipcRenderer.invoke('task-center:stress:import', args),
  taskStressExport: (args) => ipcRenderer.invoke('task-center:stress:export', args),
  taskStressExcel: taskId => ipcRenderer.invoke('task-center:stress:xlsx', {taskId}),
  taskStressCompare: (beforeId,afterId,firmwareOnly) => ipcRenderer.invoke('task-center:stress:compare', {beforeId,afterId,firmwareOnly:firmwareOnly===true}),
  taskStressUiSnapshot: (args) => ipcRenderer.invoke('task-center:stress:uiSnapshot', args),
  taskAiTargetSelect: args => ipcRenderer.invoke('task-center:ai-target:select', args),
  taskAiTargetsHandoff: args => ipcRenderer.invoke('task-center:ai-target:handoff', args),
  taskRerunPreview: args => ipcRenderer.invoke('task-center:rerun:preview', args),
  taskRoundReview: args => ipcRenderer.invoke('task-center:round:review', args),
  taskQualityReport: args => ipcRenderer.invoke('task-center:quality:report', args),
  taskQualityPortfolio: args => ipcRenderer.invoke('task-center:quality:portfolio', args),
  taskFirmwareBisect: args => ipcRenderer.invoke('task-center:quality:bisect', args),
  taskQualitySave: args => ipcRenderer.invoke('task-center:quality:save', args),
  taskQualityExport: reportRef => ipcRenderer.invoke('task-center:quality:export', {reportRef}),
  taskProtocolDraft: args => ipcRenderer.invoke('task-center:rerun:protocol-draft', args),
  taskRerunFailed: args => ipcRenderer.invoke('task-center:rerun:failed', args),
  taskStressRecordAction: (args) => ipcRenderer.invoke('task-center:stress:recordAction', args),
  taskRun: (args) => ipcRenderer.invoke('task-center:run', args),
  taskPreflight: args => ipcRenderer.invoke('task-center:preflight', args),
  taskRs232Connection: () => ipcRenderer.invoke('task-center:rs232-connection'),
  taskCancel: (args) => ipcRenderer.invoke('task-center:cancel', args),
  taskHistory: () => ipcRenderer.invoke('task-center:history'),
  taskHistoryDetail: taskId => ipcRenderer.invoke('task-center:history:detail', taskId),
  taskResultEvidence: request => ipcRenderer.invoke('task-center:result-evidence', request),
  taskPreparedDraft: () => ipcRenderer.invoke('task-center:prepared-draft'),
  taskHistoryClear: () => ipcRenderer.invoke('task-center:history:clear'),
  taskState: () => ipcRenderer.invoke('task-center:state'),
  stationQueueRead: () => ipcRenderer.invoke('station-queue:read'),
  stationQueueReserve: args => ipcRenderer.invoke('station-queue:reserve', args),
  stationQueueCancel: args => ipcRenderer.invoke('station-queue:cancel', args),
  stationQueueApprove: args => ipcRenderer.invoke('station-queue:approve', args),
  stationQueueReconcile: args => ipcRenderer.invoke('station-queue:reconcile', args),
  stationQueueDispatch: args => ipcRenderer.invoke('station-queue:dispatch', args),
  onStationQueueChanged: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('station-queue:changed',listener);
    return () => ipcRenderer.off('station-queue:changed',listener);
  },
  taskReviewSelection: id => ipcRenderer.send('task-center:review-selection',id),
  taskObserve: active => ipcRenderer.invoke('task-center:observe', active),
  taskActivityState: () => ipcRenderer.invoke('task-center:activity-state'),
  onTaskActivityUpdate: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('task-center:activity-update', listener);
    return () => ipcRenderer.off('task-center:activity-update', listener);
  },
  taskStepEvidence: input => ipcRenderer.invoke('task:step-evidence', input),
  onTaskCenterUpdate: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('task-center:update', listener);
    return () => ipcRenderer.off('task-center:update', listener);
  },
  // 报告/产物中心
  artifactsList: options => ipcRenderer.invoke('artifacts:list', options),
  artifactMeasureSizes: ({ token, ids }) => ipcRenderer.invoke('artifacts:measureSizes', { token, ids }),
  artifactOpenPath: (targetPath) => ipcRenderer.invoke('artifacts:openPath', targetPath),
  artifactsDelete: (args) => ipcRenderer.invoke('artifacts:delete', args),
  artifactExport: (id) => ipcRenderer.invoke('artifacts:export', { id }),
  artifactExportComparison: args => ipcRenderer.invoke('artifacts:exportComparison', args),
  artifactPreview: (args) => ipcRenderer.invoke('artifacts:preview', args),
  artifactOpenEvidencePackage: () => ipcRenderer.invoke('artifacts:openEvidencePackage'),
  artifactReadEvidencePackage: args => ipcRenderer.invoke('artifacts:readEvidencePackage', args),
  artifactCloseEvidencePackage: args => ipcRenderer.invoke('artifacts:closeEvidencePackage', args),
  artifactField: args => ipcRenderer.invoke('artifacts:field',args),
  // Quality center: regression baselines and difference reports
  regressionListBaselines: args => ipcRenderer.invoke('regression:listBaselines',args),
  regressionCancelBaselines: requestId => ipcRenderer.invoke('regression:cancelBaselines',requestId),
  regressionCaptureBaseline: (args) => ipcRenderer.invoke('regression:captureBaseline', args),
  regressionDeleteBaseline: (args) => ipcRenderer.invoke('regression:deleteBaseline', args),
  regressionRun: (args) => ipcRenderer.invoke('regression:run', args),
  acceptanceListSuites: () => ipcRenderer.invoke('acceptance:listSuites'),
  acceptanceRun: (args) => ipcRenderer.invoke('acceptance:run', args),
  deviceGuardStart: (args) => ipcRenderer.invoke('device-guard:start', args),
  deviceGuardStop: (args) => ipcRenderer.invoke('device-guard:stop', args),
  deviceGuardState: () => ipcRenderer.invoke('device-guard:state'),
  workbenchActivityList: () => ipcRenderer.invoke('workbench-activity:list'),
  workbenchActivityCancel: args => ipcRenderer.invoke('workbench-activity:cancel', args),
  workbenchActivityDismiss: args => ipcRenderer.invoke('workbench-activity:dismiss', args),
  onWorkbenchActivity: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('workbench:activity', listener);
    return () => ipcRenderer.off('workbench:activity', listener);
  },
  reproductionList: () => ipcRenderer.invoke('reproduction:list'),
  labControl: (action,payload) => ipcRenderer.invoke('lab:control',action,payload),
  engineeringAction: (action,payload) => ipcRenderer.invoke('engineering:action',action,payload),
  reproductionSources: () => ipcRenderer.invoke('reproduction:sources'),
  reproductionStart: args => ipcRenderer.invoke('reproduction:start', args),
  reproductionMark: args => ipcRenderer.invoke('reproduction:mark', args),
  reproductionStop: args => ipcRenderer.invoke('reproduction:stop', args),
  reproductionRetrySave: args => ipcRenderer.invoke('reproduction:retrySave', args),
  reproductionOpen: args => ipcRenderer.invoke('reproduction:open', args),
  reproductionRead: args => ipcRenderer.invoke('reproduction:read', args),
  reproductionReview: id => ipcRenderer.invoke('reproduction:review', {id}),
  reproductionAnalyze: args => ipcRenderer.invoke('reproduction:analyze', args),
  reproductionExport: args => ipcRenderer.invoke('reproduction:export', args),
  reproductionAutoState: () => ipcRenderer.invoke('reproduction:autoState'),
  reproductionAutoStart: args => ipcRenderer.invoke('reproduction:autoStart', args),
  reproductionAutoStop: () => ipcRenderer.invoke('reproduction:autoStop'),
  flightState: () => ipcRenderer.invoke('reproduction:flightState'),
  flightStart: args => ipcRenderer.invoke('reproduction:flightStart',args),
  flightStop: () => ipcRenderer.invoke('reproduction:flightStop'),
  flightDisplay: args => ipcRenderer.invoke('reproduction:flightDisplay',args),
  flightRead: id => ipcRenderer.invoke('reproduction:flightRead',{id}),
  flightExport: id => ipcRenderer.invoke('reproduction:flightExport',{id}),
  onReproductionUpdate: callback => {
    const listener = safeListener(callback);
    ipcRenderer.on('reproduction:update', listener);
    return () => ipcRenderer.off('reproduction:update', listener);
  },
  onDeviceGuardUpdate: (callback) => {
    const listener = safeListener(callback);
    ipcRenderer.on('device-guard:update', listener);
    return () => ipcRenderer.off('device-guard:update', listener);
  },
  // 设备连接与环境自检
  envCheckRun: (args) => ipcRenderer.invoke('env-check:run', args),
  envCheckRestartAdb: () => ipcRenderer.invoke('env-check:restartAdb')
});

// Observe only the occurrence, never error text, source paths, rejected values or user input.
if (typeof window !== 'undefined') {
  window.addEventListener('error', () => ipcRenderer.send('feedback:renderer-error'));
  window.addEventListener('unhandledrejection', () => ipcRenderer.send('feedback:renderer-error'));
}
