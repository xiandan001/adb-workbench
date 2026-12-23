const { tr, getLocale, withLocale } = require('./localization.cjs');
const acceptanceLogs = require('./task-acceptance-window.cjs');
// Task center: replay scripts, multi-device task queue, and execution history.
const { writeRunManifest, createRunComparisonIdentity, deviceComparisonIdentity } = require('./task-run-manifest.cjs');
const stressCheckpoint = require('./task-stress-checkpoint.cjs');
const roundActions = require('./task-round-actions.cjs');
const { normalizeStressLoop } = require('./task-stress-loop.cjs');
const { createTaskTargetRegistry, materializeAiSteps } = require('./task-ai-targets.cjs');
const { captureRunSnapshot, createTaskRerunService } = require('./task-rerun.cjs');
const rs232RunReviews = require('./task-rs232-run-review.cjs').createRs232RunReviews();
const { confirmSingleRs232Commands } = require('./task-rs232-single-confirm.cjs');
const { normalizeTaskOrigin, runEvidence } = require('./task-run-provenance.cjs');
const { createTaskAiBridge, normalizeSummary } = require('./task-ai-summary-bridge.cjs');
const { validTaskStepReference, readTaskStepEvidence, taskStepLogIdentity, taskEvidenceFileStem, escapeTaskTableCell } = require('./task-step-evidence.cjs');

const { app } = require('electron');
const { Worker } = require('worker_threads');
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ctx = require('./app-context.cjs');
const vip = require('./vip.cjs');
const { canUseMembershipFeature } = require('./membership-entitlements.cjs');
const inspection = require('./inspection.cjs');
const performanceMonitor = require('./performance-monitor.cjs');
const aiAnalyze = require('./ai-analyze.cjs');
const { getAdbCommand, runAdb: runRuntimeAdb } = require('./adb-runtime.cjs');
const { isHarmonyDevice, devicePlatform, deviceTarget } = require('./device-platform.cjs');
const { resolveDeviceRef } = require('./device-registry.cjs');
const { getHdcCommand } = require('./hdc-runtime.cjs');
const { assertTaskPlatform, taskPlatform, sameTaskPlatform } = require('./task-platform.cjs');
const { captureHarmonyLayout, normalizeHarmonyCoordinate, normalizeHarmonyDuration, normalizeHarmonyPoints } = require('./harmony-task-ui.cjs');
const { evaluateHarmonyThresholds } = require('./harmony-quality-data.cjs');
const { withHarmonyTask, findHarmonyNode, executeHarmonyCoreStep, readHarmonyIdentity, preflightHarmonyInputs } = require('./harmony-task-execution.cjs');

const SCRIPTS_FILE = 'task-center-scripts.json';
const SETTINGS_FILE = 'settings.json';
const ARTIFACT_DIR = 'task-center-artifacts';
const checkpointRoot = () => path.join(app.getPath('userData'), stressCheckpoint.ROOT);
function recoverStress(excluded, onlyId) {
  return stressCheckpoint.recover(checkpointRoot(), excluded, onlyId, [resolveTaskArtifactBaseDir(''), path.join(app.getPath('userData'), ARTIFACT_DIR)]);
}
function retireStressCheckpoint(record) {
  if (record.mode === 'stress') stressCheckpoint.acknowledge(checkpointRoot(), record.id,
    record.interrupted === true && record.artifactDir === path.join(checkpointRoot(), record.id));
}
const DEFAULT_TIMEOUT_MS = 30000;
const LONG_TIMEOUT_MS = 120000;
const MAX_HISTORY = 100;
const MAX_OUTPUT_CHARS = 12000;
const MAX_SCREENSHOT_BYTES = 20 * 1024 * 1024;
const MAX_STRESS_ROUNDS = 1000;
const MAX_STRESS_STEP_RECORDS = 600;
const DEVICE_TEMP_SCREEN = '/sdcard/task-center-screen.png';
const STRESS_REPORT_FILE = 'stress-report.md';
const STRESS_RESULT_FILE = 'stress-result.json';

const activeTasks = new Map();
const taskAiBridge = createTaskAiBridge({ generate: options => aiAnalyze.generateAiSummary(options),
  isActive: id => activeTasks.has(id) && activeTasks.get(id).cancelled !== true });
const bridgeInspectionTasks = new Map();
let scriptsCache = null;
let historyCache = null;
let historyStore;
let historyRecoveryChecked = false;
let taskWorker = null;
let flightSink, flightToken='';
function setFlightSink(sink) {
  flightSink=sink;
  flightToken=sink?require('node:crypto').randomUUID():'';
  taskWorker?.postMessage({type:'flight:capture',token:flightToken});
}
function publishFlight(row,runId,protocolOnly) {
  try{flightSink?.(row,runId,protocolOnly);}catch{ /* Evidence must not affect a committed round. */ }
}
let taskWorkerFailed = false;
let workerBroadcastTimer = null;
const pendingTaskIds = new Set();
let stateRevision = 0;
let detailFrame = null, detailOwner = null, activityRevision = 0;
let agentSelection = null;
const activityRows = new Map();
const activityFields = ['id', 'scriptName', 'status', 'error', 'startedAt', 'createdAt', 'endedAt'];
const activityRow = task => Object.fromEntries(activityFields.map(key => [key, task[key]]));
const taskTargets = createTaskTargetRegistry();
const observedOwners = new WeakSet();
const ownerEpochs = new WeakMap();
const ownersConfirmingSerial = new WeakSet();
const inputControllers = new Map();
const taskLifetimes = new Map();
const taskSerialLeases = new Map();
const taskIpLeases = new Map();
const ipProtocol = require('./task-ip-control.cjs');

