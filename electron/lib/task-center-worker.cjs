const { tr, getLocale, setLocale, withLocale, normalizeLocale } = require('./localization.cjs');
const acceptanceLogs = require('./task-acceptance-window.cjs');
// Task center worker: executes replay and stress tasks away from the Electron main thread.

const { parentPort, workerData } = require('worker_threads');
setLocale(normalizeLocale(workerData?.locale));
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { writeRunManifest, createRunComparisonIdentity, deviceComparisonIdentity } = require('./task-run-manifest.cjs');
const stressCheckpoint = require('./task-stress-checkpoint.cjs');
const {countUnsuccessfulStep,stepOutcome,roundOutcome} = require('./rs232-task-outcomes.mjs');
const { normalizeStressLoop } = require('./task-stress-loop.cjs');
const protocolReview = require('./task-protocol-review.cjs');
const { taskStepLogIdentity, taskEvidenceFileStem, escapeTaskTableCell } = require('./task-step-evidence.cjs');
const { AI_BRIDGE_TOTAL_MS, normalizeSummary } = require('./task-ai-summary-bridge.cjs');
const { isHarmonyDevice, deviceTarget } = require('./device-platform.cjs');
const { resolveDeviceRef } = require('./device-registry.cjs');
const { targetAdbArgs } = require('./device-invocation.cjs');
const { runHdc, runHdcHost } = require('./hdc-runtime.cjs');
const { assertTaskPlatform, taskPlatform } = require('./task-platform.cjs');
const { captureHarmonyLayout, normalizeHarmonyCoordinate, normalizeHarmonyDuration, normalizeHarmonyPoints } = require('./harmony-task-ui.cjs');
const { evaluateHarmonyThresholds } = require('./harmony-quality-data.cjs');
const { withHarmonyTask, findHarmonyNode, executeHarmonyCoreStep, readHarmonyIdentity } = require('./harmony-task-execution.cjs');

const defaultAdbPath = workerData?.adbPath || 'adb';
const defaultArtifactBaseDir = workerData?.defaultArtifactBaseDir || '';
const checkpointRoot = () => workerData?.checkpointRoot;
const SCRIPTS_FILE = 'task-center-scripts.json';
const HISTORY_FILE = 'task-center-history.json';
const SETTINGS_FILE = 'settings.json';
const ARTIFACT_DIR = 'task-center-artifacts';
const DEFAULT_TIMEOUT_MS = 30000;
const LONG_TIMEOUT_MS = 120000;
const MAX_HISTORY = 100;
const MAX_OUTPUT_CHARS = 12000;
const MAX_STRESS_ROUNDS = 1000;
const MAX_STRESS_STEP_RECORDS = 600;
const DEVICE_TEMP_SCREEN = '/sdcard/task-center-screen.png';
const STRESS_REPORT_FILE = 'stress-report.md';
const STRESS_RESULT_FILE = 'stress-result.json';
const DEVICE_REBIND_TIMEOUT_MS = 45000;
const DEVICE_REBIND_INTERVAL_MS = 2000;
const DEVICE_IDENTITY_TIMEOUT_MS = 10000;
const DEVICE_IDENTITY_COMMAND = [
  'echo "android_id=$(settings get secure android_id 2>/dev/null)"',
  'echo "ro_serialno=$(getprop ro.serialno)"',
  'echo "ro_boot_serialno=$(getprop ro.boot.serialno)"',
  'echo "ro_product_model=$(getprop ro.product.model)"',
  'echo "ro_product_device=$(getprop ro.product.device)"',
  'echo "ro_product_name=$(getprop ro.product.name)"',
  'echo "ro_build_display=$(getprop ro.build.display.id)"',
  'echo "ro_hw_revision=$(getprop ro.boot.hardware.revision)"',
  'echo "ro_hwrev=$(getprop ro.boot.hwrev)"',
  'echo "ro_product_manufacturer=$(getprop ro.product.manufacturer)"',
  'echo "ro_build_fingerprint=$(getprop ro.build.fingerprint)"',
  'echo "wifi_mac=$(cat /sys/class/net/wlan0/address 2>/dev/null)"'
].join('; ');
const STRONG_IDENTITY_KEYS = ['androidId', 'wifiMac', 'roBootSerialno', 'roSerialno'];
const WEAK_IDENTITY_KEYS = ['model', 'device', 'manufacturer', 'fingerprint'];
const ADB_DEVICE_STATES = /^(device|offline|unauthorized|recovery|sideload|bootloader|no permissions)(?:\s+(.*))?$/i;

const activeTasks = new Map();
let scriptsCache = null;
let historyCache = null;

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

const bridgeRequests = new Map();
const taskUpdateTimers = new Map();
let bridgeRequestSeq = 0;

let flightCapture=workerData?.flightCapture || '';
parentPort.on('message', (message) => {
  if(message?.type==='flight:capture'){flightCapture=message.token;return;}
  if (message?.type === 'bridge:response') {
    handleBridgeResponse(message);
    return;
  }
  withLocale(message?.locale, () => handleWorkerMessage(message)).catch(error => {
    parentPort.postMessage({ type: 'workerError', error: error.message || tr("任务 Worker 异常") });
  });
});

async function handleWorkerMessage(message) {
  if (message?.action === 'run') {
    const task = prepareTaskForRun({ ...message.task, adbPath: message.task?.adbPath || message.adbPath || defaultAdbPath,
      hdcPath: message.task?.hdcPath || message.hdcPath || '' });
    activeTasks.set(task.id, task);
    sendTaskUpdate(task, true);
    runTask(task).catch(async error => {
      task.status = task.cancelled ? 'cancelled' : 'failed';
      task.error = error.message || tr("任务执行失败");
      task.endedAt = new Date().toISOString();
      appendTaskLog(task, task.error);
      await finishTask(task);
    });
    return;
  }
  if (message?.action === 'cancel') {
    const taskId = String(message.taskId || '').trim();
    const task = activeTasks.get(taskId);
    if (!task) return;
    task.cancelled = true;
    task.status = 'cancelled';
    killCurrentProcess(task);
    sendTaskUpdate(task, true);
    return;
  }
  if (message?.action === 'shutdown') {
    cleanup();
  }
}