function ownsTaskWindow(event) {
  const window = ctx.getMainWindow?.();
  return window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
}
function watchTaskOwner(sender) {
  if (observedOwners.has(sender)) return;
  observedOwners.add(sender);
  const clear = () => {
    if (detailOwner === sender) { detailFrame = null; detailOwner = null; }
    if (agentSelection?.owner === sender) agentSelection = null;
    ownerEpochs.set(sender, (ownerEpochs.get(sender) || 0) + 1);
    taskTargets.clearOwner(sender.id); reruns.clearOwner(sender.id); rs232RunReviews.clearOwner(sender.id);
  };
  sender.once?.('destroyed', clear);
  sender.on?.('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (!inPlace && mainFrame) clear(); });
}
async function onlineTaskDevices() {
  return require('./device-discovery.cjs').listDevices();
}
async function indexedTaskRun(taskId, forEvidence = false) {
  if (typeof taskId !== 'string' || !/^[\w.-]{1,180}$/.test(taskId)) throw new Error(tr('运行记录无效。'));
  const current = activeTasks.get(taskId);
  if (current) return publicTask(current);
  const saved = readTaskRecord(taskId);
  const record = forEvidence ? saved : desktopTaskRecord(saved);
  if (!record) throw new Error(tr('运行记录不存在或已移除。'));
  if (forEvidence) return record;
  if (!record.runResultPath || !record.artifactDir || path.basename(record.runResultPath) !== 'run-result.json'
    || path.resolve(path.dirname(record.runResultPath)) !== path.resolve(record.artifactDir)) return { ...record, rerunSnapshot: undefined };
  try {
    const stat = await fs.promises.lstat(record.runResultPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) return { ...record, rerunSnapshot: undefined };
    const raw = await fs.promises.readFile(record.runResultPath, 'utf8');
    const manifest = JSON.parse(raw);
    if (manifest.id !== record.id || manifest.scriptHash !== record.scriptHash) return { ...record, rerunSnapshot: undefined };
    return { ...record, rerunSnapshot: manifest.rerunSnapshot };
  } catch { return { ...record, rerunSnapshot: undefined }; }
}
async function verifyRerunDevices(record, deviceIds) {
  const commands = { roSerialno: ['getprop', 'ro.serialno'], roBootSerialno: ['getprop', 'ro.boot.serialno'],
    androidId: ['settings', 'get', 'secure', 'android_id'], wifiMac: ['cat', '/sys/class/net/wlan0/address'] };
  for (const deviceId of deviceIds) {
    if (!sameTaskPlatform(record, deviceId)) return false;
    const expected = record.deviceRuns.find(run => run.deviceId === deviceId)?.comparisonIdentity || {};
    if (isHarmonyDevice(deviceId)) {
      const actual = deviceComparisonIdentity(await readHarmonyIdentity(createRecorderTask(null, deviceId), deviceId));
      if (expected.transport !== 'hdc' || !expected.harmonyUdid || expected.harmonyUdid !== actual.harmonyUdid) return false;
      continue;
    }
    const keys = Object.keys(commands).filter(key => typeof expected[key] === 'string');
    if (!keys.length) return false;
    const actual = {};
    for (const key of keys) {
      const result = await runRuntimeAdb(['-s', deviceId, 'shell', ...commands[key]], { timeoutMs: 5000, maxBuffer: 4096 });
      if (result.ok) actual[key] = String(result.stdout || '').trim();
    }
    const hashed = deviceComparisonIdentity(actual);
    if (!keys.some(key => hashed[key] === expected[key]) || keys.some(key => hashed[key] && hashed[key] !== expected[key])) return false;
  }
  return true;
}
const reruns = createTaskRerunService({ getRun: indexedTaskRun, getOnlineDevices: onlineTaskDevices, verifyDevices: verifyRerunDevices,
  confirm: async (preview, deviceIds) => {
    const answer = await require('./app-message-dialog.cjs').ask({ type: 'warning', title: tr('确认复跑失败设备'), message: preview.scriptName,
      detail: tr('将对所选 {0} 台失败设备从第一步完整运行原脚本，不会从失败步骤盲目续跑。原运行记录保持不变。', { 0: deviceIds.length }) + '\n' + deviceIds.join('\n'),
      buttons: [tr('取消'), tr('确认复跑')], defaultId: 0, cancelId: 0, noLink: true });
    return answer.response === 1;
  },
  startRun: (script, deviceIds, options, trusted, sender) => runInlineScript(script, deviceIds, sender, options, trusted),
});

const DEFAULT_SCRIPT = {
  id: 'default-smoke-test',
  name: '基础复现脚本',
  description: '采集设备型号、截图和一次性能快照，用于快速验证设备链路。',
  continueOnError: true,
  steps: [
    { id: 'model', type: 'shell', label: '读取设备型号', command: 'getprop ro.product.model', timeoutMs: 15000 },
    { id: 'screenshot', type: 'screenshot', label: '保存当前截图', timeoutMs: 30000 },
    { id: 'perf', type: 'perfSnapshot', label: '采集性能快照', timeoutMs: 30000 }
  ],
  createdAt: 'builtin',
  updatedAt: 'builtin'
};

async function stressRecord(id) {
  if (typeof id !== 'string' || !/^task-\d+-[a-f\d]{1,32}$/i.test(id) || activeTasks.has(id)) throw Error(tr('运行记录无效。'));
  const saved = readTaskRecord(id);
  if (saved?.mode !== 'stress' || !saved.stressSummary || !Array.isArray(saved.deviceRuns)) throw Error(tr('运行记录无效。'));
  return saved;
}

async function compareStress({beforeId,afterId,firmwareOnly}) {
  const before=await stressRecord(beforeId), after=await stressRecord(afterId);
  return require('./task-stress-review.cjs').compare(checkpointRoot(),before,after,{firmwareOnly:firmwareOnly===true});
}

function register(ipcMain) {
  let exporting=false;
  let quality;
  const qualityService=()=>quality ||= require('./quality-trends-service.cjs').createQualityService({
    directory:app.getPath('userData'),root:checkpointRoot(),runProductTrial,
    saveDialog:()=>require('electron').dialog.showSaveDialog(ctx.getMainWindow(),{
      title:tr('导出质量趋势'),defaultPath:path.join(app.getPath('downloads'),'quality-trends.xlsx'),
      filters:[{name:'Excel',extensions:['xlsx']}],properties:['showOverwriteConfirmation']
    })
  });
  ipcMain.handle('task-center:stress:xlsx', async (event, args) => {
    if (!ownsTaskWindow(event) || exporting) return {ok:false,error:tr('请在应用主窗口操作任务。')};
    exporting=true;
    try {
      const record=await stressRecord(args?.taskId);
      const choice=await require('electron').dialog.showSaveDialog(ctx.getMainWindow(),{
        title:tr('导出压测明细（含原始报文）'),defaultPath:path.join(app.getPath('downloads'),record.id+'.xlsx'),
        filters:[{name:'Excel',extensions:['xlsx']}],properties:['showOverwriteConfirmation']
      });
      if (choice.canceled || !choice.filePath || !ownsTaskWindow(event)) return {ok:true,cancelled:true};
      const value=await require('./task-stress-export.cjs').exportStress(checkpointRoot(),record,choice.filePath);
      return ownsTaskWindow(event) ? {ok:true,...value,path:choice.filePath} : {ok:false};
    } catch { return {ok:false,error:tr('导出失败，请检查记录完整性、文件占用和保存位置。')}; }
    finally { exporting=false; }
  });
  ipcMain.handle('task-center:stress:compare', async (event, args) => {
    if (!ownsTaskWindow(event)) return {ok:false};
    try {
      const result=await compareStress(args);
      return ownsTaskWindow(event) ? {ok:true,result} : {ok:false};
    } catch { return {ok:false,error:tr('无法核对压测记录，请重新选择。')}; }
  });
  ipcMain.handle('task:step-evidence', async (event, input) => {
    const denied = () => ({ ok: false, code: 'TASK_OWNER', error: tr('请在应用主窗口操作任务。') });
    if (!ownsTaskWindow(event)) return denied();
    if (!validTaskStepReference(input)) return { ok: false, code: 'TASK_STEP_REFERENCE' };
    const current = activeTasks.get(input.taskId);
    const record = current ? publicTask(current) : desktopTaskRecord(readTaskRecord(input.taskId));
    const evidence = await readTaskStepEvidence(record, input);
    return ownsTaskWindow(event) ? { ok: true, ...evidence } : denied();
  });
  for (const [channel, action] of Object.entries({
    preflight: async (args, sender) => {
      const preflight = await inspectInlineTaskRun(args);
      if (preflight.ok && preflight.rs232Commands?.some(command => command.requiresConfirmation)) {
        preflight.rs232ReviewId = rs232RunReviews.issue({ ownerId: sender.id, fingerprint: preflight.fingerprint,
          stepIds: preflight.rs232Commands.filter(command => command.requiresConfirmation).map(command => command.stepId) });
      }
      return { preflight };
    },
    'rs232-connection': () => ({ connection: require('./serial.cjs').protocolTaskConnection() }),
    'ai-target:select': async (args, sender) => ({ target: taskTargets.select(args, sender.id) }),
    'ai-target:handoff': async (args, sender) => {
      const selected = taskTargets.resolve(args?.tokens, sender.id);
      const publicTargets = selected.targets.map(({ id: _id, selector: _selector, ...target }) => target);
      return require('./ai-analysis-handoff.cjs').createInternal({ origin: 'task-targets', deviceId: selected.deviceId,
        title: tr('已选择的真实界面控件'), question: tr('请根据这些已选择控件生成可核对的测试草案。'),
        text: selected.targets.map(target => `${target.id}: ${target.label}`).join('\n'), taskTargets: publicTargets });
    },
    'round:review': async args => {
      const record = await indexedTaskRun(args.taskId,true);
      return { review:await roundActions.navigate(record,roundActions.archiveFor(checkpointRoot(),record,stressCheckpoint),args) };
    },
    'quality:report': (args,sender)=>qualityService().report(args,sender),
    'quality:portfolio': (args,sender)=>qualityService().portfolio(args,sender),
    'quality:bisect': (args,sender)=>qualityService().bisect(args,sender),
    'quality:save': args=>qualityService().save(args),
    'quality:export': (args,sender)=>qualityService().exportReport(args,sender),
    'rerun:protocol-draft': async args => {
      const record = await indexedTaskRun(args.taskId);
      const saved = await indexedTaskRun(args.taskId,true);
      const draft = await roundActions.protocolDraft(record,roundActions.archiveFor(checkpointRoot(),saved,stressCheckpoint),args);
      // Keep source-device restrictions on AI-bound scripts; a new ID cannot inherit them implicitly.
      if (saved.aiTargetDeviceId && !ipProtocol.protocolOnly(draft.steps)) throw new Error(tr('此 AI 控件任务仅适用于来源设备 {0}；请选回原设备，或在新设备重新读取并选择控件。',{0:saved.aiTargetDeviceId}));
      return { script:normalizeScript({ ...draft, id:'script-' + crypto.randomUUID() }) };
    },
    'rerun:preview': async (args, sender) => ({ preview: await reruns.preview(args, sender.id) }),
    'rerun:failed': (args, sender) => reruns.run(args, sender),
  })) ipcMain.handle(`task-center:${channel}`, async (event, args) => {
    if (!ownsTaskWindow(event)) return { ok: false, code: 'TASK_OWNER', error: tr('请在应用主窗口操作任务。') };
    watchTaskOwner(event.sender);
    try { return { ok: true, ...await action(args || {}, event.sender) }; }
    catch (error) { return { ok: false, code: error.code || 'TASK_OPERATION', error: error.message }; }
  });
  ipcMain.handle('task-center:scripts:list', async () => {
    return { ok: true, scripts: readScripts() };
  });

  ipcMain.handle('task-center:scripts:save', async (event, args) => {
    try {
      const script = normalizeScript(args?.script);
      const scripts = readScripts();
      const now = new Date().toISOString();
      const existing = scripts.find(item => item.id === script.id);
      const nextScript = {
        ...script,
        ...(existing?.analysisOrigin ? { analysisOrigin: normalizeTaskOrigin(existing.analysisOrigin) } : {}),
        ...(existing?.aiTargetDeviceId ? { aiTargetDeviceId: existing.aiTargetDeviceId } : {}),
        createdAt: existing?.createdAt || now,
        updatedAt: now
      };
      const next = existing
        ? scripts.map(item => item.id === nextScript.id ? nextScript : item)
        : [nextScript, ...scripts];
      writeScripts(next);
      return { ok: true, script: nextScript, scripts: next };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('task-center:scripts:delete', async (event, args) => {
    const id = String(args?.id || '').trim();
    if (!id) return { ok: false, error: 'script_id_required' };
    const next = readScripts().filter(item => item.id !== id);
    writeScripts(next);
    return { ok: true, scripts: next };
  });

  ipcMain.handle('task-center:stress:import', async (event, args) => {
    try {
      const script = importStressScript(args?.filePath, args?.scriptArgs);
      const scripts = readScripts();
      const now = new Date().toISOString();
      const nextScript = {
        ...script,
        id: `stress-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        createdAt: now,
        updatedAt: now
      };
      const next = [nextScript, ...scripts];
      writeScripts(next);
      return { ok: true, script: nextScript, scripts: next };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('task-center:stress:export', async (event, args) => {
    try {
      const filePath = String(args?.filePath || '').trim();
      if (!filePath) return { ok: false, error: 'file_required' };
      const script = normalizeScript({ ...(args?.script || {}), mode: 'stress' });
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      await fs.promises.writeFile(filePath, JSON.stringify(toStressExportScript(script), null, 2), 'utf8');
      return { ok: true, filePath };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('task-center:stress:uiSnapshot', async (event, args) => {
    try {
      const deviceId = normalizeDeviceId(args?.deviceId);
      if (!deviceId) return { ok: false, error: 'device_required' };
      const snapshot = await captureUiSnapshot(createRecorderTask(event.sender, deviceId), deviceId, args?.timeoutMs || DEFAULT_TIMEOUT_MS);
      if (snapshot.error) return { ok: false, error: snapshot.error, nodes: snapshot.nodes || [] };
      if (ownsTaskWindow(event)) { watchTaskOwner(event.sender); return { ok: true, ...taskTargets.remember(snapshot, deviceId, event.sender.id) }; }
      return { ok: true, ...snapshot };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('task-center:stress:recordAction', async (event, args) => {
    try {
      if (!ownsTaskWindow(event)) return { ok:false,error:tr('请在应用主窗口操作任务。') };
      const deviceId = normalizeDeviceId(args?.deviceId);
      if (!deviceId) return { ok: false, error: 'device_required' };
      if (!args.binding || args.binding.id!==deviceId) return { ok:false,error:tr('设备连接已变化，请重新核对目标后重试。') };
      resolveDeviceRef(deviceId,{deviceRef:args.binding,requireBinding:true});
      const result = await recordStressAction(createRecorderTask(event.sender, deviceId), deviceId, args || {});
      return { ok: result.ok, ...result };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('task-center:run', async (event, args) => {
    if ((args?.serialSessionId || args?.preflightFingerprint || args?.stationId) && !ownsTaskWindow(event)) return { ok: false, code: 'TASK_OWNER', error: tr('请在应用主窗口操作任务。') };
    return runInlineScript(args?.script, args?.deviceIds, event.sender, args || {});
  });

  ipcMain.handle('task-center:cancel', async (event, args) => {
    const taskId = String(args?.taskId || '').trim();
    const task = activeTasks.get(taskId);
    if (!task) return { ok: false, error: 'task_not_found' };
    task.cancelled = true;
    inputControllers.get(taskId)?.abort();
    task.status = 'cancelled';
    cancelBridgeInspectionTasks(taskId);
    postTaskWorker({ action: 'cancel', taskId });
    killCurrentProcess(task);
    broadcastTask(task);
    return { ok: true, task: publicTask(task) };
  });

  ipcMain.handle('task-center:history', async () => {
    return { ok: true, history: readHistory().map(desktopTaskRecord) };
  });
  ipcMain.handle('task-center:history:detail', (event, taskId) => {
    if (!ownsTaskWindow(event) || typeof taskId !== 'string' || !taskId || taskId.length > 200) return { ok: false };
    try {
      const task = desktopTaskRecord(readTaskRecord(taskId));
      return task && ownsTaskWindow(event) ? { ok: true, task } : { ok: false };
    } catch { return { ok: false }; }
  });

  ipcMain.handle('task-center:history:clear', async () => {
    writeHistory([]);
    broadcastState();
    return { ok: true, history: [] };
  });

  ipcMain.handle('task-center:state', () => taskStateSnapshot());
  ipcMain.on?.('task-center:review-selection',(event,id)=>{
    if (!ownsTaskWindow(event)) return;
    watchTaskOwner(event.sender);
    agentSelection = typeof id==='string' && /^task-\d+-[a-f\d]{1,32}$/i.test(id) && id.length<=128 ? {owner:event.sender,id} : null;
  });
  ipcMain.handle('task-center:activity-state', event => ownsTaskWindow(event) ? {
    ok: true, revision: activityRevision, activeTasks: Array.from(activeTasks.values(), row => activityRow(row.publicSnapshot || row)),
    history: readHistory().map(activityRow)
  } : { ok: false });
  ipcMain.handle('task-center:observe', (event, active) => {
    if (!ownsTaskWindow(event) || typeof active !== 'boolean') return { ok: false };
    watchTaskOwner(event.sender);
    detailFrame = active ? event.senderFrame : null;
    detailOwner = active ? event.sender : null;
    return active ? taskStateSnapshot() : { ok: true };
  });
}

let taskAdmission;
// A main-process-only admission guard. Renderer IPC has no trusted argument
// and cannot confer unattended execution by supplying a field on run options.
const labReservation = Symbol('lab-reservation');
async function runInlineScript(script, deviceIds, sender, args = {}, trusted = {}) {
  let admittedId;
  try {
    const automatic = trusted[labReservation];
    if (automatic && !automatic.current()) return {ok:false,code:'STATION_FORBIDDEN'};
    if (args.queueTaskId && (!args.stationId || !args.preflightFingerprint || !taskAdmission?.mayReview(args.queueTaskId,args.stationId))) return {ok:false,code:'TASK_PREFLIGHT_CHANGED'};
    const devices = normalizeDeviceIds(deviceIds);
    const rawScript = args?.scriptId ? readScripts().find(item => item.id === args.scriptId) : script;
    let nextScript = args?.scriptId ? rawScript : normalizeScript(rawScript);
    if (!nextScript) return { ok: false, error: 'script_not_found' };
    const serialHelper = require('./task-rs232.cjs');
    serialHelper.validateSerialPlan(rawScript);
    const serial = serialHelper.validateSerialPlan(nextScript);
    ipProtocol.validateIpPlan(rawScript);
    const ipCommands = ipProtocol.validateIpPlan(nextScript), protocolOnly = ipProtocol.protocolOnly(nextScript.steps);
    if (ipCommands.length && (!args.preflightFingerprint || (!automatic && !ownsTaskWindow({sender, senderFrame:sender?.mainFrame})))) return {ok:false, code:'TASK_PREFLIGHT_CHANGED'};
    if (!protocolOnly && devices.length === 0) return { ok: false, error: tr("请至少选择一台在线设备") };
    if ((serial.active || ipCommands.length) && (protocolOnly ? devices.length !== 0 : devices.length !== 1)) {
      return { ok: false, code: 'TASK_RS232_TARGETS', error: tr('含 RS232 的任务仅支持一个串口；混合任务可另选一台设备。') };
    }
    if (args.stationId && !args.preflightFingerprint) return { ok: false, code: 'TASK_PREFLIGHT_CHANGED' };
    if (serial.active && !args.preflightFingerprint) return { ok: false, code: 'TASK_RS232_PREFLIGHT', error: tr('请先核对并确认当前 RS232 串口及测试计划。') };
    const expected = args.preflightFingerprint ? await inspectInlineTaskRun({ ...args, script: rawScript, deviceIds: devices }) : null;
    if (expected && (!expected.ok || expected.fingerprint !== args.preflightFingerprint)) return { ok: false, code: 'TASK_PREFLIGHT_CHANGED', preflight: expected };
    if (automatic) {
      if (!automatic.current() || rawScript!==script) return {ok:false,code:'STALE_BINDING'};
      if (!require('./lab-task-policy.cjs').autoEligible(rawScript,expected)) return {ok:false,code:'MANUAL_REQUIRED'};
    }
    const reviewedWrites = (serial.commands || []).filter(command => command.requiresConfirmation);
    if (reviewedWrites.length && !rs232RunReviews.consume({ id: args.rs232ReviewId, ownerId: sender?.id,
      fingerprint: expected?.fingerprint, stepIds: reviewedWrites.map(command => command.stepId), confirmed: args.confirmedRs232StepIds })) {
      return { ok: false, code: 'TASK_RS232_CONFIRM_REQUIRED', preflight: expected,
        error: tr('请重新检查，并逐条确认本次运行中的 RS232 写入指令。') };
    }
    if (reviewedWrites.some(command => command.singleOnly && !command.receiveOnly)) {
      const reviewedFrame = sender?.mainFrame, reviewedOwnerEpoch = sender ? ownerEpochs.get(sender) : undefined;
      const confirmation = await confirmTaskSingleCommands(serial.commands, sender, args.serialSessionId);
      if (confirmation === 'cancelled') return { ok: false, code: 'TASK_RS232_SINGLE_CANCELLED', error: tr('已取消单次指令确认，任务未运行。') };
      if (confirmation !== 'confirmed') return { ok: false, code: 'TASK_PREFLIGHT_CHANGED' };
      const current = await inspectInlineTaskRun({ ...args, script: rawScript, deviceIds: devices });
      if (!current.ok || current.fingerprint !== expected.fingerprint || ownerEpochs.get(sender) !== reviewedOwnerEpoch ||
          !ownsTaskWindow({ sender, senderFrame: reviewedFrame })) {
        return { ok: false, code: 'TASK_PREFLIGHT_CHANGED', preflight: current };
      }
    }
    if (devices.length && devices.every(isHarmonyDevice) && nextScript.id === DEFAULT_SCRIPT.id && !nextScript.targetPlatform
      && createRunComparisonIdentity(nextScript).scriptHash === createRunComparisonIdentity(normalizeScript(DEFAULT_SCRIPT)).scriptHash) {
      nextScript = normalizeScript({ ...nextScript, id: 'default-harmony-smoke-test', targetPlatform: 'harmony',
        steps: [{ ...nextScript.steps[0], command: 'param get const.product.model' }, ...nextScript.steps.slice(1)] });
    }
    assertTaskPlatform(nextScript, devices);
    const deviceRefs = Object.fromEntries(devices.map(id => [id, resolveDeviceRef(id)]));
    if (automatic && expected.deviceGenerations.some(([id])=>taskTargetInUse(id))) return {ok:false,code:'RESOURCE_BUSY'};
    if (expected?.deviceGenerations?.some(([id, generation]) => deviceRefs[id]?.generation !== generation || taskTargetInUse(id))) {
      return { ok: false, code: 'TASK_PREFLIGHT_CHANGED' };
    }
    const savedScript = readScripts().find(item => item.id === nextScript.id);
    const aiTargetDeviceId = trusted.aiTargetDeviceId || savedScript?.aiTargetDeviceId || '';
    if (aiTargetDeviceId && (devices.length !== 1 || devices[0] !== aiTargetDeviceId)) return { ok: false, code: 'TASK_TARGET_DEVICE', error: tr('此 AI 控件任务仅适用于来源设备 {0}；请选回原设备，或在新设备重新读取并选择控件。', { 0: aiTargetDeviceId }) };
    const connection = serial.active ? require('./serial.cjs').protocolTaskConnection() : null;
    const ipTarget = expected?.ipTarget;
    if (automatic) {
      // Preflight may have yielded while discovering the device and checking
      // the station. Check the live port once more before consuming the lease.
      if (connection && (connection.status!=='connected' || connection.sessionId!==args.serialSessionId))
        return {ok:false, code:'STALE_BINDING'};
      const liveIp=ipTarget && require('./ip-control-ipc.cjs').protocolTaskTarget();
      if (ipTarget && ipProtocol.binding(liveIp)!==ipProtocol.binding(ipTarget))
        return {ok:false, code:'STALE_BINDING'};
      if (connection?.busy || liveIp?.busy) return {ok:false,code:'RESOURCE_BUSY'};
    }
    if (protocolOnly) nextScript = { ...nextScript, acceptance: { ...nextScript.acceptance, failOnCrash: false, failOnAnr: false },
      report: { ...nextScript.report, includePerformance: false, includeAiSummary: false } };
    const protocolLabel = [connection && `RS232 ${connection.path}`, ipTarget && `${ipTarget.mode} ${ipTarget.peerHost || ipTarget.host}:${ipTarget.peerPort || ipTarget.port}`].filter(Boolean).join(' / ');
    const task = createTask(nextScript, protocolOnly ? [protocolLabel] : devices, sender, args || {});
    task.verifiedStation = require('./task-run-manifest.cjs').verifiedStation(expected?.station,args.boardProof);
    if(task.verifiedStation){
      const grant=require('./lab-network.cjs').currentGrant();
      if(grant?.role==='executor' && grant.stations.includes(task.verifiedStation.stationId)){
        task.verifiedStation.labScope={organization:grant.organization,project:grant.project};
        // Preserve attribution even if input capture fails before the worker starts.
        task.comparison=createRunComparisonIdentity(task.script,task);
      }
    }
    task.deviceRefs = deviceRefs;
    task.adbPath = protocolOnly ? '' : getAdbCommand();
    task.hdcPath = devices.some(isHarmonyDevice) ? getHdcCommand() : '';
    task.analysisOrigin = normalizeTaskOrigin(trusted.analysisOrigin || savedScript?.analysisOrigin);
    task.aiTargetDeviceId = aiTargetDeviceId;
    task.parentTaskId = typeof trusted.parentTaskId === 'string' ? trusted.parentTaskId : '';
    if (taskAdmission) {
      const plan = require('./station-admission.cjs').taskPlan({check:expected,script:rawScript,connection,taskId:task.id,
        devices:devices.map(id=>({id,generation:deviceRefs[id]?.generation}))});
      if (automatic && !automatic.current()) return {ok:false,code:'STATION_FORBIDDEN'};
      const grant = taskAdmission.admit(plan,args.queueTaskId);
      if (!grant.ok) return {ok:false,code:grant.code,error:grant.blockedBy
        ? tr('资源正由 {0} 占用，请在工位队列中查看。',{0:grant.blockedBy}) : tr('预约未就绪或绑定已变化，请在工位队列中核对。')};
      if (grant.taskId) admittedId=task.id=grant.taskId;
    }
    if (serial.active) {
      const lease = require('./serial.cjs').reserveProtocolTask(args.serialSessionId, serial.commands);
      taskSerialLeases.set(task.id, lease);
      task.serialTarget = { path: connection.path, baudRate: connection.baudRate, serialOnly: protocolOnly };
    }
    if (ipCommands.length) {
      try { taskIpLeases.set(task.id, require('./ip-control-ipc.cjs').reserveProtocolTask(ipTarget, ipCommands)); }
      catch (failure) { releaseTaskSerial(task.id); throw failure; }
      task.ipTarget = {mode:ipTarget.mode, host:ipTarget.host, port:ipTarget.port, localPort:ipTarget.localPort,
        peerHost:ipTarget.peerHost, peerPort:ipTarget.peerPort, protocolOnly};
    }
    const controller = new AbortController(); inputControllers.set(task.id, controller); taskLifetimes.set(task.id, controller);
    try {
      require('./workbench-activity.cjs').begin({ id: task.id, kind: 'task', title: task.scriptName, deviceId: devices.length === 1 ? devices[0] : '',
        target: { page: 'tasks', id: task.id }, cancel: () => { task.cancelled = true; controller.abort(); cancelBridgeInspectionTasks(task.id); postTaskWorker({ action: 'cancel', taskId: task.id }); return { ok: true }; } });
    } catch (error) { inputControllers.delete(task.id); taskLifetimes.delete(task.id); releaseTaskSerial(task.id); throw error; }
    activeTasks.set(task.id, task);
    broadcastTask(task);
    require('./workbench-activity.cjs').update(task.id, { stage: tr('正在核验运行输入'), progress: null });
    try {
      for (const deviceId of devices.filter(isHarmonyDevice)) await preflightHarmonyInputs(task, deviceId, controller.signal);
      task.rerunSnapshot = trusted.rerunSnapshot || await captureRunSnapshot(task.script, task, { signal: controller.signal });
      if (expected && !task.cancelled) {
        const { taskInputFacts, taskInputSignature, inspectStationReview } = require('./task-preflight.cjs');
        const facts = await taskInputFacts(rawScript.steps);
        const currentStation = expected.station ? await inspectStationReview({ stationId: args.stationId,
          stationSerialConfirmation: args.stationSerialConfirmation, steps: rawScript.steps, deviceIds: devices }, stationReviewDependencies()) : null;
        const stationChanged = currentStation && (currentStation.issues.length || currentStation.station?.signature !== expected.station.signature);
        const targetChanged = expected.deviceGenerations.some(([id, generation]) => {
          const current = resolveDeviceRef(id, { allowOffline: true });
          return current.generation !== generation || current.status !== 'device' || taskTargetInUse(id, task.id);
        });
        if (expected.inputSignature !== taskInputSignature(facts) || targetChanged || stationChanged || (ipCommands.length && !taskIpLeases.get(task.id)?.isCurrent()) ||
          (serial.active && !taskSerialLeases.get(task.id)?.isCurrent())) {
          task.error = tr('目标、连接或文件已有变化，未开始运行。请重新检查。');
        }
      }
    }
    catch (error) { task.error = error.message; task.cancelled ||= error.code === 'CANCELLED'; }
    finally { inputControllers.delete(task.id); }
    if (admittedId && (!taskAdmission.current(admittedId) || (automatic && !automatic.valid()))) task.error=tr('预约未就绪或绑定已变化，请在工位队列中核对。');
    if (task.cancelled || task.error) {
      task.status = task.cancelled ? 'cancelled' : 'failed'; task.endedAt = new Date().toISOString();
      await finishWorkerTask(publicTask(task)); return { ok: true, task: publicTask(task) };
    }
    task.comparison = createRunComparisonIdentity(task.script, task);
    const started = startWorkerTask(task);
    if (!started.ok) {
      task.status = 'failed';
      task.error = started.error || tr("任务 Worker 启动失败");
      task.endedAt = new Date().toISOString();
      await finishWorkerTask(publicTask(task));
    }
    return { ok: true, task: publicTask(task) };
  } catch (error) {
    if (admittedId) taskAdmission.finish(admittedId,activeTasks.has(admittedId) ? null : 'failed');
    return { ok: false, error: error.message };
  }
}

async function confirmTaskSingleCommands(commands, sender, sessionId) {
  if (!sender || ownersConfirmingSerial.has(sender) || !ownsTaskWindow({ sender, senderFrame: sender.mainFrame })) return 'changed';
  watchTaskOwner(sender);
  const frame = sender.mainFrame, epoch = ownerEpochs.get(sender), started = Date.now();
  const serial = require('./serial.cjs');
  const connection = serial.protocolTaskConnection();
  const isCurrent = () => {
    if (Date.now() - started >= 5 * 60 * 1000 || ownerEpochs.get(sender) !== epoch || !ownsTaskWindow({ sender, senderFrame: frame })) return false;
    const current = serial.protocolTaskConnection();
    return current.status === 'connected' && current.sessionId === sessionId && current.path === connection.path &&
      current.baudRate === connection.baudRate && !current.busy;
  };
  ownersConfirmingSerial.add(sender);
  try { return await confirmSingleRs232Commands({ commands, connection, isCurrent, ask: require('./app-message-dialog.cjs').ask }); }
  finally { ownersConfirmingSerial.delete(sender); }
}

function taskTargetInUse(deviceId, excluding = '') {
  return [...activeTasks.values()].some(task => task.id !== excluding && ['running', 'queued'].includes(task.status) && task.deviceRuns?.some(run => run.deviceId === deviceId));
}

function stationReviewDependencies(queries = []) {
  const serial = require('./serial.cjs');
  return {
    getStation: async id => (await require('./test-stations.cjs').getStationStore().list()).find(item => item.id === id),
    getIpTarget: () => require('./ip-control-ipc.cjs').protocolTaskTarget(),
    getStationPorts: () => serial.listProtocolPorts(),
    getSerialConnection: () => ({ ...serial.protocolTaskConnection(queries), config: serial.snapshot?.('rs232')?.config }),
  };
}

const labDigests = new WeakMap();
const labDigest = script => crypto.createHash('sha256').update(JSON.stringify(script)).digest('hex');
function listLabScripts({includeHints=false}={}) {
  // Saved scripts are replaced on write. Cache only the digest; neither
  // commands nor device identifiers belong to the shared catalogue.
  return readScripts().filter(script=>typeof script?.id==='string' && /^[a-z0-9_.-]{1,128}$/i.test(script.id) &&
    typeof script.name==='string' && script.name.trim() && Array.isArray(script.steps) && script.steps.length &&
    script.steps.every(step=>step?.type && !/firmware|flash/i.test(step.type))).slice(0,256).map(script=>{
    if(!labDigests.has(script))labDigests.set(script,labDigest(script));
    return {scriptId:script.id,name:script.name.replace(/[\p{C}]/gu,' ').trim().slice(0,80),digest:labDigests.get(script),
      ...(includeHints&&{hint:require('./lab-task-policy.cjs').eligibilityHint(script)})};
  });
}

function getLabProgress(id) {
  const active=activeTasks.get(id);
  const task=active?.publicSnapshot || active;
  if(!task || !['queued','running'].includes(task.status))return null;
  const count=value=>Number.isSafeInteger(value)&&value>0?value:0;
  return {completed:count(task.completedSteps)+count(task.failedSteps)+count(task.unverifiedSteps)+count(task.cancelledSteps),total:count(task.totalSteps)};
}

async function inspectQueueDraft(request,localReservation=false) {
  const details=await inspectQueuePlan(request,localReservation);
  return details?.plan || null;
}

// Retest only an actual historical single-device check, with the same
// saved script, physical device, firmware and station. Never flash to fit.
async function runProductTrial(row,owner,active) {
  const record=await indexedTaskRun(row.taskId,true);
  const stationId=record.comparisonContext?.stationId;
  if(!active() || !stationId || stationId!==row.station || record.deviceRuns?.length!==1 ||
      record.mode!=='stress'||record.inputFileCount!==0||record.scriptId!==row.scriptId)return null;
  const info=await inspectQueuePlan({stationId,revision:record.comparisonContext.revision,scriptId:record.scriptId},false);
  if(!info?.plan.autoEligible || info.deviceIds.length!==1 || info.script.mode!=='stress' ||
    info.script.steps.some(step=>['rs232Query','ipControlQuery','externalScript','input'].includes(step.type)))return null;
  const id=info.deviceIds[0],source=record.deviceRuns[0];
  if(id!==source.deviceId || isHarmonyDevice(id)||source.displayBuild!==row.build)return null;
  const identity=createRunComparisonIdentity(info.script);
  if(identity.scriptHash!==record.scriptHash||identity.stressPolicyHash!==record.stressPolicyHash||
     !await verifyRerunDevices(record,[id]))return null;
  const deviceRef=resolveDeviceRef(id,{requireBinding:true});
  const proofs={roSerialno:['getprop','ro.serialno'],roBootSerialno:['getprop','ro.boot.serialno'],androidId:['settings','get','secure','android_id']};
  const field=Object.keys(proofs).find(key=>source.comparisonIdentity?.[key]);
  if(!field)return null;
  const serial=await runRuntimeAdb(['-s',id,'shell',...proofs[field]],{deviceRef,timeoutMs:5000,maxBuffer:4096});
  if(!serial.ok||deviceComparisonIdentity({[field]:String(serial.stdout).trim()})[field]!==source.comparisonIdentity[field])return null;
  const build=await runRuntimeAdb(['-s',id,'shell','getprop','ro.build.display.id'],{deviceRef,timeoutMs:5000,maxBuffer:4096});
  if(!build.ok||String(build.stdout).trim()!==source.displayBuild||!active()||
      readScripts().find(script=>script.id===row.scriptId)!==info.script)return null;
  resolveDeviceRef(id,{deviceRef,requireBinding:true});
  const result=await runInlineScript(info.script,[id],owner,{scriptId:row.scriptId,stationId,
    preflightFingerprint:info.check.fingerprint});
  return result?.ok&&!['failed','cancelled'].includes(result.task?.status)?{taskId:result.task?.id}:null;
}

async function inspectQueuePlan({stationId,revision,scriptId,scriptDigest,autoRun}, localReservation) {
  const {autoEligible,failureCode}=require('./lab-task-policy.cjs');
  const reject=(code='STALE_BINDING')=>{
    if(autoRun===true)throw Object.assign(Error(code),{code});
    return null;
  };
  const station=await stationReviewDependencies().getStation(stationId);
  if (!station || station.revision!==revision) return reject();
  const script=readScripts().find(item=>item.id===scriptId);
  if (!script) return reject();
  if ((autoRun===true || scriptDigest!==undefined) && (labDigest(script)!==scriptDigest ||
      !listLabScripts().some(s=>s.scriptId===scriptId && s.digest===scriptDigest))) return reject();
  const deviceIds=ipProtocol.protocolOnly(script.steps) ? [] : [station.deviceId];
  if (deviceIds.length && (!station.deviceId || script.aiTargetDeviceId && script.aiTargetDeviceId!==station.deviceId)) return reject();
  assertTaskPlatform(script,deviceIds);
  const hasSerial=script.steps.some(row=>row.type==='rs232Query');
  const connection=hasSerial ? require('./serial.cjs').protocolTaskConnection() : null;
  const check=await inspectInlineTaskRun({script,deviceIds,stationId,serialSessionId:connection?.sessionId},localReservation);
  if (!check?.ok) return reject(failureCode(check?.issues));
  if (check.station?.revision!==revision || scriptDigest!==undefined && readScripts().find(item=>item.id===scriptId)!==script) return reject();
  const plan=require('./station-admission.cjs').taskPlan({check,script,connection});
  return {script,deviceIds,check,connection,plan:{...plan,autoEligible:autoEligible(script,check)}};
}

// Called only by the local LAN scheduler. Resolve everything from the saved
// script and station, not from the remote order or the last visible window.
async function runLabReservation(job,isCurrent) {
  const failure=code=>({ok:false,code});
  const {failureCode}=require('./lab-task-policy.cjs');
  try {
    if(!taskAdmission || typeof isCurrent!=='function' || isCurrent()!==true || !job?.taskId ||
        !Number.isSafeInteger(job.fence) || job.fence<=0) return failure('STATION_FORBIDDEN');
    const {taskId,stationId,stationRevision,scriptId,scriptDigest}=job;
    const {permitted}=require('./lab-automation.cjs');
    const lab=require('./lab-network.cjs');
    const authorized=()=> {
      const live=lab.currentGrant();
      return permitted(live,scriptId,scriptDigest) && live.autoKey===job.autoKey && live.role==='executor' &&
        live.stations.includes(stationId) && live.organization===job.organization && live.project===job.project &&
        live.owner===job.owner;
    };
    if(!authorized())return failure('STATION_FORBIDDEN');
    const {script,deviceIds,check,connection,plan}=await inspectQueuePlan({
      stationId,revision:stationRevision,scriptId,scriptDigest,autoRun:true
    },false);
    if(isCurrent()!==true || !authorized())return failure('STATION_FORBIDDEN');
    if(require('./station-leases.cjs').binding(plan)!==job.binding)return failure('STALE_BINDING');
    if(!plan.autoEligible)return failure('MANUAL_REQUIRED');
    const valid=()=>authorized() && readScripts().find(item=>item.id===scriptId)===script && labDigest(script)===scriptDigest;
    const result=await runInlineScript(script,deviceIds,null,{
      scriptId,queueTaskId:taskId,stationId,serialSessionId:connection?.sessionId,preflightFingerprint:check.fingerprint
    },{[labReservation]:{current:()=>valid() && isCurrent()===true,valid}});
    if(result.ok)return {ok:true};
    return failure(failureCode(result.preflight?.issues?.length ? result.preflight.issues : [{code:result.code}]));
  }catch(error){
    return failure(failureCode([{code:error.code}]));
  }
}

function inspectInlineTaskRun(args, localReservation=false) {
  const script = args.scriptId ? readScripts().find(item => item.id === args.scriptId) : args.script;
  const queries = require('./task-rs232-readback.cjs').pendingCheckSteps(require('./task-rs232.cjs').serialPlan(script).queries);
  const dependencies=stationReviewDependencies(queries);
  return require('./task-preflight.cjs').inspectTaskRun({ script, deviceIds: normalizeDeviceIds(args.deviceIds), serialSessionId: args.serialSessionId,
    stationId: args.stationId, stationSerialConfirmation: args.stationSerialConfirmation }, {
    listDevices: onlineTaskDevices,
    isBusy: localReservation ? () => false : taskTargetInUse,
    ...dependencies,
    // A local reservation can wait for a busy port. Actual execution always
    // takes the strict preflight path and must re-confirm the live session.
    ...(localReservation && {
      getSerialConnection:()=>({...dependencies.getSerialConnection(),busy:false}),
      getIpTarget:()=>({...dependencies.getIpTarget(),busy:false}),
    }),
  });
}

function releaseTaskSerial(taskId) {
  taskIpLeases.get(taskId)?.release();
  taskIpLeases.delete(taskId);
  taskSerialLeases.get(taskId)?.release();
  taskSerialLeases.delete(taskId);
}

function startWorkerTask(task) {
  readHistory(); // Import old checkpoints before any new worker can write one.
  const worker = ensureTaskWorker();
  if (!worker) return { ok: false, error: 'worker_unavailable' };
  postTaskWorker({
    action: 'run',
    adbPath: getAdbCommand(),
    hdcPath: task.hdcPath || '',
    task: toWorkerTask(task)
  });
  return { ok: true };
}

function ensureTaskWorker() {
  if (taskWorker && !taskWorkerFailed) return taskWorker;
  taskWorkerFailed = false;
  try {
    taskWorker = new Worker(getTaskCenterWorkerPath(), {
      workerData: {
        flightCapture:flightToken,
        locale: getLocale(),
        checkpointRoot: checkpointRoot(),
        adbPath: getAdbCommand(),
        defaultArtifactBaseDir: resolveTaskArtifactBaseDir('')
      }
    });
  } catch (error) {
    taskWorker = null;
    taskWorkerFailed = true;
    return null;
  }
  taskWorker.on('message', handleTaskWorkerMessage);
  taskWorker.on('error', handleTaskWorkerFailure);
  taskWorker.on('exit', (code) => {
    const hadActiveTasks = activeTasks.size > 0;
    taskWorker = null;
    if (code !== 0 && hadActiveTasks) {
      handleTaskWorkerFailure(new Error(tr("任务 Worker 已退出：{0}", { 0: code })));
    }
  });
  return taskWorker;
}

function getTaskCenterWorkerPath() {
  const workerPath = path.join(__dirname, 'task-center-worker.cjs');
  if (!app.isPackaged) return workerPath;
  const unpackedPath = workerPath.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
  return fs.existsSync(unpackedPath) ? unpackedPath : workerPath;
}

function postTaskWorker(message) {
  try {
    const worker = message?.action === 'run' ? ensureTaskWorker() : taskWorker;
    worker?.postMessage({ adbPath: getAdbCommand(), ...message, locale: getLocale() });
  } catch (error) {
    handleTaskWorkerFailure(error);
  }
}

function handleTaskWorkerMessage(message) {
  if(message?.type==='flight:round'){
    if(flightToken && message.token===flightToken)publishFlight(message.row,message.runId,message.protocolOnly);
    return;
  }
  if (message?.type === 'package-inventory-invalidated') { require('./package-inventory.cjs').inventory.invalidate(message.deviceId); return; }
  if (message?.type === 'bridge:cancel' && message.action === 'aiSummary') { taskAiBridge.cancelRequest(message.id, message.taskId); return; }
  if (message?.type === 'progress' && message.task) {
    applyWorkerTaskUpdate(message.task);
    const currentLoop = message.task.deviceRuns?.find(run=>run.loopProgress && !run.loopProgress.finished)?.loopProgress;
    const turn = currentLoop?.path?.at(-1);
    require('./workbench-activity.cjs').update(message.task.id, { stage: tr('正在执行任务'),
      detail: turn ? (turn.count ? tr('第 {0}/{1} 轮',{0:turn.round,1:turn.count}) : tr('第 {0} 轮',{0:turn.round})) + ' · ' + currentLoop.label
        : tr('完成 {0}，失败 {1}', { 0: message.task.completedSteps || 0, 1: message.task.failedSteps || 0 }),
      progress: message.task.mode === 'replay' && message.task.totalSteps > 0 ? Math.min(100, (message.task.completedSteps || 0) / message.task.totalSteps * 100) : null });
    scheduleWorkerBroadcast(message.task.id);
    return;
  }
  if (message?.type === 'state') {
    for (const id of activeTasks.keys()) scheduleWorkerBroadcast(id);
    return;
  }
  if (message?.type === 'done' && message.task) {
    finishWorkerTask(message.task).catch(error => {
      console.error('Failed to finish task worker record:', error);
    });
    return;
  }
  if (message?.type === 'bridge:request') {
    const ownerWorker = taskWorker;
    withLocale(message.locale, () => handleTaskWorkerBridge(message, ownerWorker)).catch(error => {
      respondTaskWorkerBridge(message.id, false, null, error.message || 'bridge_failed', ownerWorker);
    });
    return;
  }
  if (message?.type === 'workerError') {
    handleTaskWorkerFailure(new Error(message.error || tr("任务 Worker 异常")));
  }
}

function applyWorkerTaskUpdate(snapshot) {
  const taskId = String(snapshot?.id || '').trim();
  if (!taskId) return null;
  const task = activeTasks.get(taskId);
  if (!task) {
    activeTasks.set(taskId, { publicSnapshot: sanitizePublicTask(snapshot) });
    return activeTasks.get(taskId);
  }
  task.publicSnapshot = sanitizePublicTask(snapshot);
  task.status = snapshot.status || task.status;
  task.error = snapshot.error || task.error;
  task.startedAt = snapshot.startedAt || task.startedAt;
  task.endedAt = snapshot.endedAt || task.endedAt;
  return task;
}

async function finishWorkerTask(snapshot) {
  const taskId = String(snapshot?.id || '').trim();
  if (!taskId) return;
  applyWorkerTaskUpdate(desktopTaskRecord(snapshot));
  const record = (snapshot.mode === 'stress' && !snapshot.runResultPath &&
    recoverStress(new Set(), taskId)[0]) || sanitizePublicTask(snapshot);
  releaseTaskSerial(taskId);
  ensureRunManifest(record);
  activeTasks.delete(taskId);
  cancelBridgeInspectionTasks(taskId);
  taskLifetimes.delete(taskId);
  const history = [record, ...readHistory().filter(item => item.id !== taskId)].slice(0, MAX_HISTORY);
  writeHistory(history);
  taskAdmission?.finish(taskId,record.status);
  require('./lab-network.cjs').onResult(record);
  retireStressCheckpoint(record);
  require('./workbench-activity.cjs').finish(taskId, { status: record.status === 'success' ? 'completed' : record.status === 'cancelled' ? 'cancelled' : 'failed', detail: record.error || record.scriptName });
  flushWorkerBroadcast();
  broadcastState(record);
}

function scheduleWorkerBroadcast(id) {
  pendingTaskIds.add(id);
  if (workerBroadcastTimer) return;
  workerBroadcastTimer = setTimeout(() => {
    workerBroadcastTimer = null;
    const updates = Array.from(pendingTaskIds, key => activeTasks.get(key)).filter(Boolean).map(task => task.publicSnapshot || publicTask(task));
    pendingTaskIds.clear();
    if (updates.length) publishTaskState({ upserts: updates });
  }, 250);
  workerBroadcastTimer.unref?.();
}

function flushWorkerBroadcast() {
  pendingTaskIds.clear();
  if (!workerBroadcastTimer) return;
  clearTimeout(workerBroadcastTimer);
  workerBroadcastTimer = null;
}

function handleTaskWorkerFailure(error) {
  taskWorkerFailed = true;
  if (taskWorker) {
    try { taskWorker.terminate(); } catch {}
    taskWorker = null;
  }
  const now = new Date().toISOString();
  const failedRecords = [];
  for (const [taskId, task] of activeTasks.entries()) {
    taskAdmission?.finish(taskId,null);
    releaseTaskSerial(taskId);
    const record = (task.script?.mode === 'stress' || task.publicSnapshot?.mode === 'stress' ? recoverStress(new Set(), taskId)[0] : null) || publicTask(task);
    if (record.status === 'running' || record.status === 'queued') {
      record.status = 'failed';
      record.error = error.message || tr("任务 Worker 异常");
      record.endedAt = now;
    }
    failedRecords.push(record);
    require('./workbench-activity.cjs').finish(record.id, { status: 'failed', detail: record.error });
    ensureRunManifest(record);
    cancelBridgeInspectionTasks(taskId);
    taskLifetimes.delete(taskId);
  }
  activeTasks.clear();
  if (failedRecords.length > 0) {
    const existing = readHistory();
    const next = [
      ...failedRecords,
      ...existing.filter(item => !failedRecords.some(record => record.id === item.id))
    ].slice(0, MAX_HISTORY);
    writeHistory(next);
    for (const record of failedRecords) {
      require('./lab-network.cjs').onResult(record);
      if (record.interrupted) retireStressCheckpoint(record);
    }
  }
  flushWorkerBroadcast();
  broadcastState();
}

async function handleTaskWorkerBridge(message, ownerWorker = taskWorker) {
  const action = String(message.action || '').trim();
  const payload = message.payload || {};
  let result;
  if (action === 'deviceBinding') {
    const task = activeTasks.get(payload.taskId);
    const bound = task?.deviceRefs?.[payload.deviceId];
    if (!bound || task.cancelled) throw new Error(tr('设备连接已变化，请重新核对目标后重试。'));
    const current = resolveDeviceRef(payload.deviceId, { deviceRef:bound, requireBinding:true });
    result = { generation:current.generation, transportId:current.transportId, serverSession:current.serverSession };
  } else if (action === 'perfSnapshot') {
    result = await bridgePerformanceSnapshot(payload);
  } else if (action === 'inspection') {
    result = await bridgeInspection(payload);
  } else if (action === 'aiSummary') {
    result = await bridgeAiSummary(payload, message.id);
  } else if (action === 'ipControlQuery') {
    const task = activeTasks.get(payload.taskId), step = task?.script.steps.find(s => ipProtocol.ipStep(s) && s.id === payload.stepId);
    if (!step || task.cancelled) result = { ok:false, stopRun:true, error:ipProtocol.changed().message };
    else result = await ipProtocol.runIpQuery(taskIpLeases.get(task.id), step, taskLifetimes.get(task.id)?.signal);
  } else if (action === 'rs232Query') {
    const task = activeTasks.get(payload.taskId), lease = taskSerialLeases.get(payload.taskId);
    const step = task?.script.steps.find(item => item.type === 'rs232Query' && item.id === payload.stepId);
    if (!lease || !step || task.cancelled) result = { ok: false, stopRun: true, error: tr('串口连接已变化，未继续发送。') };
    else if (step.rs232Readback) result = await require('./task-rs232-readback.cjs').runReadbackCase(lease, step, payload.caseIndex, taskLifetimes.get(task.id)?.signal);
    else result = await require('./task-rs232.cjs').runSerialQuery(lease, step, taskLifetimes.get(task.id)?.signal);
  } else {
    result = { ok: false, error: `unsupported_bridge_action:${action}` };
  }
  respondTaskWorkerBridge(message.id, true, result, '', ownerWorker);
}

function respondTaskWorkerBridge(id, ok, result, error, ownerWorker = taskWorker) {
  if (!id || !taskWorker || ownerWorker !== taskWorker) return;
  try {
    taskWorker.postMessage({ type: 'bridge:response', id, ok, result, error });
  } catch {}
}

async function bridgePerformanceSnapshot(payload) {
  const deviceId = normalizeDeviceId(payload?.deviceId);
  if (!deviceId) return { ok: false, error: 'device_required' };
  const status = await vip.getStatusAsync();
  try {
    const snapshot = await performanceMonitor.collectSnapshot(deviceId, canUseMembershipFeature(status, 'performance'), { timeoutMs: payload?.timeoutMs || 12000 });
    return { ok: true, snapshot };
  } catch (error) {
    return { ok: false, error: error.message || 'snapshot_failed' };
  }
}

async function bridgeInspection(payload) {
  const taskId = String(payload?.taskId || '').trim();
  const deviceId = normalizeDeviceId(payload?.deviceId);
  if (!taskId || !deviceId) return { ok: false, error: 'task_or_device_required' };
  const status = await vip.getStatusAsync();
  if (!canUseMembershipFeature(status, 'inspection')) {
    return { ok: false, error: tr("设备巡检为会员专属功能，请先开通会员"), code: 'vip_required' };
  }
  const bridgeTask = createBridgeInspectionTask(taskId, deviceId);
  addBridgeInspectionTask(taskId, bridgeTask);
  try {
    const step = payload?.step || {};
    const result = await inspection.runInspection(bridgeTask, {
      deviceId,
      deviceLabel: deviceId,
      includeBugreport: step.includeBugreport === true,
      includeAiSummary: step.includeAiSummary === true,
      outputBaseDir: payload?.outputBaseDir
    });
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error: error.message || 'inspection_failed' };
  } finally {
    removeBridgeInspectionTask(taskId, bridgeTask);
  }
}

async function bridgeAiSummary(payload, requestId) {
  try {
    const summary = await taskAiBridge.run(requestId, payload?.taskId, payload?.options || {});
    return { ok: true, summary };
  } catch (error) {
    return { ok: false, error: error.message || 'ai_summary_failed' };
  }
}

function createBridgeInspectionTask(parentTaskId, deviceId) {
  return {
    id: `${parentTaskId}-${sanitizeName(deviceId)}`,
    parentTaskId,
    deviceId,
    signal: taskLifetimes.get(parentTaskId)?.signal,
    sender: null,
    cancelled: false,
    currentProc: null
  };
}

function addBridgeInspectionTask(taskId, bridgeTask) {
  const tasks = bridgeInspectionTasks.get(taskId) || new Set();
  tasks.add(bridgeTask);
  bridgeInspectionTasks.set(taskId, tasks);
}

function removeBridgeInspectionTask(taskId, bridgeTask) {
  const tasks = bridgeInspectionTasks.get(taskId);
  if (!tasks) return;
  tasks.delete(bridgeTask);
  if (tasks.size === 0) bridgeInspectionTasks.delete(taskId);
}

function cancelBridgeInspectionTasks(taskId) {
  taskLifetimes.get(taskId)?.abort();
  taskAiBridge.cancelTask(taskId);
  const tasks = bridgeInspectionTasks.get(taskId);
  if (!tasks) return;
  for (const task of tasks) {
    task.cancelled = true;
    try { task.currentProc?.kill?.(); } catch {}
    task.currentProc = null;
  }
}

function toWorkerTask(task) {
  return JSON.parse(JSON.stringify({
    ...task,
    validateTargets: Object.keys(task.deviceRefs || {}).length > 0,
    sender: null,
    currentProc: null,
    publicSnapshot: undefined
  }));
}

function sanitizePublicTask(task) {
  return JSON.parse(JSON.stringify(task || {}));
}

// Review-only wire bytes live in authoritative history; ordinary UI/AI consumers
// keep their original DTO and never receive the additional evidence implicitly.
function desktopTaskRecord(record) {
  if (!record?.protocolReview) return record;
  const { protocolReview: _review, ...display } = record;
  return display;
}

function ensureRunManifest(record) {
  if (record.runResultPath) return;
  try {
    writeRunManifest(record);
  } catch (error) {
    record.error = [record.error, tr("运行清单保存失败：{0}", { 0: error.message })].filter(Boolean).join('\n');
  }
}

async function runTask(task) {
  task.status = 'running';
  task.startedAt = new Date().toISOString();
  await ensureTaskRootDir(task);
  appendTaskLog(task, task.script.mode === 'stress' ? tr("自动化压测开始") : tr("任务开始"));
  broadcastTask(task);

  if (task.script.mode === 'stress') {
    await runStressTask(task);
    return;
  }

  const concurrency = Math.max(1, Math.min(Number(task.concurrency) || 1, 4));
  let nextIndex = 0;

  const workers = Array.from({ length: Math.min(concurrency, task.deviceRuns.length) }, async () => {
    while (!task.cancelled) {
      const run = task.deviceRuns[nextIndex];
      nextIndex += 1;
      if (!run) return;
      await runDevice(task, run);
    }
  });

  await Promise.all(workers);

  if (task.cancelled) {
    task.status = 'cancelled';
  } else if (task.deviceRuns.some(run => run.status === 'failed')) {
    task.status = 'failed';
  } else {
    task.status = 'success';
  }
  task.endedAt = new Date().toISOString();
  appendTaskLog(task, task.status === 'success' ? tr("任务完成") : task.status === 'cancelled' ? tr("任务已取消") : tr("任务存在失败项"));
  await finishTask(task);
}

async function runLoopRange(task, run, logWindow, round, deadline) {
  return require('./task-loop-runner.cjs').runStepLoops({
    task, run, records:round?.steps || run.steps, outerRound:round?.index, deadline,
    stepRecord:createStepRun, trim:trimOutput, publish:()=>broadcastTask(task),
    sleep:ms=>sleepWithCancel(task,ms),
    invoke:async step=>executeStep(task,run.deviceId,step,logWindow),
    log:(record,line)=>appendTaskLog(task,'['+run.deviceId+'] '+record.label+' · '+line,taskStepLogIdentity(run,record)),
  });
}

async function runDevice(task, run) {
  run.status = 'running';
  run.startedAt = new Date().toISOString();
  const logWindow = await startRunLogWindow(task, run, false);
  broadcastTask(task);

  if (task.script.steps.some(step=>step.loops?.length)) {
    const result=await runLoopRange(task,run,logWindow);
    if (result.failed) run.status='failed';
  } else if (task.script.steps.some(step => step.flow)) {
    await require('./task-visual-flow.cjs').runFlow({
      task,run,stepRecord:createStepRun,trim:trimOutput,publish:()=>broadcastTask(task),
      invoke:async step=>executeStep(task,run.deviceId,step,logWindow),
      log:(record,line)=>appendTaskLog(task,'['+run.deviceId+'] '+record.label+' · '+line,taskStepLogIdentity(run,record)),
    });
  } else for (let i = 0; i < task.script.steps.length; i += 1) {
    if (task.cancelled) break;
    const step = task.script.steps[i];
    const stepRun = createStepRun(step, i);
    run.steps.push(stepRun);
    stepRun.status = 'running';
    stepRun.startedAt = new Date().toISOString();
    appendTaskLog(task, tr("[{0}] {1} 开始", { 0: run.deviceId, 1: stepRun.label }), taskStepLogIdentity(run, stepRun));
    broadcastTask(task);

    try {
      const result = await executeStep(task, run.deviceId, step, logWindow);
      stepRun.status = result.ok ? 'success' : 'failed';
      stepRun.output = trimOutput(result.output || result.stdout || '');
      stepRun.error = result.error || '';
      stepRun.artifact = result.artifact || '';
      if (result.imageCompare?.currentPath) stepRun.screenshotArtifact = result.imageCompare.currentPath;
      stepRun.endedAt = new Date().toISOString();
      if (result.ok) {
        task.completedSteps += 1;
        appendTaskLog(task, tr("[{0}] {1} 完成", { 0: run.deviceId, 1: stepRun.label }), taskStepLogIdentity(run, stepRun));
      } else {
        task.failedSteps += 1;
        appendTaskLog(task, tr("[{0}] {1} 失败：{2}", { 0: run.deviceId, 1: stepRun.label, 2: stepRun.error || tr("未知错误") }), taskStepLogIdentity(run, stepRun));
        if (!task.continueOnError && !step.continueOnError) {
          run.status = 'failed';
          break;
        }
      }
    } catch (error) {
      stepRun.status = task.cancelled ? 'cancelled' : 'failed';
      stepRun.error = error.message;
      stepRun.endedAt = new Date().toISOString();
      task.failedSteps += 1;
      appendTaskLog(task, tr("[{0}] {1} 异常：{2}", { 0: run.deviceId, 1: stepRun.label, 2: error.message }), taskStepLogIdentity(run, stepRun));
      if (!task.continueOnError && !step.continueOnError) {
        run.status = 'failed';
        break;
      }
    } finally {
      broadcastTask(task);
    }
  }

  if (task.cancelled) {
    run.status = 'cancelled';
  } else if (run.status !== 'failed') {
    run.status = run.steps.some(step => step.status === 'failed') ? 'failed' : 'success';
  }
  run.endedAt = new Date().toISOString();
  broadcastTask(task);
}

async function runStressTask(task) {
  stressCheckpoint.save(checkpointRoot(), task);
  const concurrency = Math.max(1, Math.min(Number(task.concurrency) || 1, 2));
  let nextIndex = 0;

  const workers = Array.from({ length: Math.min(concurrency, task.deviceRuns.length) }, async () => {
    while (!task.cancelled) {
      const run = task.deviceRuns[nextIndex];
      nextIndex += 1;
      if (!run) return;
      await runStressDevice(task, run);
    }
  });

  await Promise.all(workers);

  const summary = buildStressSummary(task);
  task.stressSummary = summary;

  if (task.cancelled) {
    task.status = 'cancelled';
  } else if (summary.passed) {
    task.status = 'success';
  } else {
    task.status = 'failed';
    task.error = summary.reason || tr("压测验收未通过");
  }

  task.endedAt = new Date().toISOString();
  appendTaskLog(task, task.status === 'success' ? tr("自动化压测通过") : task.status === 'cancelled' ? tr("自动化压测已取消") : tr("自动化压测失败：{0}", { 0: task.error || tr("验收未通过") }));
  await writeStressArtifacts(task, summary);
  await finishTask(task);
}

async function runStressDevice(task, run) {
  run.status = 'running';
  run.startedAt = new Date().toISOString();
  run.stressRounds = [];
  run.completedRounds = 0;
  run.failedRounds = 0;
  broadcastTask(task);

  const loop = task.script.loop || {};
  const maxCount = loop.count > 0 ? loop.count : (loop.durationMs > 0 ? Number.MAX_SAFE_INTEGER : 1);
  const deadline = loop.durationMs > 0 ? Date.now() + loop.durationMs : Number.POSITIVE_INFINITY;
  let roundIndex = 0;

  while (!task.cancelled && roundIndex < maxCount && Date.now() < deadline) {
    roundIndex += 1;
    const round = {
      index: roundIndex,
      status: 'running',
      startedAt: new Date().toISOString(),
      endedAt: '',
      steps: [],
      warnings: []
    };
    appendStressRound(run, round);
    appendTaskLog(task, tr("[{0}] 第 {1} 轮开始", { 0: run.deviceId, 1: roundIndex }));
    broadcastTask(task);

    let stopRound = false;
    const logWindow = await startRunLogWindow(task, run, true);
    const localLoops = task.script.steps.some(step=>step.loops?.length);
    const local = localLoops ? await runLoopRange(task,run,logWindow,round,deadline) : null;
    if (local) round.loopCounters=local.counters;
    if (!local) for (let i = 0; i < task.script.steps.length; i += 1) {
      if (task.cancelled || stopRound) break;
      const step = task.script.steps[i];
      const stepRun = createStepRun(step, i);
      stepRun.roundIndex = roundIndex;
      stepRun.status = 'running';
      stepRun.startedAt = new Date().toISOString();
      appendStressStep(run, round, stepRun);
      appendTaskLog(task, tr("[{0}] 第 {1} 轮 {2} 开始", { 0: run.deviceId, 1: roundIndex, 2: stepRun.label }), taskStepLogIdentity(run, stepRun));
      broadcastTask(task);

      try {
        const result = await executeStep(task, run.deviceId, step, logWindow);
        finishStressStep(task, run, stepRun, result);
        if (!result.ok && shouldStopStressOnFailure(task, step)) stopRound = true;
      } catch (error) {
        finishStressStep(task, run, stepRun, { ok: false, error: error.message });
        if (shouldStopStressOnFailure(task, step)) stopRound = true;
      } finally {
        broadcastTask(task);
      }
    }

    if (!task.cancelled && !local?.stopped && task.script.report?.includePerformance === true) {
      const perfStep = createStepRun({ id: `perf-${roundIndex}`, type: 'perfSnapshot', label: tr("轮次性能快照") }, task.script.steps.length);
      perfStep.roundIndex = roundIndex;
      perfStep.status = 'running';
      perfStep.startedAt = new Date().toISOString();
      appendStressStep(run, round, perfStep);
      try {
        const result = await capturePerformance(task, run.deviceId, { timeoutMs: DEFAULT_TIMEOUT_MS });
        finishStressStep(task, run, perfStep, result);
        const warnings = evaluatePerformanceSnapshot(result.snapshot, task.script.acceptance?.thresholds);
        round.warnings.push(...warnings);
      } catch (error) {
        finishStressStep(task, run, perfStep, { ok: false, error: error.message });
      }
    }

    if (!task.cancelled && !local?.stopped && (task.script.acceptance?.failOnCrash || task.script.acceptance?.failOnAnr)) {
      const crashResult = await detectCrashAnr(task, run.deviceId, task.script.acceptance, logWindow);
      if (crashResult.warnings.length > 0) round.warnings.push(...crashResult.warnings);
    }

    const failed = local?.failed || round.steps.some(step => step.status === 'failed') || round.warnings.some(warning => warning.fail === true);
    round.status = task.cancelled ? 'cancelled' : failed ? 'failed' : 'success';
    round.endedAt = new Date().toISOString();
    if (round.status === 'success') {
      run.completedRounds += 1;
      appendTaskLog(task, tr("[{0}] 第 {1} 轮完成", { 0: run.deviceId, 1: roundIndex }));
    } else if (round.status === 'failed') {
      run.failedRounds += 1;
      appendTaskLog(task, tr("[{0}] 第 {1} 轮失败", { 0: run.deviceId, 1: roundIndex }));
    }
    const row=stressCheckpoint.recordRound(checkpointRoot(), task, run, round);
    if (local && run.stressRounds.length > 20) run.stressRounds.splice(0,run.stressRounds.length-20);
    if(flightSink)publishFlight(row,task.id,Boolean(task.serialTarget?.serialOnly||task.ipTarget?.protocolOnly));
    if (local?.stopped || round.status === 'failed' && (loop.continueOnError === false)) {
      run.stressStoppedEarly = roundIndex < maxCount && Date.now() < deadline;
      break;
    }
    broadcastTask(task);

    if (!task.cancelled && loop.intervalMs > 0 && roundIndex < maxCount && Date.now() < deadline) {
      await sleepWithCancel(task, Math.max(0, Math.min(loop.intervalMs, deadline - Date.now())));
    }
  }

  if (task.cancelled) {
    run.status = 'cancelled';
  } else {
    run.status = stressCheckpoint.summary({ script: task.script, deviceRuns: [run], protocolStopReason: task.protocolStopReason }).passed ? 'success' : 'failed';
  }
  run.endedAt = new Date().toISOString();
  broadcastTask(task);
}

async function executeStep(task, deviceId, step, logWindow) {
  if (step.gestureSource || step.guardedInput) {
    let safe;
    try {
      safe = await require('./task-recording-replay.cjs').resolveRecording(task, deviceId, step,
        { runAdb, parseUiNodes, withHarmonyTask, captureHarmonyLayout });
    } catch { /* Never substitute the original coordinates after a failed check. */ }
    if (!safe) {
      if (step.guardedInput) return { ok:false, error:tr('输入控件无法核验或内容敏感，未输入。请在设备上完成此操作。') };
      return { ok:false, refreshScreen:true, error:safe===null ?
        tr('屏幕方向、比例或手势范围不匹配，未执行。请重新录制或改用控件定位。') :
        tr('无法确定当前屏幕尺寸，未执行手势。请检查设备连接后重试。') };
    }
    step = safe;
  }
  if (logWindow !== undefined && acceptanceLogs.legacyClear(step)) return logWindow
    ? { ok: true, output: tr('已记录本轮日志起点，未清空设备日志。') }
    : { ok: false, error: tr('无法核对本轮日志范围。已保留设备日志，不能判定本轮无异常。') };
  if (logWindow !== undefined && step.type === 'waitLog') return waitForLog(task, deviceId, step, logWindow);
  if (isHarmonyDevice(deviceId)) {
    const native = await executeHarmonyCoreStep(task, deviceId, step, sleepWithCancel);
    if (native) return native;
  }
  const type = step.type;
  if (type === 'shell') {
    const command = String(step.command || '').trim();
    if (!command) return { ok: false, error: 'shell_command_required' };
    return runAdb(task, ['-s', deviceId, 'shell', command], step.timeoutMs || DEFAULT_TIMEOUT_MS);
  }
  if (type === 'installApk') {
    const localPath = String(step.localPath || '').trim();
    if (!localPath) return { ok: false, error: 'apk_path_required' };
    try {
      const res = await runAdb(task, ['-s', deviceId, 'install', '-r', '-d', localPath], step.timeoutMs || LONG_TIMEOUT_MS);
      return { ...res, ok: res.ok && /Success/i.test(res.stdout || res.output || '') };
    } finally { require('./package-inventory.cjs').inventory.invalidate(deviceId); }
  }
  if (type === 'pushFile') {
    const localPath = String(step.localPath || '').trim();
    const remotePath = String(step.remotePath || '').trim();
    if (!localPath || !remotePath) return { ok: false, error: 'local_or_remote_path_required' };
    return runAdb(task, ['-s', deviceId, 'push', localPath, remotePath], step.timeoutMs || LONG_TIMEOUT_MS);
  }
  if (type === 'screenshot') {
    return captureScreenshot(task, deviceId, step);
  }
  if (type === 'imageCompare') {
    return compareScreenshot(task, deviceId, step);
  }
  if (type === 'perfSnapshot') {
    return capturePerformance(task, deviceId, step);
  }
  if (type === 'tap') {
    return tapUiTarget(task, deviceId, step);
  }
  if (type === 'longPress') {
    return longPressUiTarget(task, deviceId, step);
  }
  if (type === 'swipe') {
    return swipeUiTarget(task, deviceId, step);
  }
  if (type === 'input') {
    return inputText(task, deviceId, step);
  }
  if (type === 'keyevent') {
    return pressKeyevent(task, deviceId, step);
  }
  if (type === 'waitText') {
    return waitForText(task, deviceId, step);
  }
  if (type === 'assertText') {
    return assertText(task, deviceId, step);
  }
  if (type === 'inspection') {
    return captureInspectionSummary(task, deviceId, step);
  }
  if (type === 'waitLog') {
    return waitForLog(task, deviceId, step);
  }
  if (type === 'delay') {
    await sleepWithCancel(task, Math.max(100, Math.min(Number(step.durationMs) || 1000, 600000)));
    return { ok: true, output: tr("等待完成") };
  }
  if (type === 'externalScript') {
    return runExternalScriptStep(task, deviceId, step);
  }
  return { ok: false, error: `unsupported_step_type:${type}` };
}

async function captureScreenshot(task, deviceId, step) {
  const artifactDir = await ensureTaskArtifactDir(task, 'screenshots');
  const filePath = step.localPath
    ? path.resolve(String(step.localPath))
    : path.join(artifactDir, `${taskEvidenceFileStem('', sanitizeName(deviceId), formatStamp(new Date()))}.png`);
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  if (isHarmonyDevice(deviceId)) {
    const result = await withHarmonyTask(task, deviceId, options => require('./harmony-media.cjs').captureScreenshot(deviceId, filePath, { ...options, timeoutMs: step.timeoutMs || DEFAULT_TIMEOUT_MS }));
    return { ...result, output: result.ok ? filePath : result.error, artifact: result.ok ? filePath : '' };
  }
  const cap = await runAdb(task, ['-s', deviceId, 'shell', 'screencap', '-p', DEVICE_TEMP_SCREEN], step.timeoutMs || DEFAULT_TIMEOUT_MS);
  if (!cap.ok) return { ok: false, error: cap.error || cap.stderr || 'screencap_failed' };
  const pull = await runAdb(task, ['-s', deviceId, 'pull', DEVICE_TEMP_SCREEN, filePath], step.timeoutMs || DEFAULT_TIMEOUT_MS);
  await runAdb(task, ['-s', deviceId, 'shell', 'rm', '-f', DEVICE_TEMP_SCREEN], DEFAULT_TIMEOUT_MS).catch(() => {});
  return {
    ok: pull.ok && fs.existsSync(filePath),
    output: pull.output || pull.stdout || '',
    error: pull.ok ? '' : pull.error,
    artifact: filePath
  };
}

async function compareScreenshot(task, deviceId, step) {
  const baselinePath = String(step.baselinePath || step.localPath || '').trim();
  if (!baselinePath) return { ok: false, error: 'baseline_image_required' };
  const resolvedBaseline = path.resolve(baselinePath);
  if (!fs.existsSync(resolvedBaseline)) return { ok: false, error: `baseline_not_found:${resolvedBaseline}` };

  const artifactDir = await ensureTaskArtifactDir(task, 'image-compare');
  const compareStem = taskEvidenceFileStem('compare', sanitizeName(deviceId), formatStamp(new Date()));
  const currentPath = path.join(artifactDir, `${compareStem}.png`);
  const capture = await captureScreenshot(task, deviceId, { ...step, localPath: currentPath });
  if (!capture.ok) return capture;

  const baselineBuffer = await fs.promises.readFile(resolvedBaseline);
  const currentBuffer = await fs.promises.readFile(currentPath);
  const result = compareImageBuffers(baselineBuffer, currentBuffer);
  const threshold = clampNumber(step.threshold, 0, 100, 98);
  const passed = result.similarity >= threshold;
  const resultPath = path.join(artifactDir, `${compareStem}.json`);
  await fs.promises.writeFile(resultPath, JSON.stringify({
    deviceId,
    baselinePath: resolvedBaseline,
    currentPath,
    threshold,
    ...result,
    passed
  }, null, 2), 'utf8');

  return {
    ok: passed,
    output: tr("截图相似度 {0}%，阈值 {1}%", { 0: result.similarity.toFixed(2), 1: threshold }),
    error: passed ? '' : tr("截图相似度低于阈值：{0}% < {1}%", { 0: result.similarity.toFixed(2), 1: threshold }),
    artifact: resultPath,
    imageCompare: { ...result, threshold, baselinePath: resolvedBaseline, currentPath, resultPath }
  };
}

async function capturePerformance(task, deviceId, step) {
  const artifactDir = await ensureTaskArtifactDir(task, 'performance');
  const status = await vip.getStatusAsync();
  const snapshot = await performanceMonitor.collectSnapshot(deviceId, canUseMembershipFeature(status, 'performance'));
  const filePath = path.join(artifactDir, `performance-${sanitizeName(deviceId)}-${formatStamp(new Date())}.json`);
  await fs.promises.writeFile(filePath, JSON.stringify({ deviceId, capturedAt: new Date().toISOString(), snapshot }, null, 2), 'utf8');
  const summary = [
    `CPU: ${snapshot.cpu?.usage ?? '-'}`,
    `Memory: ${snapshot.memory?.usage ?? '-'}`,
    `Warnings: ${(snapshot.warnings || []).map(item => item.label).join(', ') || '-'}`
  ].join('\n');
  if (snapshot.platform === 'harmony') return { ok: !snapshot.sampleError, error: snapshot.sampleError || '', output: [summary, ...(snapshot.unavailable || []).map(item => `${item.metric}: ${item.reason}`)].join('\n'), artifact: filePath, snapshot };
  return { ok: true, output: summary, artifact: filePath, snapshot };
}

async function tapUiTarget(task, deviceId, step) {
  const fallbackPoint = step.requireUnique ? null : getExplicitPoint(step);
  const point = await findUiPoint(task, deviceId, step, step.timeoutMs || DEFAULT_TIMEOUT_MS) || fallbackPoint;
  if (!point) return { ok: false, error: 'ui_target_not_found' };
  const res = await runAdb(task, ['-s', deviceId, 'shell', `input tap ${point.x} ${point.y}`], step.timeoutMs || DEFAULT_TIMEOUT_MS);
  return { ...res, output: res.output || tr("点击 {0},{1}", { 0: point.x, 1: point.y }) };
}

async function longPressUiTarget(task, deviceId, step) {
  const fallbackPoint = step.requireUnique ? null : getExplicitPoint(step);
  const point = await findUiPoint(task, deviceId, step, step.timeoutMs || DEFAULT_TIMEOUT_MS) || fallbackPoint;
  if (!point) return { ok: false, error: 'ui_target_not_found' };
  const duration = clampNumber(step.durationMs, 300, 10000, 800);
  const command = `input swipe ${point.x} ${point.y} ${point.x} ${point.y} ${duration}`;
  const res = await runAdb(task, ['-s', deviceId, 'shell', command], step.timeoutMs || DEFAULT_TIMEOUT_MS);
  return { ...res, output: res.output || tr("长按 {0},{1} {2}ms", { 0: point.x, 1: point.y, 2: duration }) };
}

async function swipeUiTarget(task, deviceId, step) {
  const points = getSwipeGesturePoints(step);
  if (points.length >= 3) return curveSwipeUiTarget(task, deviceId, step, points);
  const start = getExplicitPoint(step);
  const end = getExplicitEndPoint(step);
  if (!start || !end) return { ok: false, error: 'swipe_points_required' };
  const duration = clampNumber(step.durationMs, 50, 10000, 300);
  const command = `input swipe ${start.x} ${start.y} ${end.x} ${end.y} ${duration}`;
  const res = await runAdb(task, ['-s', deviceId, 'shell', command], step.timeoutMs || DEFAULT_TIMEOUT_MS);
  return { ...res, output: res.output || tr("滑动 {0},{1} -> {2},{3}", { 0: start.x, 1: start.y, 2: end.x, 3: end.y }) };
}

async function curveSwipeUiTarget(task, deviceId, step, points) {
  const duration = clampNumber(step.durationMs, 50, 10000, 300);
  const gesturePoints = limitGesturePoints(points, 80);
  const motionCommand = buildMotionEventSwipeCommand(gesturePoints, duration);
  const motionResult = await runAdb(task, ['-s', deviceId, 'shell', motionCommand], step.timeoutMs || DEFAULT_TIMEOUT_MS);
  if (motionResult.ok) {
    return { ...motionResult, output: motionResult.output || tr("曲线滑动 {0} 点", { 0: gesturePoints.length }) };
  }
  const fallbackCommand = buildSegmentedSwipeCommand(gesturePoints, duration);
  const fallbackResult = await runAdb(task, ['-s', deviceId, 'shell', fallbackCommand], step.timeoutMs || DEFAULT_TIMEOUT_MS);
  return {
    ...fallbackResult,
    output: fallbackResult.output || tr("曲线滑动 {0} 点（分段模式）", { 0: gesturePoints.length }),
    error: fallbackResult.ok ? '' : fallbackResult.error || motionResult.error
  };
}

async function inputText(task, deviceId, step) {
  const text = String(step.text || '');
  if (!text) return { ok: false, error: 'input_text_required' };
  const res = await runAdb(task, ['-s', deviceId, 'shell', `input text ${shellQuoteForAndroidInput(text)}`], step.timeoutMs || DEFAULT_TIMEOUT_MS);
  return { ...res, output: res.output || tr("文本输入完成") };
}

async function pressKeyevent(task, deviceId, step) {
  const keyCode = String(step.keyCode || '').trim();
  if (!keyCode) return { ok: false, error: 'keycode_required' };
  const res = await runAdb(task, ['-s', deviceId, 'shell', `input keyevent ${keyCode}`], step.timeoutMs || DEFAULT_TIMEOUT_MS);
  return { ...res, output: res.output || tr("按键 {0}", { 0: keyCode }) };
}

async function waitForText(task, deviceId, step) {
  const selector = normalizeSelector(step);
  if (!hasSelector(selector)) return { ok: false, error: 'selector_required' };
  const node = await waitForUiNode(task, deviceId, { ...step, selector }, step.timeoutMs || DEFAULT_TIMEOUT_MS);
  const label = describeSelector(selector);
  return node ? { ok: true, output: tr("已找到控件：{0}", { 0: label }) } : { ok: false, error: tr("等待控件超时：{0}", { 0: label }) };
}

async function assertText(task, deviceId, step) {
  const selector = normalizeSelector(step);
  if (!hasSelector(selector)) return { ok: false, error: 'selector_required' };
  const node = await findUiNode(task, deviceId, { ...step, selector }, step.timeoutMs || DEFAULT_TIMEOUT_MS);
  const label = describeSelector(selector);
  return node ? { ok: true, output: tr("断言控件存在：{0}", { 0: label }) } : { ok: false, error: tr("控件不存在：{0}", { 0: label }) };
}

async function captureInspectionSummary(task, deviceId, step) {
  const status = await vip.getStatusAsync();
  if (!canUseMembershipFeature(status, 'inspection')) {
    return { ok: false, error: tr("设备巡检为会员专属功能，请先开通会员"), code: 'vip_required' };
  }
  const outputBaseDir = await ensureTaskArtifactDir(task, 'inspection');
  const inspectionTask = createLinkedInspectionTask(task, deviceId);
  const result = await inspection.runInspection(inspectionTask, {
    deviceId,
    deviceLabel: deviceId,
    includeBugreport: step.includeBugreport === true,
    includeAiSummary: step.includeAiSummary === true,
    outputBaseDir
  });
  const findings = result.analysis?.findings || [];
  const output = [
    result.cancelled ? tr("巡检已取消，已生成部分结果") : result.ok ? tr("完整巡检已完成") : tr("巡检未完整完成"),
    tr("报告：{0}", { 0: result.reportPath || '-' }),
    tr("证据包：{0}", { 0: result.zipPath || result.zipError || '-' }),
    tr("健康结论：{0}", { 0: result.analysis?.summary || '-' }),
    findings.length > 0 ? tr("风险项：{0}", { 0: findings.map(item => `${item.label}(${item.severity})`).join(', ') }) : tr("风险项：无")
  ].join('\n');
  return {
    ok: result.ok === true || result.cancelled === true,
    output,
    artifact: result.zipPath || result.reportPath || ''
  };
}

function createLinkedInspectionTask(task, deviceId) {
  const linked = {
    id: `${task.id}-${sanitizeName(deviceId)}`,
    deviceId,
    sender: task.sender
  };
  Object.defineProperties(linked, {
    cancelled: {
      get() { return task.cancelled; },
      set(value) { task.cancelled = value; }
    },
    currentProc: {
      get() { return task.currentProc; },
      set(value) { task.currentProc = value; }
    }
  });
  return linked;
}

async function waitForLog(task, deviceId, step, logWindow) {
  const keyword = String(step.keyword || '').trim();
  const regexText = String(step.regex || '').trim();
  if (!keyword && !regexText) return { ok: false, error: 'keyword_or_regex_required' };
  const regex = regexText ? new RegExp(regexText) : null;
  const timeoutMs = Math.max(1000, Math.min(Number(step.timeoutMs) || DEFAULT_TIMEOUT_MS, 300000));
  const intervalMs = Math.max(1000, Math.min(Number(step.intervalMs) || 2000, 10000));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (task.cancelled) return { ok: false, error: tr("用户取消") };
    const res = await acceptanceLogs.taskLogReader(task, runAdb, withHarmonyTask).read(logWindow, deviceId);
    if (!res.ok) return res;
    const text = res.stdout;
    const matched = regex ? regex.test(text) : text.includes(keyword);
    if (matched) {
      const line = text.split(/\r?\n/).find(item => regex ? regex.test(item) : item.includes(keyword)) || '';
      return { ok: true, output: line || tr("已匹配日志") };
    }
    await sleepWithCancel(task, intervalMs);
  }
  return { ok: false, error: tr("等待日志超时：{0}", { 0: keyword || regexText }) };
}

function createRecorderTask(sender, deviceId = '') {
  return {
    id: `recorder-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    sender,
    deviceRefs: deviceId ? { [deviceId]: resolveDeviceRef(deviceId) } : {},
    hdcPath: isHarmonyDevice(deviceId) ? getHdcCommand() : '',
    cancelled: false,
    currentProc: null,
    logs: []
  };
}

async function captureUiSnapshot(task, deviceId, timeoutMs) {
  const protectedView = list => list.some(require('./task-recording-guard.mjs').privateNode)
    ? { nodes:[],protectedInput:true,rawLength:0,screenshotDataUrl:'',screenshotWidth:0,screenshotHeight:0,
      screenshotError:tr('发现敏感输入框，已隐藏画面并暂停录制。请在设备上完成后刷新。') } : null;
  if (isHarmonyDevice(deviceId)) {
    const snapshot = await withHarmonyTask(task, deviceId, options => captureHarmonyLayout(deviceId, { ...options, timeoutMs }));
    const blocked=protectedView(snapshot.nodes);
    if(blocked)return blocked;
    return { nodes: snapshot.nodes.map(toPublicUiNode).slice(0, 300), rawLength: snapshot.rawLength,
      ...await captureRecorderScreenshot(task, deviceId, timeoutMs || DEFAULT_TIMEOUT_MS) };
  }
  const res = await runAdb(task, ['-s', deviceId, 'exec-out', 'uiautomator', 'dump', '/dev/tty'], timeoutMs || DEFAULT_TIMEOUT_MS);
  if (!res.ok) return { nodes: [], rawLength: 0, error: res.error || 'uiautomator_dump_failed' };
  const raw = res.stdout || res.output || '';
  const parsed=parseUiNodes(raw),blocked=protectedView(parsed);
  if(blocked)return blocked;
  const nodes = parsed
    .map((node, index) => toPublicUiNode(node, index))
    .filter(node => node.label || node.resourceId || node.contentDesc)
    .slice(0, 300);
  const screenshot = await captureRecorderScreenshot(task, deviceId, timeoutMs || DEFAULT_TIMEOUT_MS);
  return { nodes, rawLength: raw.length, ...screenshot };
}

async function captureRecorderScreenshot(task, deviceId, timeoutMs) {
  if (isHarmonyDevice(deviceId)) {
    const filePath = path.join(app.getPath('temp'), `awb-task-screen-${crypto.randomUUID()}.png`);
    try {
      const result = await withHarmonyTask(task, deviceId, options => require('./harmony-media.cjs').captureScreenshot(deviceId, filePath, { ...options, timeoutMs }));
      if (!result.ok) return { screenshotDataUrl: '', screenshotWidth: 0, screenshotHeight: 0, screenshotError: result.error };
      if ((await fs.promises.stat(filePath)).size > MAX_SCREENSHOT_BYTES) throw new Error(tr('截图文件过大，未载入预览。'));
      const bytes = await fs.promises.readFile(filePath), size = getPngSize(bytes);
      if (!size) throw new Error(tr('截图文件不是有效 PNG。'));
      return { screenshotDataUrl: `data:image/png;base64,${bytes.toString('base64')}`, screenshotWidth: size.width, screenshotHeight: size.height, screenshotError: '' };
    } finally { await fs.promises.unlink(filePath).catch(() => {}); }
  }
  const res = await runAdbBuffer(task, ['-s', deviceId, 'exec-out', 'screencap', '-p'], timeoutMs || DEFAULT_TIMEOUT_MS);
  if (!res.ok || !res.stdout?.length) {
    return { screenshotDataUrl: '', screenshotWidth: 0, screenshotHeight: 0, screenshotError: res.error || 'screenshot_failed' };
  }
  const size = getPngSize(res.stdout);
  if (!size) {
    return { screenshotDataUrl: '', screenshotWidth: 0, screenshotHeight: 0, screenshotError: 'invalid_screenshot_png' };
  }
  return {
    screenshotDataUrl: `data:image/png;base64,${res.stdout.toString('base64')}`,
    screenshotWidth: size.width,
    screenshotHeight: size.height,
    screenshotError: ''
  };
}

async function recordStressAction(task, deviceId, args) {
  const action = String(args.action || '').trim();
  const guard=require('./task-recording-guard.mjs');
  if (guard.privateNode(args.node) || action==='input' && (guard.sensitiveText(args.text) || !args.node?.resourceId || !args.node?.packageName))
    return {ok:false,error:tr('输入控件无法核验或内容敏感，未输入。请在设备上完成此操作。')};
  const step = buildRecordedStep(action, { ...args, targetPlatform: devicePlatform(deviceId) });
  if (!step) return { ok: false, error: 'unsupported_record_action' };
  if (['tap','longPress','swipe'].includes(step.type) && !step.requireUnique && !guard.validSize(step.gestureSource))
    return {ok:false,error:tr('请先刷新设备画面，再录制坐标手势。')};

  let result = { ok: true, output: tr("已记录") };
  if (['tap', 'longPress', 'swipe', 'input', 'keyevent', 'waitText', 'assertText'].includes(step.type)) {
    result = await executeStep(task, deviceId, step);
  }
  if (!result.ok) return { ok: false, refreshScreen:result.refreshScreen===true, error: result.error || 'record_action_failed', output: result.output || '', step };
  return { ok: true, output: result.output || '', step };
}

function buildRecordedStep(action, args) {
  const node = args.node && typeof args.node === 'object' ? args.node : null;
  const normalizeRecorded = raw => {
    if (['tap','longPress','swipe'].includes(action)) {
      if(action!=='swipe' && node && (raw.resourceId||raw.text||raw.contentDesc)) {
        raw.requireUnique=true;
        raw.packageName=node.packageName;
        delete raw.xpath;
      } else if (args.gestureSource) {
        raw.gestureSource=args.gestureSource;
        delete raw.xpath;
        delete raw.className;
      }
    }
    return normalizeStep(raw, undefined, args.targetPlatform);
  };
  if (action === 'tap') {
    const selector = selectorFromRecordedNode(node);
    const point = pointFromRecordedNodeOrArgs(node, args);
    return normalizeRecorded({
      type: 'tap',
      label: tr("点击 {0}", { 0: node?.label || formatPointLabel(point) }),
      ...selector,
      ...point
    });
  }
  if (action === 'longPress') {
    const selector = selectorFromRecordedNode(node);
    const point = pointFromRecordedNodeOrArgs(node, args);
    return normalizeRecorded({
      type: 'longPress',
      label: tr("长按 {0}", { 0: node?.label || formatPointLabel(point) }),
      ...selector,
      ...point,
      ...(args.targetPlatform === 'harmony' && args.longPressMode === 'native' && args.durationMs == null
        ? { longPressMode: 'native', durationMs: null } : { durationMs: args.durationMs || 800 })
    });
  }
  if (action === 'waitText' || action === 'assertText') {
    const selector = selectorFromRecordedNode(node);
    const text = String(args.text || node?.text || '').trim();
    const label = text || node?.label || describeSelector(selector);
    return normalizeRecorded({
      type: action,
      label: action === 'waitText' ? tr("等待 {0}", { 0: label || tr("控件") }) : tr("断言 {0}", { 0: label || tr("控件") }),
      ...(text ? { text } : {}),
      ...selector,
      timeoutMs: args.timeoutMs || DEFAULT_TIMEOUT_MS
    });
  }
  if (action === 'input') {
    return normalizeRecorded({
      type: 'input',
      label: tr("输入文本"),
      text: String(args.text || ''),
      guardedInput:true,
      selector:{resourceId:node?.resourceId,className:node?.className,packageName:node?.packageName},
    });
  }
  if (action === 'keyevent') {
    return normalizeRecorded({
      type: 'keyevent',
      label: tr("按键 {0}", { 0: args.keyCode || '' }),
      keyCode: String(args.keyCode || '')
    });
  }
  if (action === 'swipe') {
    const points = args.targetPlatform === 'harmony' ? normalizeHarmonyPoints(args.points || args.curvePoints || args.pathPoints) : normalizeGesturePoints(args.points || args.curvePoints || args.pathPoints);
    return normalizeRecorded({
      type: 'swipe',
      label: points.length > 2 ? tr("曲线滑动") : tr("滑动"),
      x: args.x,
      y: args.y,
      endX: args.endX,
      endY: args.endY,
      points,
      durationMs: args.durationMs || 300
    });
  }
  if (action === 'delay') {
    return normalizeRecorded({
      type: 'delay',
      label: tr("等待 {0}ms", { 0: args.durationMs || 1000 }),
      durationMs: args.durationMs || 1000
    });
  }
  return null;
}

function toPublicUiNode(node, index) {
  const attrs = node.attrs || {};
  const password = require('./task-recording-guard.mjs').privateNode(node);
  const center = getNodeCenter(node);
  const label = (!password && (attrs.text || attrs['content-desc'])) || attrs['resource-id'] || attrs.class || tr("控件 {0}", { 0: index + 1 });
  return {
    index,
    label,
    text: password ? '' : attrs.text || '',
    resourceId: attrs['resource-id'] || '',
    contentDesc: password ? '' : attrs['content-desc'] || '',
    className: attrs.class || '',
    xpath: node.xpath || '',
    packageName: attrs.package || '',
    password,
    bounds: attrs.bounds || '',
    rect: {
      left: node.bounds.left,
      top: node.bounds.top,
      right: node.bounds.right,
      bottom: node.bounds.bottom
    },
    x: center.x,
    y: center.y
  };
}

function selectorFromRecordedNode(node) {
  if (!node) return {};
  return compactObject({
    text: String(node.text || '').trim(),
    resourceId: String(node.resourceId || '').trim(),
    contentDesc: String(node.contentDesc || '').trim(),
    className: String(node.className || '').trim(),
    xpath: String(node.xpath || node.path || '').trim()
  });
}

function pointFromRecordedNodeOrArgs(node, args) {
  const x = Number(node?.x ?? args.x);
  const y = Number(node?.y ?? args.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return {};
  return { x: Math.round(x), y: Math.round(y) };
}

function formatPointLabel(point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y) ? `${point.x},${point.y}` : tr("目标");
}

function compactObject(value) {
  return Object.fromEntries(Object.entries(value || {}).filter(([, item]) => item !== '' && item != null));
}

async function waitForUiNode(task, deviceId, step, timeoutMs) {
  if (!hasSelector(normalizeSelector(step))) return null;
  const deadline = Date.now() + Math.max(1000, Math.min(Number(timeoutMs) || DEFAULT_TIMEOUT_MS, 300000));
  const intervalMs = Math.max(500, Math.min(Number(step.intervalMs) || 1000, 10000));
  while (Date.now() <= deadline) {
    if (task.cancelled) return null;
    const node = await findUiNode(task, deviceId, step, Math.min(8000, deadline - Date.now()));
    if (node) return node;
    await sleepWithCancel(task, intervalMs);
  }
  return null;
}

async function findUiPoint(task, deviceId, step, timeoutMs) {
  if (!hasSelector(normalizeSelector(step))) return null;
  const node = await waitForUiNode(task, deviceId, step, timeoutMs);
  return node ? getNodeCenter(node) : null;
}

async function findUiNode(task, deviceId, step, timeoutMs) {
  if (isHarmonyDevice(deviceId)) return withHarmonyTask(task, deviceId, options => findHarmonyNode(deviceId, step, { ...options, timeoutMs }));
  const selector = normalizeSelector(step);
  if (!hasSelector(selector)) return null;
  const res = await runAdb(task, ['-s', deviceId, 'shell', 'uiautomator dump /sdcard/window.xml >/dev/null 2>&1 && cat /sdcard/window.xml'], timeoutMs || DEFAULT_TIMEOUT_MS);
  if (!res.ok) return null;
  const nodes = parseUiNodes(res.stdout || res.output || '');
  const matches = nodes.filter(node => matchUiNode(node, selector));
  return step.requireUnique && matches.length !== 1 ? null : matches[0] || null;
}

function parseUiNodes(xml) {
  const nodes = [];
  const tokenRe = /<\/node>|<node\b[^>]*\/?>/g;
  const stack = [];
  const siblingCounters = [new Map()];
  let match;
  while ((match = tokenRe.exec(String(xml || '')))) {
    const token = match[0];
    if (token === '</node>') {
      stack.pop();
      siblingCounters.pop();
      continue;
    }
    const attrs = {};
    const attrRe = /([\w:-]+)="([^"]*)"/g;
    let attrMatch;
    while ((attrMatch = attrRe.exec(token))) {
      attrs[attrMatch[1]] = decodeXml(attrMatch[2]);
    }
    const className = sanitizeSelectorPathSegment(attrs.class || 'node');
    const depth = stack.length;
    const counter = siblingCounters[depth] || new Map();
    siblingCounters[depth] = counter;
    const count = (counter.get(className) || 0) + 1;
    counter.set(className, count);
    const segment = `${className}[${count}]`;
    const xpath = [...stack.map(item => item.segment), segment].join('/');
    const bounds = parseBounds(attrs.bounds);
    if (bounds) nodes.push({ attrs, bounds, xpath });
    if (!token.endsWith('/>')) {
      stack.push({ segment });
      siblingCounters[stack.length] = new Map();
    }
  }
  return nodes;
}

function matchUiNode(node, selector) {
  const attrs = node.attrs || {};
  if (selector.text && attrs.text !== selector.text) return false;
  if (selector.textContains && !String(attrs.text || '').includes(selector.textContains)) return false;
  if (selector.resourceId && attrs['resource-id'] !== selector.resourceId) return false;
  if (selector.contentDesc && attrs['content-desc'] !== selector.contentDesc) return false;
  if (selector.className && attrs.class !== selector.className) return false;
  if (selector.packageName && attrs.package !== selector.packageName) return false;
  if (selector.xpath && !selector.text && !selector.textContains && !selector.resourceId && !selector.contentDesc && node.xpath !== selector.xpath) return false;
  return true;
}

function normalizeSelector(step) {
  const selector = step.selector && typeof step.selector === 'object' ? step.selector : {};
  return {
    text: String(selector.text || step.text || '').trim(),
    textContains: String(selector.textContains || step.textContains || '').trim(),
    resourceId: String(selector.resourceId || step.resourceId || '').trim(),
    contentDesc: String(selector.contentDesc || step.contentDesc || '').trim(),
    className: String(selector.className || step.className || '').trim(),
    packageName: String(selector.packageName || step.packageName || '').trim(),
    xpath: String(selector.xpath || selector.path || step.xpath || step.path || '').trim()
  };
}

function hasSelector(selector) {
  return Boolean(selector.text || selector.textContains || selector.resourceId || selector.contentDesc || selector.className || selector.xpath);
}

function describeSelector(selector) {
  if (!selector) return tr("控件");
  return selector.text || selector.textContains || selector.resourceId || selector.contentDesc || selector.className || selector.xpath || tr("控件");
}

function getExplicitPoint(step) {
  const x = Number(step.x);
  const y = Number(step.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: Math.round(x), y: Math.round(y) };
}

function getExplicitEndPoint(step) {
  const x = Number(step.endX);
  const y = Number(step.endY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: Math.round(x), y: Math.round(y) };
}

function getSwipeGesturePoints(step) {
  const points = normalizeGesturePoints(step.points || step.curvePoints || step.pathPoints);
  if (points.length >= 2) return points;
  const start = getExplicitPoint(step);
  const end = getExplicitEndPoint(step);
  return start && end ? [start, end] : [];
}

function normalizeGesturePoints(value) {
  let source = value;
  if (typeof source === 'string') {
    const text = source.trim();
    if (!text) return [];
    try {
      source = JSON.parse(text);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(source)) return [];
  const points = [];
  for (const item of source) {
    const x = Array.isArray(item) ? Number(item[0]) : Number(item?.x);
    const y = Array.isArray(item) ? Number(item[1]) : Number(item?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const point = { x: Math.round(x), y: Math.round(y) };
    const last = points[points.length - 1];
    if (!last || last.x !== point.x || last.y !== point.y) points.push(point);
  }
  return points.slice(0, 120);
}

function limitGesturePoints(points, maxPoints) {
  if (points.length <= maxPoints) return points;
  const result = [points[0]];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let i = 1; i < maxPoints - 1; i += 1) {
    result.push(points[Math.round(i * step)]);
  }
  result.push(points[points.length - 1]);
  return result;
}

function buildMotionEventSwipeCommand(points, durationMs) {
  const interval = Math.max(8, Math.floor(durationMs / Math.max(points.length - 1, 1)));
  const commands = [`input touchscreen motionevent DOWN ${points[0].x} ${points[0].y}`];
  for (const point of points.slice(1, -1)) {
    commands.push(`sleep ${formatShellSleep(interval)}`);
    commands.push(`input touchscreen motionevent MOVE ${point.x} ${point.y}`);
  }
  const last = points.at(-1);
  const prev = points.at(-2);
  commands.push(`sleep ${formatShellSleep(interval)}`);
  // Drawing surfaces may smooth recent MOVE samples and ignore the position of UP.
  const span = Math.max(Math.abs(last.x - prev.x), Math.abs(last.y - prev.y));
  for (const remaining of [8, 4, 2, 0]) {
    if (remaining >= span) continue;
    const x = last.x + Math.round((prev.x - last.x) * remaining / span);
    const y = last.y + Math.round((prev.y - last.y) * remaining / span);
    commands.push(`input touchscreen motionevent MOVE ${x} ${y}`);
  }
  commands.push(`input touchscreen motionevent UP ${last.x} ${last.y}`);
  return commands.join('; ');
}

function buildSegmentedSwipeCommand(points, durationMs) {
  const segmentDuration = Math.max(16, Math.floor(durationMs / Math.max(points.length - 1, 1)));
  const commands = [];
  for (let i = 1; i < points.length; i += 1) {
    const start = points[i - 1];
    const end = points[i];
    commands.push(`input swipe ${start.x} ${start.y} ${end.x} ${end.y} ${segmentDuration}`);
  }
  return commands.join('; ');
}

function formatShellSleep(durationMs) {
  return (Math.max(1, durationMs) / 1000).toFixed(3);
}

function getNodeCenter(node) {
  const bounds = node.bounds;
  return {
    x: Math.round((bounds.left + bounds.right) / 2),
    y: Math.round((bounds.top + bounds.bottom) / 2)
  };
}

function parseBounds(value) {
  const match = String(value || '').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
  if (!match) return null;
  return {
    left: Number(match[1]),
    top: Number(match[2]),
    right: Number(match[3]),
    bottom: Number(match[4])
  };
}

function sanitizeSelectorPathSegment(value) {
  return String(value || 'node').trim().replace(/[^\w.$-]/g, '_') || 'node';
}

function decodeXml(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function shellQuoteForAndroidInput(value) {
  const text = String(value || '').replace(/\s/g, '%s').replace(/'/g, "'\\''");
  return `'${text}'`;
}

function getPngSize(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  const pngSignature = '89504e470d0a1a0a';
  if (buffer.subarray(0, 8).toString('hex') !== pngSignature) return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function compareImageBuffers(baselineBuffer, currentBuffer) {
  const baselineHash = sha256(baselineBuffer);
  const currentHash = sha256(currentBuffer);
  const baselineSize = getPngSize(baselineBuffer);
  const currentSize = getPngSize(currentBuffer);
  if (baselineHash === currentHash) {
    return { similarity: 100, method: 'sha256', baselineHash, currentHash, baselineSize, currentSize };
  }
  try {
    const baseline = decodePngPixels(baselineBuffer);
    const current = decodePngPixels(currentBuffer);
    if (baseline.width !== current.width || baseline.height !== current.height || baseline.channels !== current.channels) {
      return { similarity: 0, method: 'png-dimensions', baselineHash, currentHash, baselineSize, currentSize };
    }
    let totalDelta = 0;
    for (let i = 0; i < baseline.pixels.length; i += 1) {
      totalDelta += Math.abs(baseline.pixels[i] - current.pixels[i]);
    }
    const maxDelta = baseline.pixels.length * 255;
    const similarity = Math.max(0, Math.min(100, (1 - totalDelta / maxDelta) * 100));
    return { similarity, method: 'png-pixels', baselineHash, currentHash, baselineSize, currentSize };
  } catch (error) {
    const maxLength = Math.max(baselineBuffer.length, currentBuffer.length, 1);
    const similarity = Math.max(0, Math.min(99.99, (1 - Math.abs(baselineBuffer.length - currentBuffer.length) / maxLength) * 100));
    return { similarity, method: `metadata:${error.message}`, baselineHash, currentHash, baselineSize, currentSize };
  }
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function decodePngPixels(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('not_png');
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) throw new Error('invalid_png_chunk');
    if (type === 'IHDR') {
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      bitDepth = buffer[dataStart + 8];
      colorType = buffer[dataStart + 9];
      interlace = buffer[dataStart + 12];
    } else if (type === 'IDAT') {
      idat.push(buffer.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!width || !height || bitDepth !== 8 || interlace !== 0 || !channels) throw new Error('unsupported_png');
  const inflated = zlib.inflateSync(Buffer.concat(idat));
  const rowBytes = width * channels;
  const pixels = Buffer.alloc(rowBytes * height);
  let sourceOffset = 0;
  for (let row = 0; row < height; row += 1) {
    const filter = inflated[sourceOffset];
    sourceOffset += 1;
    const rowStart = row * rowBytes;
    const prevRowStart = rowStart - rowBytes;
    for (let col = 0; col < rowBytes; col += 1) {
      const raw = inflated[sourceOffset + col];
      const left = col >= channels ? pixels[rowStart + col - channels] : 0;
      const up = row > 0 ? pixels[prevRowStart + col] : 0;
      const upLeft = row > 0 && col >= channels ? pixels[prevRowStart + col - channels] : 0;
      pixels[rowStart + col] = (raw + pngFilterValue(filter, left, up, upLeft)) & 0xff;
    }
    sourceOffset += rowBytes;
  }
  return { width, height, channels, pixels };
}

function pngFilterValue(filter, left, up, upLeft) {
  if (filter === 0) return 0;
  if (filter === 1) return left;
  if (filter === 2) return up;
  if (filter === 3) return Math.floor((left + up) / 2);
  if (filter === 4) return paethPredictor(left, up, upLeft);
  throw new Error('unsupported_png_filter');
}

function paethPredictor(left, up, upLeft) {
  const p = left + up - upLeft;
  const pa = Math.abs(p - left);
  const pb = Math.abs(p - up);
  const pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  return pb <= pc ? up : upLeft;
}

function bufferToText(buffer) {
  return Buffer.isBuffer(buffer) ? buffer.toString('utf8').trim() : String(buffer || '').trim();
}

async function runAdb(task, args, timeoutMs = DEFAULT_TIMEOUT_MS) {
  if (task.cancelled) return { ok: false, error: tr("用户取消"), output: '' };
  let currentProc = null;
  const res = await runRuntimeAdb(args, {
    timeoutMs,
    deviceRef: task.deviceRefs?.[args[1]],
    isCancelled: () => task.cancelled,
    onProcess: (proc) => {
      currentProc = proc;
      task.currentProc = proc;
    }
  });
  if (task.currentProc === currentProc) task.currentProc = null;
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  if (!res.ok) {
    return {
      ok: false,
      stdout,
      stderr,
      output: trimOutput(`${stdout}${stderr}`),
      error: task.cancelled ? tr("用户取消") : (res.error || stderr || 'ADB command failed')
    };
  }
  return { ok: true, stdout, stderr, output: trimOutput(stdout || stderr || '') };
}

async function runAdbBuffer(task, args, timeoutMs = DEFAULT_TIMEOUT_MS) {
  if (task.cancelled) {
    return { ok: false, error: tr("用户取消"), stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  }
  let currentProc = null;
  const res = await runRuntimeAdb(args, {
    timeoutMs,
    maxBuffer: MAX_SCREENSHOT_BYTES,
    encoding: 'buffer',
    isCancelled: () => task.cancelled,
    onProcess: (proc) => {
      currentProc = proc;
      task.currentProc = proc;
    }
  });
  if (task.currentProc === currentProc) task.currentProc = null;
  const stdout = res.stdout || Buffer.alloc(0);
  const stderr = res.stderr || Buffer.alloc(0);
  if (!res.ok) {
    return {
      ok: false,
      stdout,
      stderr,
      error: task.cancelled ? tr("用户取消") : (bufferToText(stderr) || res.error || 'ADB command failed')
    };
  }
  return { ok: true, stdout, stderr };
}

function runProcess(task, command, args, timeoutMs, cwd = undefined) {
  return new Promise((resolve) => {
    if (task.cancelled) {
      resolve({ ok: false, error: tr("用户取消"), output: '' });
      return;
    }
    const proc = execFile(command, args, { windowsHide: true, timeout: timeoutMs, cwd }, (error, stdout, stderr) => {
      if (task.currentProc === proc) task.currentProc = null;
      if (error) {
        resolve({ ok: false, stdout: stdout || '', stderr: stderr || '', output: trimOutput(`${stdout || ''}${stderr || ''}`), error: stderr || error.message });
      } else {
        resolve({ ok: true, stdout: stdout || '', stderr: stderr || '', output: trimOutput(stdout || stderr || '') });
      }
    });
    task.currentProc = proc;
    proc.stdin?.end?.();
  });
}

async function runExternalScriptStep(task, deviceId, step) {
  const artifactDir = await ensureTaskArtifactDir(task, 'external-scripts');
  const context = {
    adb: getAdbCommand(),
    hdc: isHarmonyDevice(deviceId) ? task.hdcPath : '',
    targetKey: deviceTarget(deviceId),
    artifactDir,
    deviceId,
    scriptPath: String(step.scriptPath || '').trim()
  };
  const scriptPath = context.scriptPath ? path.resolve(replaceStepPlaceholders(context.scriptPath, context)) : '';
  const adapter = String(step.adapter || 'custom').trim();
  let command = String(step.command || '').trim();
  let args = parseCommandArgs(step.args);

  if (!command) {
    if (adapter === 'maestro') {
      command = 'maestro';
      args = args.length > 0 ? args : ['test', scriptPath];
    } else if (scriptPath) {
      const inferred = inferScriptCommand(scriptPath);
      command = inferred.command;
      args = [...(inferred.prefixArgs || []), ...(inferred.includeScriptPath ? [scriptPath] : []), ...args];
    }
  }

  if (!command) return { ok: false, error: 'external_command_required' };
  const workingDir = String(step.workingDir || '').trim()
    ? path.resolve(replaceStepPlaceholders(step.workingDir, { ...context, scriptPath }))
    : (scriptPath ? path.dirname(scriptPath) : undefined);
  const finalCommand = replaceStepPlaceholders(command, { ...context, scriptPath });
  const finalArgs = args.map(arg => replaceStepPlaceholders(arg, { ...context, scriptPath }));
  const timeoutMs = hasUnlimitedExternalScriptTimeout(scriptPath) ? 0 : (step.timeoutMs || LONG_TIMEOUT_MS);
  const result = await runProcess(task, finalCommand, finalArgs, timeoutMs, workingDir);
  const logPath = path.join(artifactDir, `${taskEvidenceFileStem('external', sanitizeName(deviceId), formatStamp(new Date()))}.log`);
  await fs.promises.writeFile(logPath, [
    `adapter=${adapter || 'custom'}`,
    `command=${finalCommand}`,
    `args=${finalArgs.join(' ')}`,
    `cwd=${workingDir || process.cwd()}`,
    '',
    result.output || result.stdout || result.stderr || ''
  ].join('\n'), 'utf8');
  return {
    ...result,
    output: result.output || tr("外部脚本执行完成：{0}", { 0: finalCommand }),
    artifact: logPath
  };
}

function hasUnlimitedExternalScriptTimeout(scriptPath) {
  const ext = path.extname(String(scriptPath || '')).toLowerCase();
  return ext === '.py' || ext === '.sh';
}

function inferScriptCommand(scriptPath) {
  const ext = path.extname(String(scriptPath || '')).toLowerCase();
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return { command: 'node', includeScriptPath: true };
  if (ext === '.py') return { command: 'python', includeScriptPath: true };
  if (ext === '.sh') return { command: 'sh', includeScriptPath: true };
  if (ext === '.bat' || ext === '.cmd') return { command: 'cmd.exe', includeScriptPath: false, prefixArgs: ['/c', scriptPath] };
  if (ext === '.ps1') return { command: 'powershell.exe', includeScriptPath: false, prefixArgs: ['-ExecutionPolicy', 'Bypass', '-File', scriptPath] };
  return { command: scriptPath, includeScriptPath: false };
}

function parseCommandArgs(value) {
  if (Array.isArray(value)) return value.map(item => String(item || '')).filter(Boolean);
  return splitCommandLine(String(value || ''));
}

function splitCommandLine(value) {
  const result = [];
  const text = String(value || '');
  let current = '';
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === quote) {
        quote = '';
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        result.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }
  if (current) result.push(current);
  return result;
}

function replaceStepPlaceholders(value, context) {
  return String(value || '')
    .replace(/\{deviceId\}/g, context.deviceId || '')
    .replace(/\{artifactDir\}/g, context.artifactDir || '')
    .replace(/\{scriptPath\}/g, context.scriptPath || '')
    .replace(/\{adb\}/g, context.adb || '')
    .replace(/\{hdc\}/g, context.hdc || '')
    .replace(/\{targetKey\}/g, context.targetKey || '');
}

function createTask(script, deviceIds, sender, args) {
  const id = `task-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const normalizedScript = normalizeScript(script);
  return {
    id,
    script: normalizedScript,
    scriptName: normalizedScript.name,
    comparison: createRunComparisonIdentity(normalizedScript, args),
    sender,
    status: 'queued',
    createdAt: new Date().toISOString(),
    startedAt: '',
    endedAt: '',
    cancelled: false,
    error: '',
    currentProc: null,
    artifactBaseDir: resolveTaskArtifactBaseDir(args.outputBaseDir),
    artifactDir: '',
    artifactWorkDir: '',
    continueOnError: args.continueOnError ?? normalizedScript.continueOnError ?? true,
    concurrency: args.concurrency || 1,
    completedSteps: 0,
    failedSteps: 0,
    totalSteps: estimateTotalSteps(normalizedScript, deviceIds.length),
    stressSummary: null,
    stressReportPath: '',
    stressResultPath: '',
    logs: [],
    deviceRuns: deviceIds.map(deviceId => ({
      deviceId,
      status: 'queued',
      startedAt: '',
      endedAt: '',
      steps: [],
      stressRounds: [],
      completedRounds: 0,
      failedRounds: 0
    }))
  };
}

async function finishTask(task) {
  killCurrentProcess(task);
  try {
    await finalizeTaskArtifactDir(task);
  } catch (error) {
    task.error = task.error || error.message;
    appendTaskLog(task, tr("产物目录整理失败：{0}", { 0: error.message }));
  }
  activeTasks.delete(task.id);
  const record = publicTask(task);
  const history = [record, ...readHistory().filter(item => item.id !== task.id)].slice(0, MAX_HISTORY);
  writeHistory(history);
  require('./lab-network.cjs').onResult(record);
  if (record.mode === 'stress') stressCheckpoint.acknowledge(checkpointRoot(), record.id, false);
  broadcastState(record);
}

function publicTask(task) {
  if (task?.publicSnapshot) return sanitizePublicTask(task.publicSnapshot);
  if (task && !task.script && task.scriptName) return sanitizePublicTask(task);
  return {
    id: task.id,
    mode: task.script?.mode || 'replay',
    scriptName: task.scriptName,
    ...(task.comparison || {}),
    ...(task.analysisOrigin ? { analysisOrigin: task.analysisOrigin } : {}),
    ...(task.aiTargetDeviceId ? { aiTargetDeviceId: task.aiTargetDeviceId } : {}),
    ...(task.parentTaskId ? { parentTaskId: task.parentTaskId } : {}),
    ...(task.serialTarget ? { serialTarget: task.serialTarget } : {}),
    ...(task.ipTarget ? { ipTarget:task.ipTarget } : {}),
    status: task.status,
    createdAt: task.createdAt,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
    error: task.error || '',
    continueOnError: task.continueOnError,
    concurrency: task.concurrency,
    artifactDir: task.artifactDir || '',
    artifactBaseDir: task.artifactBaseDir || '',
    completedSteps: task.completedSteps,
    failedSteps: task.failedSteps,
    totalSteps: task.totalSteps,
    ...(task.script?.mode === 'stress' && task.script.loop?.durationMs > 0 && {
      stressDurationMs: task.script.loop.durationMs, stressRoundLimit: task.script.loop.count || 0,
    }),
    stressSummary: task.stressSummary || null,
    stressReportPath: task.stressReportPath || '',
    stressResultPath: task.stressResultPath || '',
    logs: (task.logs || []).slice(-80),
    deviceRuns: (task.deviceRuns || []).map(run => ({
      deviceId: run.deviceId,
      comparisonIdentity: deviceComparisonIdentity(run.deviceIdentity),
      ...(task.script?.mode === 'stress' && run.deviceIdentity?.fingerprint && {firmwareBuild:run.deviceIdentity.fingerprint.slice(0,256)}),
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      ...(run.loopProgress && { loopProgress:run.loopProgress }),
      ...(run.loopFailures?.length && { loopFailures:run.loopFailures, loopFailureCount:run.loopFailureCount }),
      completedRounds: run.completedRounds || 0,
      failedRounds: run.failedRounds || 0,
      stressRounds: (run.stressRounds || []).slice(-20).map(round => ({
        ...round,
        steps: (round.steps || []).slice(-20).map(step => ({ ...step }))
      })),
      steps: (run.steps || []).map(step => ({ ...step }))
    }))
  };
}

function createStepRun(step, index) {
  return {
    id: step.id || `step-${index}`,
    index,
    type: step.type,
    label: step.label || getStepTypeLabel(step.type),
    status: 'queued',
    startedAt: '',
    endedAt: '',
    output: '',
    error: '',
    artifact: ''
  };
}

function normalizeScript(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const platform = taskPlatform(source);
  const steps = Array.isArray(source.steps) ? source.steps.map((step, index) => normalizeStep(step, index, platform)).filter(Boolean) : [];
  if (steps.length === 0) throw new Error(tr("脚本至少需要一个步骤"));
  const mode = source.mode === 'stress' || source.type === 'stress' ? 'stress' : 'replay';
  if (steps.some(step=>step.loops!==undefined)) require('./task-loop-model.mjs').validateStepLoops(steps);
  if (steps.some(step=>step.flow!=null))require('./task-visual-flow.cjs').validateFlow(steps,mode);
  return {
    id: String(source.id || `script-${Date.now()}-${Math.random().toString(16).slice(2)}`).trim(),
    name: String(source.name || tr("未命名脚本")).trim().slice(0, 80),
    description: String(source.description || '').trim().slice(0, 500),
    mode,
    ...(platform === 'harmony' ? { targetPlatform: 'harmony' } : {}),
    continueOnError: source.continueOnError !== false,
    loop: normalizeStressLoop(source.loop || source.stress || {}),
    acceptance: normalizeStressAcceptance(source.acceptance || {}),
    report: normalizeStressReport(source.report || {}),
    steps
  };
}

function normalizeStep(raw, index, platform = 'android') {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.type || 'shell').trim();
  const coordinate = platform === 'harmony' ? normalizeHarmonyCoordinate : nullableNumber;
  return {
    id: String(raw.id || `step-${Date.now()}-${index ?? 0}-${Math.random().toString(16).slice(2)}`),
    type,
    ...(type === 'ipControlQuery' ? { ipCommandId: typeof raw.ipCommandId === 'string' ? raw.ipCommandId.slice(0, 43) : '' } : {}),
    ...(type === 'rs232Query' ? {
      rs232CommandId: typeof raw.rs232CommandId === 'string' ? raw.rs232CommandId.slice(0, 43) : '',
      ...(raw.rs232Readback != null ? { rs232Readback: require('./task-rs232-readback.cjs').normalizeReadback(raw) } : {}),
      ...(Object.hasOwn(raw, 'rs232Command') ? { rs232Command: require('./task-rs232.cjs').normalizeTaskRs232Snapshot(raw.rs232Command) } : {}),
    } : {}),
    ...(platform === 'harmony' && raw.longPressMode === 'native' ? { longPressMode: 'native' } : {}),
    label: String(raw.label || getStepTypeLabel(type)).trim().slice(0, 80),
    command: String(raw.command || ''),
    localPath: String(raw.localPath || ''),
    remotePath: String(raw.remotePath || ''),
    keyword: String(raw.keyword || ''),
    regex: String(raw.regex || ''),
    text: String(raw.text || ''),
    textContains: String(raw.textContains || ''),
    resourceId: String(raw.resourceId || ''),
    contentDesc: String(raw.contentDesc || ''),
    className: String(raw.className || ''),
    packageName: String(raw.packageName || '').trim(),
    xpath: String(raw.xpath || raw.path || ''),
    selector: normalizeStepSelector(raw.selector || {}),
    requireUnique: raw.requireUnique === true,
    ...require('./task-recording-guard.mjs').normalizeRecording(raw),
    x: coordinate(raw.x),
    y: coordinate(raw.y),
    endX: coordinate(raw.endX),
    endY: coordinate(raw.endY),
    points: platform === 'harmony' ? normalizeHarmonyPoints(raw.points || raw.curvePoints || raw.pathPoints) : normalizeGesturePoints(raw.points || raw.curvePoints || raw.pathPoints),
    keyCode: String(raw.keyCode || ''),
    baselinePath: String(raw.baselinePath || ''),
    threshold: clampNumber(raw.threshold, 0, 100, 98),
    adapter: String(raw.adapter || 'custom'),
    scriptPath: String(raw.scriptPath || ''),
    args: Array.isArray(raw.args) ? raw.args.map(item => String(item || '')) : String(raw.args || ''),
    workingDir: String(raw.workingDir || ''),
    critical: raw.critical === true,
    outputBaseDir: String(raw.outputBaseDir || ''),
    includeBugreport: raw.includeBugreport === true,
    includeAiSummary: raw.includeAiSummary !== false,
    timeoutMs: clampNumber(raw.timeoutMs, 1000, 600000, DEFAULT_TIMEOUT_MS),
    intervalMs: clampNumber(raw.intervalMs, 500, 60000, 2000),
    durationMs: platform === 'harmony' ? normalizeHarmonyDuration(raw) : clampNumber(raw.durationMs, 100, 600000, 1000),
    continueOnError: raw.continueOnError === true,
    ...(raw.loops!==undefined && { loops:structuredClone(raw.loops) }),
    ...(raw.flow!=null && { flow:structuredClone(raw.flow) })
  };
}

function normalizeStressAcceptance(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const thresholds = source.thresholds && typeof source.thresholds === 'object' ? source.thresholds : {};
  return {
    minSuccessRate: clampNumber(source.minSuccessRate, 0, 100, 100),
    ...(source.failurePolicy === 'min-rate' ? { failurePolicy: 'min-rate' } : {}),
    failOnCrash: source.failOnCrash !== false,
    failOnAnr: source.failOnAnr !== false,
    thresholds: {
      cpu: clampOptionalNumber(thresholds.cpu, 1, 100),
      memory: clampOptionalNumber(thresholds.memory, 1, 100),
      batteryTemp: clampOptionalNumber(thresholds.batteryTemp, 1, 120),
      dataUsed: clampOptionalNumber(thresholds.dataUsed, 1, 100)
    }
  };
}

function normalizeStressReport(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    includeAiSummary: source.includeAiSummary === true,
    includePerformance: source.includePerformance === true
  };
}

function normalizeStepSelector(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    text: String(source.text || '').trim(),
    textContains: String(source.textContains || '').trim(),
    resourceId: String(source.resourceId || '').trim(),
    contentDesc: String(source.contentDesc || '').trim(),
    className: String(source.className || '').trim(),
    packageName: String(source.packageName || '').trim(),
    xpath: String(source.xpath || source.path || '').trim()
  };
}

function appendStressRound(run, round) {
  run.stressRounds.push(round);
  if (run.stressRounds.length > MAX_STRESS_ROUNDS) {
    run.stressRounds.splice(0, run.stressRounds.length - MAX_STRESS_ROUNDS);
  }
}

function appendStressStep(run, round, stepRun) {
  run.steps.push(stepRun);
  if (run.steps.length > MAX_STRESS_STEP_RECORDS) {
    run.steps.splice(0, run.steps.length - MAX_STRESS_STEP_RECORDS);
  }
  round.steps.push(stepRun);
}

function finishStressStep(task, run, stepRun, result) {
  stepRun.status = result.ok ? 'success' : task.cancelled ? 'cancelled' : 'failed';
  stepRun.output = trimOutput(result.output || result.stdout || '');
  stepRun.error = result.error || '';
  stepRun.artifact = result.artifact || '';
  if (result.imageCompare?.currentPath) stepRun.screenshotArtifact = result.imageCompare.currentPath;
  stepRun.endedAt = new Date().toISOString();
  if (result.ok) {
    task.completedSteps += 1;
    appendTaskLog(task, tr("{0} 完成", { 0: stepRun.label }), taskStepLogIdentity(run, stepRun));
  } else {
    task.failedSteps += 1;
    appendTaskLog(task, tr("{0} 失败：{1}", { 0: stepRun.label, 1: stepRun.error || tr("未知错误") }), taskStepLogIdentity(run, stepRun));
  }
}

function shouldStopStressOnFailure(task, step) {
  return task.script.loop?.continueOnError === false || step.critical === true;
}

function evaluatePerformanceSnapshot(snapshot, thresholds = {}) {
  if (!snapshot) return [];
  if (snapshot.platform === 'harmony') return evaluateHarmonyThresholds(snapshot, thresholds);
  const warnings = [];
  const push = (type, label, value, limit) => {
    if (limit && Number.isFinite(value) && value > limit) {
      warnings.push({ type, label, value, limit, fail: true });
    }
  };
  push('cpu', tr("CPU 使用率超限"), Number(snapshot.cpu?.usage), thresholds.cpu);
  push('memory', tr("内存使用率超限"), Number(snapshot.memory?.usage), thresholds.memory);
  push('batteryTemp', tr("电池温度超限"), getSnapshotTemperature(snapshot), thresholds.batteryTemp);
  push('dataUsed', tr("存储空间使用率超限"), getSnapshotDataUsage(snapshot), thresholds.dataUsed);
  return warnings;
}

function getSnapshotTemperature(snapshot) {
  const candidates = [
    snapshot.temperature?.battery,
    snapshot.battery?.temperature,
    snapshot.temperature?.max
  ].map(Number).filter(Number.isFinite);
  return candidates.length > 0 ? Math.max(...candidates) : null;
}

function getSnapshotDataUsage(snapshot) {
  const disks = Array.isArray(snapshot.disks) ? snapshot.disks : [];
  const dataDisk = disks.find(item => item.mount === '/data' || item.filesystem === '/data') || disks.find(item => String(item.mount || '').includes('/data'));
  return Number(dataDisk?.usage);
}

async function startRunLogWindow(task, run, stress) {
  if (!acceptanceLogs.needsWindow(task.script, stress)) return undefined;
  try {
    const deviceId = run.deviceId;
    return await acceptanceLogs.taskLogReader(task, runAdb, withHarmonyTask).begin(deviceId);
  } catch { return null; }
}
async function detectCrashAnr(task, deviceId, acceptance, logWindow) {
  const result = await acceptanceLogs.taskLogReader(task, runAdb, withHarmonyTask).read(logWindow, deviceId);
  const warnings = acceptanceLogs.crashWarnings(result, acceptance, isHarmonyDevice(deviceId));
  return { ok: !warnings.length, warnings };
}

const buildStressSummary = stressCheckpoint.summary;

async function writeStressArtifacts(task, summary) {
  const rootDir = await ensureTaskRootDir(task);
  stressCheckpoint.copyJournal(checkpointRoot(), task, rootDir);
  const resultPath = path.join(rootDir, STRESS_RESULT_FILE);
  const reportPath = path.join(rootDir, STRESS_REPORT_FILE);
  const result = {
    id: task.id,
    scriptName: task.scriptName,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
    status: task.status,
    summary,
    loop: task.script.loop,
    acceptance: task.script.acceptance,
    devices: (task.deviceRuns || []).map(run => ({
      deviceId: run.deviceId,
      status: run.status,
      completedRounds: run.completedRounds || 0,
      failedRounds: run.failedRounds || 0,
      rounds: (run.stressRounds || []).map(round => ({
        index: round.index,
        status: round.status,
        startedAt: round.startedAt,
        endedAt: round.endedAt,
        warnings: round.warnings || [],
        steps: (round.steps || []).map(step => ({
          label: step.label,
          type: step.type,
          status: step.status,
          error: step.error || '',
          artifact: step.artifact || ''
        }))
      }))
    }))
  };
  await fs.promises.writeFile(resultPath, JSON.stringify(result, null, 2), 'utf8');
  const aiSummary = task.script.report?.includeAiSummary ? await buildStressAiSummary(result) : { ok: false, skipped: true, summary: '' };
  await fs.promises.writeFile(reportPath, buildStressReport(result, aiSummary), 'utf8');
  task.stressResultPath = resultPath;
  task.stressReportPath = reportPath;
  appendTaskLog(task, tr("压测报告：{0}", { 0: reportPath }));
}

function buildStressReport(result, aiSummary) {
  const lines = [
    tr("# {0} 自动化压测报告", { 0: result.scriptName }),
    '',
    tr("- 状态：{0}", { 0: result.status }),
    tr("- 开始时间：{0}", { 0: result.startedAt || '-' }),
    tr("- 结束时间：{0}", { 0: result.endedAt || '-' }),
    tr("- 总轮次：{0}", { 0: result.summary.totalRounds }),
    tr("- 成功轮次：{0}", { 0: result.summary.successRounds }),
    tr("- 失败轮次：{0}", { 0: result.summary.failedRounds }),
    tr("- 成功率：{0}%", { 0: result.summary.successRate }),
    tr("- 结论：{0}", { 0: result.summary.passed ? tr("通过") : tr("失败") }),
    result.summary.reason ? tr("- 原因：{0}", { 0: result.summary.reason }) : '',
    '',
    tr("## 设备结果"),
    ''
  ].filter(line => line !== '');

  for (const device of result.devices || []) {
    lines.push(`### ${device.deviceId}`, '');
    lines.push(tr("- 状态：{0}", { 0: device.status }));
    lines.push(tr("- 成功轮次：{0}", { 0: device.completedRounds }));
    lines.push(tr("- 失败轮次：{0}", { 0: device.failedRounds }), '');
  }

  lines.push(tr("## 失败明细"), '');
  const occurrences = (result.summary.failureGroups || []).reduce((n,g)=>n+g.count,0) + (result.summary.ungroupedFailures || 0);
  if (occurrences > (result.summary.failures || []).length) {
    lines.push(tr('共 {0} 项失败，本页仅列前 {1} 项。请在任务详情导出 Excel 查看逐轮记录。', {0:occurrences,1:result.summary.failures.length}), '');
  }
  if ((result.summary.failures || []).length === 0) {
    lines.push(tr("无"), '');
  } else {
    lines.push(tr("| 设备 | 轮次 | 步骤 | 错误 |"));
    lines.push('| --- | --- | --- | --- |');
    for (const failure of result.summary.failures || []) {
      lines.push(`| ${escapeTaskTableCell(failure.deviceId)} | ${failure.round} | ${escapeTaskTableCell(failure.step)} | ${escapeTaskTableCell(failure.error)} |`);
    }
    lines.push('');
  }

  lines.push(tr("## AI 分析"), '');
  if (aiSummary?.ok && aiSummary.summary) {
    lines.push(aiSummary.summary.trim(), '');
  } else if (aiSummary?.skipped) {
    lines.push(aiSummary.skipReason || tr("未启用 AI 分析。"), '');
  } else {
    lines.push(tr("AI 分析失败：{0}", { 0: aiSummary?.error || tr("未知错误") }), '');
  }
  return lines.join('\n');
}

async function buildStressAiSummary(result) {
  const prompt = [
    tr("你是 Android 自动化压测报告分析助手。"),
    tr("只能基于用户提供的结构化压测结果总结，不要臆测未出现的信息。"),
    tr("输出应包含：整体结论、主要失败原因、性能/稳定性风险、下一步建议。")
  ].join('\n');
  const content = JSON.stringify({
    scriptName: result.scriptName,
    status: result.status,
    summary: result.summary,
    devices: result.devices?.map(device => ({
      deviceId: device.deviceId,
      status: device.status,
      completedRounds: device.completedRounds,
      failedRounds: device.failedRounds
    }))
  }, null, 2);
  return normalizeSummary(await aiAnalyze.generateAiSummary({
    systemPrompt: prompt,
    userContent: content,
    timeoutMs: 60000,
    temperature: 0.2
  }));
}

function importStressScript(filePath, scriptArgs = '') {
  const target = String(filePath || '').trim();
  if (!target) throw new Error('file_required');
  if (!fs.existsSync(target)) throw new Error(tr("脚本文件不存在"));
  const ext = path.extname(target).toLowerCase();
  if (ext === '.py' || ext === '.sh') {
    const fileName = path.basename(target);
    return normalizeScript({
      mode: 'stress',
      name: path.basename(target, ext),
      description: tr("导入自 {0}", { 0: fileName }),
      steps: [{
        type: 'externalScript',
        label: tr("执行 {0}", { 0: fileName }),
        adapter: 'custom',
        scriptPath: path.resolve(target),
        args: String(scriptArgs ?? '')
      }]
    });
  }
  if (!['.json', '.yaml', '.yml'].includes(ext)) {
    throw new Error(tr("不支持的脚本格式：{0}", { 0: ext || tr("无扩展名") }));
  }
  const content = fs.readFileSync(target, 'utf8');
  const parsed = ext === '.yaml' || ext === '.yml' ? parseSimpleYaml(content) : JSON.parse(content);
  return normalizeScript({
    ...parsed,
    mode: 'stress',
    name: parsed.name || path.basename(target, ext),
    description: parsed.description || tr("导入自 {0}", { 0: path.basename(target) })
  });
}

function toStressExportScript(script) {
  return {
    version: 1,
    ...(script.targetPlatform === 'harmony' ? { targetPlatform: 'harmony' } : {}),
    name: script.name,
    description: script.description,
    mode: 'stress',
    loop: script.loop,
    acceptance: script.acceptance,
    report: script.report,
    steps: script.steps
  };
}

function parseSimpleYaml(content) {
  const lines = String(content || '').split(/\r?\n/);
  const root = {};
  const stack = [{ indent: -1, value: root }];
  for (const rawLine of lines) {
    const line = rawLine.replace(/\t/g, '  ');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const indent = line.match(/^\s*/)[0].length;
    const text = line.trim();
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = stack[stack.length - 1].value;
    if (text.startsWith('- ')) {
      if (!Array.isArray(parent)) throw new Error(tr("YAML 列表必须位于数组字段下"));
      const itemText = text.slice(2).trim();
      const item = {};
      parent.push(item);
      if (itemText) assignYamlPair(item, itemText);
      stack.push({ indent, value: item });
      continue;
    }
    const { key, value, hasValue } = splitYamlPair(text);
    if (!key) continue;
    if (hasValue) {
      parent[key] = parseYamlScalar(value);
    } else {
      const child = key === 'steps' ? [] : {};
      parent[key] = child;
      stack.push({ indent, value: child });
    }
  }
  return root;
}

function assignYamlPair(target, text) {
  const { key, value, hasValue } = splitYamlPair(text);
  if (!key || !hasValue) return;
  target[key] = parseYamlScalar(value);
}

function splitYamlPair(text) {
  const index = text.indexOf(':');
  if (index < 0) return { key: '', value: '', hasValue: false };
  const key = text.slice(0, index).trim();
  const value = text.slice(index + 1).trim();
  return { key, value, hasValue: value.length > 0 };
}

function parseYamlScalar(value) {
  const text = String(value || '').trim();
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  return text.replace(/^['"]|['"]$/g, '');
}

function readScripts() {
  if (scriptsCache) return scriptsCache;
  try {
    const parsed = JSON.parse(fs.readFileSync(getDataPath(SCRIPTS_FILE), 'utf8'));
    const scripts = Array.isArray(parsed?.scripts) ? parsed.scripts : [];
    scriptsCache = scripts.length > 0 ? scripts : [DEFAULT_SCRIPT];
  } catch {
    scriptsCache = [DEFAULT_SCRIPT];
  }
  return scriptsCache;
}

function writeScripts(scripts) {
  const target = getDataPath(SCRIPTS_FILE);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.${crypto.randomUUID()}.tmp`;
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, JSON.stringify({ version: 1, scripts }, null, 2), 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, target);
    scriptsCache = scripts;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function getHistoryStore() {
  return historyStore ||= require('./task-history-store.cjs').createTaskHistoryStore(app.getPath('userData'), stressCheckpoint.atomicJson,
    id => stressCheckpoint.forgetReview?.(checkpointRoot(), id));
}

function readTaskRecord(taskId) {
  const item = readHistory().find(row => row.id === taskId);
  return getHistoryStore().detail(item);
}

function readHistory() {
  if (!historyCache) historyCache = getHistoryStore().load();
  if (historyRecoveryChecked) return historyCache;
  historyRecoveryChecked = true;
  const known = new Set([...activeTasks.keys(), ...historyCache.map(item => item.id)]);
  const interrupted = recoverStress(known);
  if (interrupted.length) {
    writeHistory([...interrupted, ...historyCache].sort((a, b) => String(b.endedAt).localeCompare(String(a.endedAt))));
    for (const record of interrupted) retireStressCheckpoint(record);
  } else void getHistoryStore().migrateLegacy();
  return historyCache;
}

function writeHistory(history) {
  historyCache = getHistoryStore().write(history);
  historyRecoveryChecked = true;
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

async function ensureTaskArtifactDir(task, subDir) {
  const rootDir = await ensureTaskRootDir(task);
  const dir = path.join(rootDir, subDir);
  await fs.promises.mkdir(dir, { recursive: true });
  return dir;
}

async function ensureTaskRootDir(task) {
  if (!task.artifactWorkDir) {
    const baseDir = task.artifactBaseDir || resolveTaskArtifactBaseDir('');
    task.artifactBaseDir = baseDir;
    task.artifactWorkDir = path.join(baseDir, `_running-${task.id}`);
    task.artifactDir = task.artifactWorkDir;
  }
  await fs.promises.mkdir(task.artifactWorkDir, { recursive: true });
  return task.artifactWorkDir;
}

async function finalizeTaskArtifactDir(task) {
  const workDir = task.artifactWorkDir;
  if (!workDir) return;
  await fs.promises.mkdir(task.artifactBaseDir || resolveTaskArtifactBaseDir(''), { recursive: true });
  const endedAt = task.endedAt ? new Date(task.endedAt) : new Date();
  const finalName = `${sanitizeName(task.scriptName || 'task')}-${formatStamp(endedAt)}`;
  const finalDir = await uniqueDirPath(task.artifactBaseDir || resolveTaskArtifactBaseDir(''), finalName);
  try {
    await fs.promises.rename(workDir, finalDir);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.promises.mkdir(finalDir, { recursive: true });
  }
  rebaseTaskArtifactPaths(task, workDir, finalDir);
  task.artifactDir = finalDir;
  task.artifactWorkDir = '';
}

async function uniqueDirPath(baseDir, name) {
  let candidate = path.join(baseDir, name);
  let index = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(baseDir, `${name}-${index}`);
    index += 1;
  }
  return candidate;
}

function rebaseTaskArtifactPaths(task, fromDir, toDir) {
  const from = path.resolve(fromDir);
  const replacePath = (value) => {
    const text = String(value || '');
    return text ? text.split(from).join(toDir) : text;
  };
  for (const run of task.deviceRuns || []) {
    for (const step of run.steps || []) {
      step.artifact = replacePath(step.artifact);
      step.output = replacePath(step.output);
      if (step.screenshotArtifact) step.screenshotArtifact = replacePath(step.screenshotArtifact);
    }
    for (const round of run.stressRounds || []) {
      for (const step of round.steps || []) {
        step.artifact = replacePath(step.artifact);
        step.output = replacePath(step.output);
        if (step.screenshotArtifact) step.screenshotArtifact = replacePath(step.screenshotArtifact);
      }
    }
  }
  task.stressReportPath = replacePath(task.stressReportPath);
  task.stressResultPath = replacePath(task.stressResultPath);
}

function resolveTaskArtifactBaseDir(outputBaseDir) {
  const explicit = String(outputBaseDir || '').trim();
  if (explicit) return path.resolve(explicit);
  const configured = readTaskCenterPath();
  return configured || path.join(app.getPath('userData'), ARTIFACT_DIR);
}

function readTaskCenterPath() {
  try {
    const settingsFilePath = getDataPath(SETTINGS_FILE);
    if (!fs.existsSync(settingsFilePath)) return '';
    const settings = JSON.parse(fs.readFileSync(settingsFilePath, 'utf8'));
    return String(settings.taskCenterPath || '').trim();
  } catch {
    return '';
  }
}

function getDataPath(fileName) {
  return path.join(app.getPath('userData'), fileName);
}

function killCurrentProcess(task) {
  if (!task.currentProc) return;
  try { task.currentProc.kill(); } catch {}
  task.currentProc = null;
}

function appendTaskLog(task, message, stepIdentity) {
  task.logs.push({ at: new Date().toISOString(), message, ...stepIdentity });
  if (task.logs.length > 120) task.logs.splice(0, task.logs.length - 120);
}

function publishTaskState(change) {
  stateRevision++;
  const win = ctx.getMainWindow?.(), contents = win && !win.isDestroyed() && win.webContents;
  if (typeof contents?.send !== 'function' || contents.isDestroyed?.()) return;
  if (detailFrame && detailFrame === contents.mainFrame) contents.send('task-center:update', { revision: stateRevision, ...change });
  const full = Array.isArray(change.activeTasks);
  if (full) activityRows.clear();
  const rows = [];
  for (const row of change.activeTasks || change.upserts) {
    const previous = activityRows.get(row.id);
    if (!full && previous && activityFields.every(key => previous[key] === row[key])) continue;
    const summary = activityRow(row); activityRows.set(row.id, summary); rows.push(summary);
  }
  if (full || rows.length) contents.send('task-center:activity-update', {
    revision: ++activityRevision, ...(full ? { activeTasks: rows, history: change.history.map(activityRow) } : { upserts: rows })
  });
}

function taskStateSnapshot() {
  return { ok: true, revision: stateRevision, activeTasks: Array.from(activeTasks.values()).map(publicTask), history: readHistory().map(desktopTaskRecord) };
}

function broadcastTask(task) {
  pendingTaskIds.delete(task.id);
  publishTaskState({ upserts: [publicTask(task)] });
}

function broadcastState(task) {
  const history = readHistory();
  publishTaskState({
    ...(task ? { task: history.find(row => row.id === task.id) } : {}),
    activeTasks: Array.from(activeTasks.values()).map(publicTask),
    history: history.map(desktopTaskRecord)
  });
}

function normalizeDeviceIds(value) {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map(item => String(item || '').trim()).filter(Boolean)));
}

function normalizeDeviceId(value) {
  return String(value || '').trim();
}

function getStepTypeLabel(type) {
  return {
    shell: tr("执行 Shell"),
    installApk: tr("安装 APK"),
    pushFile: tr("推送文件"),
    screenshot: tr("截图"),
    imageCompare: tr("截图比对"),
    perfSnapshot: tr("性能采样"),
    tap: tr("点击"),
    longPress: tr("长按"),
    swipe: tr("滑动"),
    input: tr("输入文本"),
    keyevent: tr("按键"),
    waitText: tr("等待文本"),
    assertText: tr("断言文本"),
    inspection: tr("设备巡检"),
    waitLog: tr("等待日志"),
    rs232Query: tr('RS232 协议命令'),
    ipControlQuery: tr('IP Control 只读查询'),
    externalScript: tr("外部脚本"),
    delay: tr("等待")
  }[type] || tr("执行步骤");
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampOptionalNumber(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.max(min, Math.min(max, n));
}

function nullableNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function estimateTotalSteps(script, deviceCount) {
  const loops = script.steps?.some(step=>step.loops?.length);
  if (loops && script.steps.some(step=>step.loops?.some(group=>group.mode!=='count'))) return 0;
  const stepCount = loops ? script.steps.reduce((sum,step)=>
    sum+(step.loops||[]).reduce((n,group)=>n*group.count,1),0) : script.steps?.length || 0;
  if (script.mode !== 'stress') return deviceCount * stepCount;
  if (script.loop?.count === 0 && script.loop?.durationMs > 0) return 0;
  const loopCount = script.loop?.count > 0 ? script.loop.count : 1;
  const perfExtra = script.report?.includePerformance === true ? 1 : 0;
  return deviceCount * loopCount * (stepCount + perfExtra);
}

function trimOutput(value) {
  const text = String(value || '');
  return text.length > MAX_OUTPUT_CHARS ? tr("{0}\n...输出已截断", { 0: text.slice(0, MAX_OUTPUT_CHARS) }) : text;
}

function sanitizeName(value) {
  return String(value || 'device').replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_').slice(0, 80) || 'device';
}

function formatStamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function sleepWithCancel(task, durationMs) {
  return new Promise((resolve, reject) => {
    if (task.cancelled) {
      reject(new Error(tr("用户取消")));
      return;
    }
    const timer = setTimeout(() => {
      clearInterval(check);
      resolve();
    }, durationMs);
    const check = setInterval(() => {
      if (!task.cancelled) return;
      clearTimeout(timer);
      clearInterval(check);
      reject(new Error(tr("用户取消")));
    }, 200);
    check.unref?.();
  });
}

function cleanup() {
  detailFrame = null;
  detailOwner = null;
  activityRows.clear();
  pendingTaskIds.clear();
  rs232RunReviews.clear();
  taskAiBridge.cleanup();
  taskTargets.clear(); reruns.clear();
  for (const controller of inputControllers.values()) controller.abort();
  inputControllers.clear();
  for (const controller of taskLifetimes.values()) controller.abort();
  taskLifetimes.clear();
  if (workerBroadcastTimer) {
    clearTimeout(workerBroadcastTimer);
    workerBroadcastTimer = null;
  }
  for (const task of activeTasks.values()) {
    task.cancelled = true;
    task.status = 'cancelled';
    require('./workbench-activity.cjs').finish(task.id, { status: 'cancelled', detail: tr('用户取消') });
    cancelBridgeInspectionTasks(task.id);
    taskAdmission?.finish(task.id,null);
    releaseTaskSerial(task.id);
    killCurrentProcess(task);
  }
  activeTasks.clear();
  bridgeInspectionTasks.clear();
  if (taskWorker) {
    try { taskWorker.postMessage({ action: 'shutdown' }); } catch {}
    try { taskWorker.terminate(); } catch {}
    taskWorker = null;
  }
}

function saveAiDraft(draft, { origin, targets = [], targetPlatform, deviceId = '' } = {}) {
  const { parseTask } = require('./ai-workspace-schema.cjs');
  const targetId = deviceId || targets[0]?.deviceId || '';
  const platform = targetId ? resolveDeviceRef(targetId, { allowOffline: true }).platform : 'android';
  if (targetPlatform && targetPlatform !== platform || draft.targetPlatform && draft.targetPlatform !== platform) throw new Error(tr('任务与所选设备平台不一致。'));
  const { targetPlatform: _targetPlatform, ...modelDraft } = draft;
  const valid = parseTask(JSON.stringify(modelDraft), { targets, platform });
  valid.steps = materializeAiSteps(valid.steps, targets);
  const aiTargetDeviceId = targets.length ? targets[0].deviceId : '';
  if (targets.length && (typeof aiTargetDeviceId !== 'string' || !/^[A-Za-z0-9_.:[\]-]{1,160}$/.test(aiTargetDeviceId)
    || targets.some(target => target.deviceId !== aiTargetDeviceId))) throw Object.assign(new Error(tr('控件引用已失效或不属于当前设备，请重新读取并选择控件。')), { code: 'TASK_TARGET_INVALID' });
  const analysisOrigin = normalizeTaskOrigin(origin);
  const timestamp = new Date().toISOString();
  const script = { ...normalizeScript({ ...valid, ...(platform === 'harmony' ? { targetPlatform: 'harmony' } : {}), id: `ai-${crypto.randomUUID()}`, continueOnError: false,
    report: { includeAiSummary: false, includePerformance: false } }),
    ...(analysisOrigin ? { analysisOrigin } : {}), ...(aiTargetDeviceId ? { aiTargetDeviceId } : {}), createdAt: timestamp, updatedAt: timestamp };
  writeScripts([script, ...readScripts()]);
  return script;
}

// Never call readHistory() here: it also reconciles checkpoints and writes to disk.
// A cold MCP read opens only the bounded index and the selected private record.
function loadColdAgentHistory() {
  try { historyCache = getHistoryStore().load(true); }
  catch { /* Untrusted, damaged or oversized history must not be opened by an Agent. */ }
}

function listAgentCandidates() {
  if (!historyCache) loadColdAgentHistory();
  const items=(historyCache||[]).filter(row=>typeof row?.id==='string' && /^task-\d+-[a-f\d]{1,32}$/i.test(row.id) &&
    row.id.length<=128 && ['success','failed','cancelled'].includes(row.status)).slice(0,5).map(row=>({
      id:row.id,status:row.status,mode:row.mode==='stress'?'stress':'replay',
      endedAt:Number.isFinite(Date.parse(row.endedAt))?new Date(row.endedAt).toISOString():null,
    }));
  return {selectedId:agentSelection?.id||'',items};
}

function loadAgentRunReview(taskId) {
  if (taskId !== undefined && (typeof taskId !== 'string' || taskId.length > 128 || !/^task-\d+-[a-f\d]{1,32}$/i.test(taskId))) return null;
  if (!historyCache) loadColdAgentHistory();
  const row = historyCache?.find(item => item && typeof item.id === 'string' && item.id.length <= 128 &&
    /^task-\d+-[a-f\d]{1,32}$/i.test(item.id) && ['success','failed','cancelled'].includes(item.status) &&
    (taskId === undefined || item.id === taskId));
  try {
    const record = getHistoryStore().detail(row, true);
    const review = require('./task-protocol-review.cjs').reviewRecord(record);
    return review && { ...review, archive: stressCheckpoint.openReview?.(checkpointRoot(), record),
      support: async (round,targetIndex) => {
        if (!historyCache?.includes(row)) return null;
        const current=getHistoryStore().detail(row,true);
        const archive=roundActions.archiveFor(checkpointRoot(),current,stressCheckpoint);
        return require('./mcp-run-context.cjs').readAgentRoundSupport(current,archive,round,targetIndex);
      },
      isCurrent: () => historyCache?.includes(row) === true };
  } catch { return null; }
}

module.exports = { register, cleanup, setFlightSink, runInlineScript, saveAiDraft, loadAgentRunReview, readTaskRecord, listAgentCandidates,
  inspectQueueDraft, runLabReservation, listLabScripts, getLabProgress,
  isQueueTaskRunning:id=>activeTasks.has(id),
  attachStationQueue(queue) {
    taskAdmission?.dispose();
    taskAdmission = require('./station-admission.cjs').createTaskAdmission(queue,taskId=>{
      const task=activeTasks.get(taskId);
      if (!task || task.cancelled) return;
      // Cooperatively stop future steps. Firmware writes have their own
      // protected coordinator and are never interrupted from this path.
      task.cancelled=true;
      taskLifetimes.get(taskId)?.abort();
      cancelBridgeInspectionTasks(taskId);
      postTaskWorker({action:'cancel',taskId});
    });
  },
  async getStressComparison(reference) {
    const comparison=await compareStress(reference);
    return {origin:'task-run',deviceId:'',title:tr('压测对比'),
      question:tr('请比较两次压测的失败类型和响应时间，指出证据缺口，不要把相关性判定为固件因果。'),
      text:JSON.stringify(comparison)};
  },
  resolveAiTaskTargets: (tokens, owner) => taskTargets.resolve(tokens, owner),
  getRoundEvidence: async reference => {
    const record = await indexedTaskRun(reference.taskId,true);
    return roundActions.roundEvidence(record,roundActions.archiveFor(checkpointRoot(),record,stressCheckpoint),reference);
  },
  getRunEvidence: async taskId => {
    const record = await indexedTaskRun(taskId, true);
    return runEvidence(record, stressCheckpoint.openReview(checkpointRoot(),record));
  } };