function prepareTaskForRun(source) {
  const task = source && typeof source === 'object' ? source : {};
  assertTaskPlatform(task.script, task.serialTarget?.serialOnly || task.ipTarget?.protocolOnly ? [] : (task.deviceRuns || []).map(run => run.deviceId));
  if (task.script.steps.some(step=>step.loops!==undefined)) require('./task-loop-model.mjs').validateStepLoops(task.script.steps);
  task.comparison = createRunComparisonIdentity(task.script, task);
  task.cancelled = task.cancelled === true;
  task.currentProc = null;
  task.procs = new Set();
  task.timers = new Set();
  task.deviceIdentityCache = new Map();
  // The worker's HDC registry can have a different lifetime from the owner.
  // Keep its local execution descriptors separate from the owner's bindings.
  if (task.validateTargets) task.ownerBindings = { ...task.deviceRefs };
  task.logs = Array.isArray(task.logs) ? task.logs : [];
  task.deviceRuns = Array.isArray(task.deviceRuns) ? task.deviceRuns : [];
  task.deviceRuns.forEach(run => {
    run.originalDeviceId = String(run.originalDeviceId || run.deviceId || '').trim();
    run.previousDeviceIds = Array.isArray(run.previousDeviceIds) ? run.previousDeviceIds : [];
  });
  return task;
}

function sendTaskUpdate(task, immediate = false) {
  if (!task?.id) return;
  if (immediate) {
    clearTaskUpdateTimer(task.id);
    parentPort.postMessage({ type: 'progress', task: publicTask(task) });
    return;
  }
  if (taskUpdateTimers.has(task.id)) return;
  const timer = setTimeout(() => {
    taskUpdateTimers.delete(task.id);
    if (activeTasks.has(task.id)) {
      parentPort.postMessage({ type: 'progress', task: publicTask(task) });
    }
  }, 250);
  timer.unref?.();
  taskUpdateTimers.set(task.id, timer);
}

function clearTaskUpdateTimer(taskId) {
  const timer = taskUpdateTimers.get(taskId);
  if (!timer) return;
  clearTimeout(timer);
  taskUpdateTimers.delete(taskId);
}

function requestMain(action, payload = {}, timeoutMs = 120000) {
  const id = `task-bridge-${++bridgeRequestSeq}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      bridgeRequests.delete(id);
      if (action === 'aiSummary') parentPort.postMessage({ type: 'bridge:cancel', id, action, taskId: payload.taskId });
      resolve({ ok: false, error: 'bridge_timeout' });
    }, timeoutMs);
    timer.unref?.();
    bridgeRequests.set(id, { resolve, timer, action, taskId: payload.taskId });
    try {
      parentPort.postMessage({ type: 'bridge:request', id, action, payload, locale: getLocale() });
    } catch (error) {
      clearTimeout(timer);
      bridgeRequests.delete(id);
      resolve({ ok: false, error: error.message || 'bridge_post_failed' });
    }
  });
}

function handleBridgeResponse(message) {
  const pending = bridgeRequests.get(message.id);
  if (!pending) return;
  clearTimeout(pending.timer);
  bridgeRequests.delete(message.id);
  pending.resolve(message.ok ? { ok: true, result: message.result } : { ok: false, error: message.error || 'bridge_failed' });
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
    invoke:async step=>executeStep(task,await resolveRunDeviceId(task,run,step),step,logWindow),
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
      invoke:async step=>executeStep(task,await resolveRunDeviceId(task,run,step),step,logWindow),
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
      const activeDeviceId = await resolveRunDeviceId(task, run, step);
      const result = await executeStep(task, activeDeviceId, step, logWindow);
      stepRun.status = task.cancelled ? 'cancelled' : result.ok ? 'success' : 'failed';
      stepRun.output = trimOutput(result.output || result.stdout || '');
      stepRun.error = result.error || '';
      stepRun.artifact = result.artifact || '';
      if (result.rs232Outcome) stepRun.rs232Outcome = result.rs232Outcome;
      if (result.rs232Cases) stepRun.rs232Cases = result.rs232Cases;
      protocolReview.retain(task, run, stepRun, result);
      if (result.imageCompare?.currentPath) stepRun.screenshotArtifact = result.imageCompare.currentPath;
      stepRun.endedAt = new Date().toISOString();
      if (stepRun.status==='success') {
        task.completedSteps += 1;
        appendTaskLog(task, tr("[{0}] {1} 完成", { 0: run.deviceId, 1: stepRun.label }), taskStepLogIdentity(run, stepRun));
      } else {
        countUnsuccessfulStep(task,stepRun);
        appendTaskLog(task, tr("[{0}] {1} 失败：{2}", { 0: run.deviceId, 1: stepRun.label, 2: stepRun.error || tr("未知错误") }), taskStepLogIdentity(run, stepRun));
        if (task.protocolStopReason || !task.continueOnError && !step.continueOnError) {
          run.status = 'failed';
          break;
        }
      }
    } catch (error) {
      stepRun.status = task.cancelled ? 'cancelled' : 'failed';
      stepRun.error = error.message;
      stepRun.endedAt = new Date().toISOString();
      countUnsuccessfulStep(task,stepRun);
      appendTaskLog(task, tr("[{0}] {1} 异常：{2}", { 0: run.deviceId, 1: stepRun.label, 2: error.message }), taskStepLogIdentity(run, stepRun));
      if (task.protocolStopReason || !task.continueOnError && !step.continueOnError) {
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
    task.error = task.protocolStopReason || summary.reason || tr("压测验收未通过");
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

  while (!task.cancelled && !task.protocolStopReason && roundIndex < maxCount && Date.now() < deadline) {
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
        const activeDeviceId = await resolveRunDeviceId(task, run, step);
        const result = await executeStep(task, activeDeviceId, step, logWindow);
        finishStressStep(task, run, stepRun, result);
        if (!result.ok && (task.protocolStopReason || shouldStopStressOnFailure(task, step))) stopRound = true;
      } catch (error) {
        finishStressStep(task, run, stepRun, { ok: false, error: error.message });
        if (task.protocolStopReason || shouldStopStressOnFailure(task, step)) stopRound = true;
      } finally {
        broadcastTask(task);
      }
    }

    if (!task.cancelled && !local?.stopped && !task.protocolStopReason && task.script.report?.includePerformance === true) {
      const perfStep = createStepRun({ id: `perf-${roundIndex}`, type: 'perfSnapshot', label: tr("轮次性能快照") }, task.script.steps.length);
      perfStep.roundIndex = roundIndex;
      perfStep.status = 'running';
      perfStep.startedAt = new Date().toISOString();
      appendStressStep(run, round, perfStep);
      try {
        const activeDeviceId = await resolveRunDeviceId(task, run, { type: 'perfSnapshot', timeoutMs: DEFAULT_TIMEOUT_MS });
        const result = await capturePerformance(task, activeDeviceId, { timeoutMs: DEFAULT_TIMEOUT_MS });
        finishStressStep(task, run, perfStep, result);
        const warnings = evaluatePerformanceSnapshot(result.snapshot, task.script.acceptance?.thresholds);
        round.warnings.push(...warnings);
      } catch (error) {
        finishStressStep(task, run, perfStep, { ok: false, error: error.message });
      }
    }

    if (!task.cancelled && !local?.stopped && !task.protocolStopReason && (task.script.acceptance?.failOnCrash || task.script.acceptance?.failOnAnr)) {
      try {
        const activeDeviceId = await resolveRunDeviceId(task, run, { type: 'waitLog', timeoutMs: DEFAULT_TIMEOUT_MS });
        const crashResult = await detectCrashAnr(task, activeDeviceId, task.script.acceptance, logWindow);
        if (crashResult.warnings.length > 0) round.warnings.push(...crashResult.warnings);
      } catch (error) {
        const message = error.message || tr("设备重连失败");
        round.warnings.push({ type: 'deviceRebind', label: tr("设备重连失败"), detail: message, fail: true });
        appendTaskLog(task, tr("[{0}] 第 {1} 轮设备重连失败：{2}", { 0: run.deviceId, 1: roundIndex, 2: message }));
      }
    }

    const failed = local?.failed || round.steps.some(step => step.status === 'failed') || round.warnings.some(warning => warning.fail === true);
    round.status = task.cancelled ? 'cancelled' : failed ? 'failed' : 'success';
    round.endedAt = new Date().toISOString();
    if (round.status === 'success') {
      run.completedRounds += 1;
      appendTaskLog(task, tr("[{0}] 第 {1} 轮完成", { 0: run.deviceId, 1: roundIndex }));
    } else if (roundOutcome(round)==='unverified') {
      run.unverifiedRounds=(run.unverifiedRounds||0)+1;
      appendTaskLog(task,tr('未验证'));
    } else if (round.status === 'failed') {
      run.failedRounds += 1;
      appendTaskLog(task, tr("[{0}] 第 {1} 轮失败", { 0: run.deviceId, 1: roundIndex }));
    }
    const row=stressCheckpoint.recordRound(checkpointRoot(), task, run, round);
    if (local && run.stressRounds.length > 20) run.stressRounds.splice(0,run.stressRounds.length-20);
    if(flightCapture)parentPort.postMessage({type:'flight:round',token:flightCapture,runId:task.id,row,
      protocolOnly:Boolean(task.serialTarget?.serialOnly||task.ipTarget?.protocolOnly)});
    if (local?.stopped || round.status === 'failed' && (task.protocolStopReason || loop.continueOnError === false)) {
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

async function executeRs232Query(task, step) {
  if (step.rs232Readback) return executeReadbackCases(task, step);
  const ip = step.type === 'ipControlQuery';
  const response = await requestMain(ip ? 'ipControlQuery' : 'rs232Query', { taskId: task.id, stepId: step.id }, 30000);
  const result = response.ok ? response.result : { ok: false, stopRun: true, error: response.error };
  const error = result?.error || tr('未确认设备返回最终结果。');
  if (!result?.ok && result?.stopRun !== false) task.protocolStopReason = error;
  if (!result) return { ok: false, error };
  const medium = ip ? 'ip-control' : 'rs232';
  const artifactDir = await ensureTaskArtifactDir(task, medium);
  const artifact = path.join(artifactDir, `${medium}-${crypto.randomUUID()}.log`);
  const output = result.output || error;
  await fs.promises.writeFile(artifact, `${output}\n`, { encoding: 'utf8', flag: 'wx' });
  const transactions = result.transactions || [protocolReview.capture({ commandId:ip ? step.ipCommandId : step.rs232CommandId },null,result.status || 'unverified')];
  return { ok: result.ok === true, error: result.ok ? '' : error, output, artifact, rs232Outcome: result.status || 'unverified', transactions };
}

async function executeReadbackCases(task, step) {
  const dir = await ensureTaskArtifactDir(task, 'rs232');
  const artifact = path.join(dir, `rs232-${crypto.randomUUID()}.log`);
  const rows = [], notices = [], transactions = [];
  let status = 'pass', error = '';
  for (let caseIndex = 0; caseIndex < step.rs232Readback.rows.length; caseIndex++) {
    if (task.cancelled) { status = 'unverified'; error = tr('用户取消'); break; }
    const reply = await requestMain('rs232Query', { taskId: task.id, stepId: step.id, caseIndex }, 60000);
    const result = reply.ok && reply.result;
    const observed = result?.observation;
    if (observed) rows.push(observed);
    if (result?.transactions) transactions.push(...result.transactions);
    const message = result?.output || reply.error || tr('未确认设备返回最终结果。');
    await fs.promises.writeFile(artifact, message + '\n', { encoding: 'utf8', flag: caseIndex ? 'a' : 'wx' });
    notices.push(message.split('\n')[0]);
    if (!result?.ok) {
      if (status !== 'fail') status = result?.status === 'fail' ? 'fail' : 'unverified';
      error ||= result?.error || message;
      if (!result || result.stopRun) { task.protocolStopReason = result?.error || message; break; }
      if (task.script.mode === 'stress' ? shouldStopStressOnFailure(task, step) : !step.continueOnError && !task.continueOnError) break;
    }
  }
  return { ok: status === 'pass', error, artifact: notices.length ? artifact : '', rs232Cases: rows, rs232Outcome: status, transactions, output: notices.join('\n') };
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
  if (task.parentTaskId) {
    const inputs = (task.rerunSnapshot?.inputs || []).filter(input => input.stepId === String(step.id));
    for (const expected of inputs) {
      const controller = new AbortController(); task.inputAbortController = controller;
      let current;
      try { current = await require('./task-rerun.cjs').hashInput(expected, { signal: controller.signal }); }
      catch (error) { return { ok: false, error: error.message }; }
      finally { if (task.inputAbortController === controller) task.inputAbortController = null; }
      if (task.cancelled) return { ok: false, error: tr('用户取消') };
      if (current.state !== 'available' || current.sha256 !== expected.sha256) return { ok: false, error: tr('复跑输入文件已改变，未执行该步骤。') };
    }
  }
  const type = step.type;
  if (type === 'rs232Query' || type === 'ipControlQuery') return executeRs232Query(task, step);
  if (isHarmonyDevice(deviceId)) {
    const native = await executeHarmonyCoreStep(task, deviceId, step, sleepWithCancel);
    if (native) return native;
  }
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
    } finally { parentPort.postMessage({ type: 'package-inventory-invalidated', deviceId }); }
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
  const bridge = await requestMain('perfSnapshot', {
    taskId: task.id,
    deviceId,
    timeoutMs: step.timeoutMs || DEFAULT_TIMEOUT_MS
  }, step.timeoutMs || DEFAULT_TIMEOUT_MS + 5000);
  if (!bridge.ok || !bridge.result?.ok) {
    return { ok: false, error: bridge.error || bridge.result?.error || 'performance_snapshot_failed' };
  }
  const snapshot = bridge.result.snapshot;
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
  const outputBaseDir = await ensureTaskArtifactDir(task, 'inspection');
  const bridge = await requestMain('inspection', {
    taskId: task.id,
    deviceId,
    step: {
      includeBugreport: step.includeBugreport === true,
      includeAiSummary: step.includeAiSummary === true
    },
    outputBaseDir
  }, step.timeoutMs || LONG_TIMEOUT_MS * 2);
  if (!bridge.ok || !bridge.result?.ok) {
    return { ok: false, error: bridge.error || bridge.result?.error || 'inspection_failed', code: bridge.result?.code };
  }
  const result = bridge.result.result || {};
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

function createRecorderTask(sender) {
  return {
    id: `recorder-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    sender,
    cancelled: false,
    currentProc: null,
    logs: []
  };
}

async function captureUiSnapshot(task, deviceId, timeoutMs) {
  if (isHarmonyDevice(deviceId)) {
    const snapshot = await withHarmonyTask(task, deviceId, options => captureHarmonyLayout(deviceId, { ...options, timeoutMs }));
    return { nodes: snapshot.nodes.map(toPublicUiNode).slice(0, 300), rawLength: snapshot.rawLength };
  }
  const res = await runAdb(task, ['-s', deviceId, 'shell', 'uiautomator dump /sdcard/window.xml >/dev/null 2>&1 && cat /sdcard/window.xml'], timeoutMs || DEFAULT_TIMEOUT_MS);
  if (!res.ok) return { nodes: [], rawLength: 0, error: res.error || 'uiautomator_dump_failed' };
  const raw = res.stdout || res.output || '';
  const nodes = parseUiNodes(raw)
    .map((node, index) => toPublicUiNode(node, index))
    .filter(node => node.label || node.resourceId || node.contentDesc)
    .slice(0, 300);
  return { nodes, rawLength: raw.length };
}

async function recordStressAction(task, deviceId, args) {
  const action = String(args.action || '').trim();
  const step = buildRecordedStep(action, args);
  if (!step) return { ok: false, error: 'unsupported_record_action' };

  let result = { ok: true, output: tr("已记录") };
  if (['tap', 'longPress', 'swipe', 'input', 'keyevent', 'waitText', 'assertText'].includes(step.type)) {
    result = await executeStep(task, deviceId, step);
  }
  if (!result.ok) return { ok: false, error: result.error || 'record_action_failed', output: result.output || '', step };
  return { ok: true, output: result.output || '', step };
}

function buildRecordedStep(action, args) {
  const node = args.node && typeof args.node === 'object' ? args.node : null;
  if (action === 'tap') {
    const selector = selectorFromRecordedNode(node);
    const point = pointFromRecordedNodeOrArgs(node, args);
    return normalizeStep({
      type: 'tap',
      label: tr("点击 {0}", { 0: node?.label || formatPointLabel(point) }),
      ...selector,
      ...point
    });
  }
  if (action === 'longPress') {
    const selector = selectorFromRecordedNode(node);
    const point = pointFromRecordedNodeOrArgs(node, args);
    return normalizeStep({
      type: 'longPress',
      label: tr("长按 {0}", { 0: node?.label || formatPointLabel(point) }),
      ...selector,
      ...point,
      durationMs: args.durationMs || 800
    });
  }
  if (action === 'waitText' || action === 'assertText') {
    const selector = selectorFromRecordedNode(node);
    const text = String(args.text || node?.text || '').trim();
    const label = text || node?.label || describeSelector(selector);
    return normalizeStep({
      type: action,
      label: action === 'waitText' ? tr("等待 {0}", { 0: label || tr("控件") }) : tr("断言 {0}", { 0: label || tr("控件") }),
      ...(text ? { text } : {}),
      ...selector,
      timeoutMs: args.timeoutMs || DEFAULT_TIMEOUT_MS
    });
  }
  if (action === 'input') {
    return normalizeStep({
      type: 'input',
      label: tr("输入文本"),
      text: String(args.text || '')
    });
  }
  if (action === 'keyevent') {
    return normalizeStep({
      type: 'keyevent',
      label: tr("按键 {0}", { 0: args.keyCode || '' }),
      keyCode: String(args.keyCode || '')
    });
  }
  if (action === 'swipe') {
    const points = normalizeGesturePoints(args.points || args.curvePoints || args.pathPoints);
    return normalizeStep({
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
    return normalizeStep({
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

function rejectConnection(task, message) {
  task.protocolStopReason ||= message || tr('设备连接已变化，请重新核对目标后重试。');
  throw new Error(task.protocolStopReason);
}

async function checkBinding(task, deviceId) {
  const ref = (task.ownerBindings || task.deviceRefs)?.[deviceId];
  if (!ref || !Number.isSafeInteger(ref.generation)) rejectConnection(task);
  const reply = await requestMain('deviceBinding', { taskId:task.id, deviceId }, 5000);
  if (!reply.ok || reply.result?.generation !== ref.generation || reply.result.transportId !== ref.transportId ||
      reply.result.serverSession !== ref.serverSession) rejectConnection(task, reply.error);
  return ref;
}

async function resolveRunDeviceId(task, run, step = {}) {
  if (task.validateTargets && step.type !== 'delay') {
    await checkBinding(task, run.originalDeviceId || run.deviceId);
  }
  if (!isDeviceBoundStep(step)) return run.deviceId;
  if (isHarmonyDevice(run.deviceId)) return resolveHarmonyRunDeviceId(task, run, step);
  run.originalDeviceId = run.originalDeviceId || run.deviceId;
  await ensureRunDeviceIdentity(task, run).catch(() => null);

  const deadline = Date.now() + getDeviceRebindTimeout(step);
  let lastReason = '';
  while (!task.cancelled) {
    const devices = await listOnlineAdbDevices(task);
    if (task.validateTargets) {
      const ref = task.deviceRefs[run.originalDeviceId];
      const matches = devices.filter(device => device.id === run.originalDeviceId);
      const target = matches[0]?.detail.match(/(?:^|\s)transport_id:([1-9]\d{0,19})(?=\s|$)/)?.[1];
      if (!target || matches.length !== 1 || ref.transportId !== target) rejectConnection(task);
      return run.originalDeviceId;
    }
    if (devices.some(device => device.id === run.deviceId)) return run.deviceId;

    const match = await findReboundDevice(task, run, devices);
    if (match?.id) {
      rebindRunDevice(task, run, match.id, match.reason);
      return run.deviceId;
    }
    lastReason = match?.reason || describeOnlineDevices(devices);

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleepWithCancel(task, Math.min(DEVICE_REBIND_INTERVAL_MS, remaining));
  }

  throw new Error(buildDeviceRebindError(run, lastReason));
}

async function resolveHarmonyRunDeviceId(task, run, step) {
  const deadline = Date.now() + getDeviceRebindTimeout(step);
  task.deviceRefs ||= {};
  while (!task.cancelled) {
    const devices = (await require('./device-discovery.cjs').listDevices({
      readAdb: (args, options) => runProcess(task, getAdbCommand(task), args, options.timeoutMs),
      readHdcHost: (args, options) => runHdcHost(args, { ...options, command: task.hdcPath, isCancelled: () => task.cancelled }),
      readHdc: (id, args, options) => runHdc(id, args, { ...options, command: task.hdcPath, isCancelled: () => task.cancelled })
    })).filter(device => device.transport === 'hdc' && device.status === 'device');
    const current = devices.find(device => device.id === run.deviceId);
    if (task.validateTargets && !current) rejectConnection(task);
    if (current) {
      task.deviceRefs[current.id] = resolveDeviceRef(current.id, { deviceRef: current });
      const identity = await readHarmonyIdentity(task, current.id);
      if (run.deviceIdentity?.harmonyUdid && run.deviceIdentity.harmonyUdid !== identity.harmonyUdid) throw new Error(tr('鸿蒙目标身份已变化或无法确认，未继续执行。'));
      run.deviceIdentity = identity;
      return run.deviceId;
    }
    if (run.deviceIdentity?.harmonyUdid) {
      const matched = [];
      for (const device of devices.filter(value => !isDeviceClaimedByAnotherRun(task, run, value.id))) {
        task.deviceRefs[device.id] = resolveDeviceRef(device.id, { deviceRef: device });
        const identity = await readHarmonyIdentity(task, device.id);
        if (identity.harmonyUdid === run.deviceIdentity.harmonyUdid) matched.push(device);
      }
      if (matched.length === 1) { rebindRunDevice(task, run, matched[0].id, tr('鸿蒙设备 UDID 匹配')); return run.deviceId; }
      if (matched.length > 1) throw new Error(tr('多个鸿蒙目标具有相同身份，未自动选择设备。'));
    }
    if (Date.now() >= deadline) break;
    await sleepWithCancel(task, Math.min(DEVICE_REBIND_INTERVAL_MS, deadline - Date.now()));
  }
  throw new Error(tr('鸿蒙目标未连接，或缺少可靠 UDID 无法跨连接恢复；请重新选择原设备后运行。'));
}

function isDeviceBoundStep(step) {
  return !['delay', 'rs232Query', 'ipControlQuery'].includes(String(step?.type || ''));
}

function getDeviceRebindTimeout(step) {
  const stepTimeout = Number(step?.timeoutMs);
  if (Number.isFinite(stepTimeout) && stepTimeout > 0) {
    return Math.max(15000, Math.min(stepTimeout, DEVICE_REBIND_TIMEOUT_MS));
  }
  return DEVICE_REBIND_TIMEOUT_MS;
}

async function ensureRunDeviceIdentity(task, run) {
  if (run.deviceIdentity && hasUsefulIdentity(run.deviceIdentity)) return run.deviceIdentity;
  const identity = await getCachedDeviceIdentity(task, run.deviceId);
  if (identity && hasUsefulIdentity(identity)) {
    run.deviceIdentity = identity;
    return identity;
  }
  return null;
}

async function listOnlineAdbDevices(task) {
  const res = await runAdb(task, ['devices', '-l'], 10000);
  if (!res.ok) return [];
  return parseAdbDeviceRows(res.stdout || res.output || '')
    .filter(device => device.status === 'device')
    .map(device => ({
      id: device.id,
      detail: device.detail || '',
      model: device.detail?.match(/model:([^\s]+)/)?.[1] || ''
    }));
}

function parseAdbDeviceRows(text) {
  const lines = String(text || '').split(/\r?\n/);
  const headerIndex = lines.findIndex(line => line.trim() === 'List of devices attached');
  if (headerIndex < 0) return [];

  return lines.slice(headerIndex + 1)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const [id, ...statusParts] = line.split(/\s+/);
      const match = statusParts.join(' ').match(ADB_DEVICE_STATES);
      if (!id || !match) return null;
      return { id, status: match[1].toLowerCase(), detail: match[2] || '' };
    })
    .filter(Boolean);
}

async function findReboundDevice(task, run, devices) {
  const candidates = devices.filter(device => !isDeviceClaimedByAnotherRun(task, run, device.id));
  if (candidates.length === 0) return { reason: tr("当前没有可用的在线设备") };

  const expected = run.deviceIdentity || await ensureRunDeviceIdentity(task, run).catch(() => null);
  if (expected && hasUsefulIdentity(expected)) {
    const scored = [];
    for (const device of candidates) {
      const identity = await getCachedDeviceIdentity(task, device.id);
      scored.push({ device, identity, ...scoreDeviceIdentity(expected, identity) });
    }

    const strong = scored
      .filter(item => item.strongMatches > 0 && item.strongConflicts === 0)
      .sort((a, b) => b.score - a.score);
    if (strong.length === 1 || (strong.length > 1 && strong[0].score > strong[1].score)) {
      return { id: strong[0].device.id, reason: tr("设备身份匹配") };
    }
    if (strong.length > 1 && strong[0].score === strong[1].score) {
      return { reason: tr("找到多台身份相近的设备，无法唯一匹配") };
    }
  }

  return { reason: tr("无法确认在线设备与原目标为同一台设备；请重新连接原设备，或选择设备后重新运行。{0}", { 0: describeOnlineDevices(candidates) }) };
}

function isDeviceClaimedByAnotherRun(task, run, deviceId) {
  return (task.deviceRuns || []).some(item => item !== run && item.deviceId === deviceId);
}

async function getCachedDeviceIdentity(task, deviceId) {
  if (!deviceId) return null;
  if (!task.deviceIdentityCache) task.deviceIdentityCache = new Map();
  if (task.deviceIdentityCache.has(deviceId)) return task.deviceIdentityCache.get(deviceId);
  const identity = await readDeviceIdentity(task, deviceId);
  task.deviceIdentityCache.set(deviceId, identity);
  return identity;
}

async function readDeviceIdentity(task, deviceId) {
  const res = await runAdb(task, ['-s', deviceId, 'shell', DEVICE_IDENTITY_COMMAND], DEVICE_IDENTITY_TIMEOUT_MS);
  if (!res.ok) return null;
  const raw = parseIdentityOutput(res.stdout || res.output || '');
  return {
    adbId: deviceId,
    androidId: normalizeIdentityValue('androidId', raw.android_id),
    roSerialno: normalizeIdentityValue('roSerialno', raw.ro_serialno),
    roBootSerialno: normalizeIdentityValue('roBootSerialno', raw.ro_boot_serialno),
    model: normalizeIdentityValue('model', raw.ro_product_model),
    device: normalizeIdentityValue('device', raw.ro_product_device),
    product: normalizeIdentityValue('product',raw.ro_product_name),
    displayBuild: normalizeIdentityValue('displayBuild',raw.ro_build_display),
    hardware: normalizeIdentityValue('hardware',raw.ro_hw_revision || raw.ro_hwrev),
    manufacturer: normalizeIdentityValue('manufacturer', raw.ro_product_manufacturer),
    fingerprint: normalizeIdentityValue('fingerprint', raw.ro_build_fingerprint),
    wifiMac: normalizeIdentityValue('wifiMac', raw.wifi_mac)
  };
}

function parseIdentityOutput(output) {
  const result = {};
  String(output || '').split(/\r?\n/).forEach(line => {
    const index = line.indexOf('=');
    if (index <= 0) return;
    result[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  });
  return result;
}

function normalizeIdentityValue(key, value) {
  const normalized = String(value || '').trim();
  if (!normalized) return '';
  const lower = normalized.toLowerCase();
  if (['null', 'unknown', '<unknown>', 'undefined'].includes(lower)) return '';
  if (key === 'androidId' && lower === '9774d56d682e549c') return '';
  if (key === 'wifiMac') {
    if (/^(?:00:){5}00$/.test(lower) || lower === '02:00:00:00:00:00') return '';
    return lower;
  }
  return normalized;
}

function hasUsefulIdentity(identity) {
  return Boolean(identity && getUsefulKeyCount(identity, [...STRONG_IDENTITY_KEYS, ...WEAK_IDENTITY_KEYS]) > 0);
}

function getUsefulKeyCount(identity, keys) {
  return keys.reduce((count, key) => count + (identity?.[key] ? 1 : 0), 0);
}

function scoreDeviceIdentity(expected, candidate) {
  if (!expected || !candidate) return { score: 0, strongMatches: 0, strongConflicts: 0, weakMatches: 0 };
  let score = 0;
  let strongMatches = 0;
  let strongConflicts = 0;
  let weakMatches = 0;

  for (const key of STRONG_IDENTITY_KEYS) {
    if (!expected[key] || !candidate[key]) continue;
    if (expected[key] !== candidate[key]) {
      strongConflicts += 1;
      continue;
    }
    score += 100;
    strongMatches += 1;
  }

  for (const key of WEAK_IDENTITY_KEYS) {
    if (!expected[key] || !candidate[key] || expected[key] !== candidate[key]) continue;
    score += 10;
    weakMatches += 1;
  }

  return { score, strongMatches, strongConflicts, weakMatches };
}

function rebindRunDevice(task, run, nextDeviceId, reason) {
  const previousDeviceId = run.deviceId;
  if (!nextDeviceId || previousDeviceId === nextDeviceId) return;
  run.previousDeviceIds = Array.isArray(run.previousDeviceIds) ? run.previousDeviceIds : [];
  if (previousDeviceId && !run.previousDeviceIds.includes(previousDeviceId)) {
    run.previousDeviceIds.push(previousDeviceId);
  }
  run.deviceId = nextDeviceId;
  appendTaskLog(task, tr("[{0}] 设备重启后已重新识别为 {1}{2}", { 0: previousDeviceId, 1: nextDeviceId, 2: reason ? `（${reason}）` : '' }));
  broadcastTask(task);
}

function describeOnlineDevices(devices) {
  if (!devices || devices.length === 0) return tr("当前没有在线设备");
  return tr("当前在线设备：{0}", { 0: devices.map(device => device.id).join(', ') });
}

function buildDeviceRebindError(run, reason) {
  const original = run.originalDeviceId || run.deviceId;
  const current = run.deviceId || original;
  const prefix = original === current
    ? tr("设备 {0} 重启后未找到", { 0: original })
    : tr("设备 {0} 已切换到 {1}，但当前不可用", { 0: original, 1: current });
  return tr("{0}，无法继续执行{1}", { 0: prefix, 1: reason ? `：${reason}` : '' });
}

async function runAdb(task, args, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const target = args[args.indexOf('-s') + 1];
  if (args.includes('-s') && isHarmonyDevice(target)) return Promise.resolve({ ok: false, error: tr('此鸿蒙步骤未提供原生命令实现，未回退到 ADB。'), output: '' });
  if (!task.validateTargets || args[0] !== '-s') return runProcess(task, getAdbCommand(task), args, timeoutMs);
  const ref = await checkBinding(task, target);
  const result = await runProcess(task, getAdbCommand(task), targetAdbArgs(args,ref), timeoutMs);
  if (!task.cancelled) await checkBinding(task, target);
  return result;
}

function runProcess(task, command, args, timeoutMs, cwd = undefined) {
  return new Promise((resolve) => {
    if (task.cancelled) {
      resolve({ ok: false, error: tr("用户取消"), output: '' });
      return;
    }
    const proc = execFile(command, args, { windowsHide: true, timeout: timeoutMs, cwd }, (error, stdout, stderr) => {
      if (task.currentProc === proc) task.currentProc = null;
      task.procs?.delete?.(proc);
      if (error) {
        resolve({ ok: false, stdout: stdout || '', stderr: stderr || '', output: trimOutput(`${stdout || ''}${stderr || ''}`), error: stderr || error.message });
      } else {
        resolve({ ok: true, stdout: stdout || '', stderr: stderr || '', output: trimOutput(stdout || stderr || '') });
      }
    });
    task.currentProc = proc;
    task.procs?.add?.(proc);
    proc.stdin?.end?.();
  });
}

async function runExternalScriptStep(task, deviceId, step) {
  const artifactDir = await ensureTaskArtifactDir(task, 'external-scripts');
  const context = {
    adb: getAdbCommand(task),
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
      originalDeviceId: deviceId,
      previousDeviceIds: [],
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
  const record = { ...publicTask(task), protocolReview: task.protocolReview || protocolReview.plan(task.script,task.deviceRuns.length) };
  try {
    writeRunManifest(record, { rerunSnapshot: task.rerunSnapshot });
  } catch (error) {
    record.error = [record.error, tr("运行清单保存失败：{0}", { 0: error.message })].filter(Boolean).join('\n');
  }
  cleanupTaskResources(task);
  parentPort.postMessage({ type: 'done', task: record });
}

function publicTask(task) {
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
    runResultPath: task.runResultPath || '',
    completedSteps: task.completedSteps,
    failedSteps: task.failedSteps,
    unverifiedSteps:task.unverifiedSteps||0, cancelledSteps:task.cancelledSteps||0,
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
      originalDeviceId: run.originalDeviceId || run.deviceId,
      previousDeviceIds: Array.isArray(run.previousDeviceIds) ? run.previousDeviceIds.slice(-5) : [],
      comparisonIdentity: deviceComparisonIdentity(run.deviceIdentity),
      ...(task.script?.mode === 'stress' && run.deviceIdentity?.fingerprint && {firmwareBuild:run.deviceIdentity.fingerprint.slice(0,256)}),
      ...(task.script?.mode === 'stress' && run.deviceIdentity?.model && {model:run.deviceIdentity.model.slice(0,128)}),
      ...(task.script?.mode === 'stress' && run.deviceIdentity?.displayBuild && {
        displayBuild:run.deviceIdentity.displayBuild.slice(0,250),product:run.deviceIdentity.product?.slice(0,128),
        hardware:run.deviceIdentity.hardware?.slice(0,64)
      }),
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      ...(run.loopProgress && { loopProgress:run.loopProgress }),
      ...(run.loopFailures?.length && { loopFailures:run.loopFailures, loopFailureCount:run.loopFailureCount }),
      completedRounds: run.completedRounds || 0,
      failedRounds: run.failedRounds || 0, unverifiedRounds:run.unverifiedRounds||0, cancelledRounds:run.cancelledRounds||0,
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
    ...(type === 'ipControlQuery' ? { ipCommandId: typeof raw.ipCommandId === 'string' ? raw.ipCommandId.slice(0,43) : '' } : {}),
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
  protocolReview.retain(task, run, stepRun, result);
  stepRun.status = result.ok ? 'success' : task.cancelled ? 'cancelled' : 'failed';
  stepRun.output = trimOutput(result.output || result.stdout || '');
  stepRun.error = result.error || '';
  stepRun.artifact = result.artifact || '';
  if (result.rs232Outcome) stepRun.rs232Outcome = result.rs232Outcome;
  if (result.rs232Cases) stepRun.rs232Cases = result.rs232Cases;
  if (result.imageCompare?.currentPath) stepRun.screenshotArtifact = result.imageCompare.currentPath;
  stepRun.endedAt = new Date().toISOString();
  if (stepRun.status==='success') {
    task.completedSteps += 1;
    appendTaskLog(task, tr("{0} 完成", { 0: stepRun.label }), taskStepLogIdentity(run, stepRun));
  } else {
    countUnsuccessfulStep(task,stepRun);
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
    const deviceId = await resolveRunDeviceId(task, run, { type: 'waitLog', timeoutMs: DEFAULT_TIMEOUT_MS });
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
    ...(task.serialTarget ? { serialTarget: task.serialTarget } : {}),
    ...(task.ipTarget ? { ipTarget:task.ipTarget } : {}),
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
      failedRounds: run.failedRounds || 0, unverifiedRounds:run.unverifiedRounds||0, cancelledRounds:run.cancelledRounds||0,
      rounds: (run.stressRounds || []).map(round => ({
        index: round.index,
        status: roundOutcome(round),
        startedAt: round.startedAt,
        endedAt: round.endedAt,
        warnings: round.warnings || [],
        steps: (round.steps || []).map(step => ({
          label: step.label,
          type: step.type,
          status: stepOutcome(step),
          error: step.error || '',
          artifact: step.artifact || '',
          ...(step.rs232Outcome ? { rs232Outcome: step.rs232Outcome } : {}),
          ...(step.rs232Cases ? { rs232Cases: step.rs232Cases } : {})
        }))
      }))
    }))
  };
  await fs.promises.writeFile(resultPath, JSON.stringify(result, null, 2), 'utf8');
  const aiSummary = task.script.report?.includeAiSummary && !task.cancelled ? await buildStressAiSummary(result, task.id) : { ok: false, skipped: true, summary: '' };
  await fs.promises.writeFile(reportPath, buildStressReport(result, aiSummary), 'utf8');
  task.stressResultPath = resultPath;
  task.stressReportPath = reportPath;
  appendTaskLog(task, tr("压测报告：{0}", { 0: reportPath }));
}

function buildStressReport(result, aiSummary) {
  const lines = [
    tr("# {0} 自动化压测报告", { 0: result.scriptName }),
    '',
    tr("- 状态：{0}", { 0: result.status==='failed' && !result.summary.failedRounds && result.summary.unverifiedRounds ? tr('未验证') : result.status }),
    tr("- 开始时间：{0}", { 0: result.startedAt || '-' }),
    tr("- 结束时间：{0}", { 0: result.endedAt || '-' }),
    tr("- 总轮次：{0}", { 0: result.summary.totalRounds }),
    tr("- 成功轮次：{0}", { 0: result.summary.successRounds }),
    tr("- 失败轮次：{0}", { 0: result.summary.failedRounds }),
    '- '+tr('未验证轮次')+'：'+result.summary.unverifiedRounds,
    '- '+tr('未执行轮次')+'：'+result.summary.notRunRounds,
    '- '+tr('取消轮次')+'：'+result.summary.cancelledRounds,
    tr("- 成功率：{0}%", { 0: result.summary.successRate }),
    tr("- 结论：{0}", { 0: result.summary.passed ? tr("通过") : !result.summary.failedRounds && result.summary.unverifiedRounds ? tr('未验证') : tr("失败") }),
    result.summary.reason ? tr("- 原因：{0}", { 0: result.summary.reason }) : '',
    '',
    tr("## 设备结果"),
    ''
  ].filter(line => line !== '');

  for (const device of result.devices || []) {
    lines.push(`### ${device.deviceId}`, '');
    lines.push(tr("- 状态：{0}", { 0: device.status }));
    lines.push(tr("- 成功轮次：{0}", { 0: device.completedRounds }));
    lines.push(tr("- 失败轮次：{0}", { 0: device.failedRounds }), '- '+tr('未验证轮次')+'：'+device.unverifiedRounds, '- '+tr('取消轮次')+'：'+device.cancelledRounds,'');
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

async function buildStressAiSummary(result, taskId) {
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
  const bridge = await requestMain('aiSummary', {
    taskId,
    options: {
      systemPrompt: prompt,
      userContent: content,
      timeoutMs: 60000,
      temperature: 0.2
    }
  }, AI_BRIDGE_TOTAL_MS + 5000);
  if (!bridge.ok || !bridge.result?.ok) {
    return { ok: false, error: bridge.error || bridge.result?.error || 'ai_summary_failed' };
  }
  return normalizeSummary(bridge.result.summary) || { ok: false, error: 'ai_summary_empty' };
}

function importStressScript(filePath) {
  const target = String(filePath || '').trim();
  if (!target) throw new Error('file_required');
  if (!fs.existsSync(target)) throw new Error(tr("脚本文件不存在"));
  const content = fs.readFileSync(target, 'utf8');
  const ext = path.extname(target).toLowerCase();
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
  scriptsCache = scripts;
  writeJson(getDataPath(SCRIPTS_FILE), { version: 1, scripts });
}

function readHistory() {
  if (historyCache) return historyCache;
  try {
    const parsed = JSON.parse(fs.readFileSync(getDataPath(HISTORY_FILE), 'utf8'));
    historyCache = Array.isArray(parsed?.history) ? parsed.history.slice(0, MAX_HISTORY) : [];
  } catch {
    historyCache = [];
  }
  return historyCache;
}

function writeHistory(history) {
  historyCache = history.slice(0, MAX_HISTORY);
  writeJson(getDataPath(HISTORY_FILE), { version: 1, history: historyCache });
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
  return defaultArtifactBaseDir || path.join(process.cwd(), ARTIFACT_DIR);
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
  return path.join(defaultArtifactBaseDir || process.cwd(), fileName);
}

function getAdbCommand(task) {
  return task?.adbPath || defaultAdbPath;
}

function killCurrentProcess(task) {
  for (const [id, pending] of bridgeRequests) if (pending.action === 'aiSummary' && pending.taskId === task.id) {
    clearTimeout(pending.timer); bridgeRequests.delete(id);
    parentPort.postMessage({ type: 'bridge:cancel', id, action: pending.action, taskId: task.id });
    pending.resolve({ ok: true, result: { ok: true, summary: { ok: false, cancelled: true, code: 'AI_SEND_CANCELLED' } } });
  }
  task.inputAbortController?.abort();
  if (task.procs) {
    for (const proc of Array.from(task.procs)) {
      try { proc?.kill?.(); } catch {}
    }
    task.procs.clear();
  }
  try { task.currentProc?.kill?.(); } catch {}
  task.currentProc = null;
}

function appendTaskLog(task, message, stepIdentity) {
  task.logs.push({ at: new Date().toISOString(), message, ...stepIdentity });
  if (task.logs.length > 120) task.logs.splice(0, task.logs.length - 120);
}

function broadcastTask(task) {
  sendTaskUpdate(task);
}

function broadcastState() {
  parentPort.postMessage({ type: 'state', activeTasks: Array.from(activeTasks.values()).map(publicTask) });
}

function normalizeDeviceIds(value) {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map(item => String(item || '').trim()).filter(Boolean)));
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
      task.timers?.delete?.(timer);
      task.timers?.delete?.(check);
      resolve();
    }, durationMs);
    const check = setInterval(() => {
      if (!task.cancelled) return;
      clearTimeout(timer);
      clearInterval(check);
      task.timers?.delete?.(timer);
      task.timers?.delete?.(check);
      reject(new Error(tr("用户取消")));
    }, 200);
    task.timers?.add?.(timer);
    task.timers?.add?.(check);
    check.unref?.();
  });
}

function cleanup() {
  for (const task of activeTasks.values()) {
    task.cancelled = true;
    task.status = 'cancelled';
    killCurrentProcess(task);
    cleanupTaskResources(task);
    parentPort.postMessage({ type: 'done', task: publicTask(task) });
  }
  activeTasks.clear();
  bridgeRequests.forEach(pending => {
    clearTimeout(pending.timer);
    pending.resolve({ ok: false, error: 'worker_shutdown' });
  });
  bridgeRequests.clear();
  for (const timer of taskUpdateTimers.values()) clearTimeout(timer);
  taskUpdateTimers.clear();
}

function cleanupTaskResources(task) {
  clearTaskUpdateTimer(task.id);
  if (task.timers) {
    for (const timer of Array.from(task.timers)) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    task.timers.clear();
  }
  killCurrentProcess(task);
}
