const { tr, getLocale } = require('./localization.cjs');
// 性能监控后端：采集设备 CPU/内存/磁盘/电池/温度/FPS/进程快照，并通过 IPC 推送给渲染进程。

const { app, utilityProcess } = require('electron');
const fs = require('fs');
const path = require('path');

const ctx = require('./app-context.cjs');
const vip = require('./vip.cjs');
const { canUseMembershipFeature } = require('./membership-entitlements.cjs');
const aiAnalyze = require('./ai-analyze.cjs');
const { bindSummaryLifetime } = require('./ai-source-lifecycle.cjs');
const { getAdbCommand, runAdb: runRuntimeAdb } = require('./adb-runtime.cjs');
const { isHarmonyDevice } = require('./device-platform.cjs');
const { resolveDeviceRef } = require('./device-registry.cjs');
const { getHdcCommand } = require('./hdc-runtime.cjs');
const { measureForeground, measuredFps, displayRefreshRate } = require('./performance-fps.mjs');

function performanceTarget(deviceId) {
  return isHarmonyDevice(deviceId) ? { deviceRef: resolveDeviceRef(deviceId), hdcPath: getHdcCommand() } : {};
}

// 默认 3 秒采样，减少性能面板数值延后感；1 秒高频仍由会员权限控制。
const DEFAULT_INTERVAL_MS = 3000;
const VIP_MIN_INTERVAL_MS = 1000;
const FREE_MIN_INTERVAL_MS = 5000;
const FREE_HISTORY_LIMIT = 60;
const VIP_HISTORY_LIMIT = 720;
const COMMAND_TIMEOUT_MS = 15000;
// FPS 采样依赖 dumpsys，单独缩短超时，避免帧率命令拖慢基础指标。
const FPS_COMMAND_TIMEOUT_MS = 8000;
const SURFACE_LAYER_CACHE_MS = 10000;
const EXPORT_DIR = 'performance-monitor';
const THRESHOLDS_FILE = 'performance-thresholds.json';

const monitors = new Map();
const historyByDevice = new Map();
const cpuTicksByDevice = new Map();
// 保存帧率上一次采样点，用差值计算当前窗口内 FPS。
const gfxFrameStatsByDevice = new Map();
const surfaceFrameStatsByDevice = new Map();
const surfaceLayerCacheByDevice = new Map();
const lastSnapshotByDevice = new Map();
let currentReportTask = null;
let lastReportTask = null;
let thresholdCache = null;
let traceRuntime, shutdown;
let incidentLogs;
let performanceWorker = null;
let workerRequestSeq = 0;
const workerRequests = new Map();
let updateRevision = 0;

const DEFAULT_THRESHOLDS = {
  cpu: 85,
  memory: 85,
  batteryTemp: 45,
  dataUsed: 90
};

function traces() {
  return traceRuntime ||= require('./performance-trace-ipc.cjs').createTraceIpc({
    ctx,app,runAdb:runRuntimeAdb,resolveDeviceRef,workerPath:getPerformanceWorkerPath,
  });
}

function register(ipcMain, activities) {
  ipcMain.handle('perf:trace',(event,input) => {
    if (shutdown) return { ok: false, code: 'cancelled' };
    return traces().handle(event,input);
  });
  ipcMain.handle('perf:start', async (event, args) => {
    const deviceId = normalizeDeviceId(args?.deviceId);
    if (!deviceId) return { ok: false, error: 'device_required' };
    const current = monitors.get(deviceId);
    const status = await vip.getStatusAsync();
    const isVip = canUseMembershipFeature(status, 'performance');
    const requestedIntervalMs = Number(args?.intervalMs) || DEFAULT_INTERVAL_MS;
    if (!isVip && requestedIntervalMs < FREE_MIN_INTERVAL_MS) {
      return { ok: false, code: 'vip_required', error: tr("3 秒及更高频性能采样为会员专属功能，请先开通会员") };
    }
    const intervalMs = normalizeInterval(args?.intervalMs, isVip);
    if (args?.updateInterval === true) return updateMonitorInterval(current, intervalMs);
    if (args?.binding) {
      try { resolveDeviceRef(deviceId, {deviceRef:args.binding, requireBinding:true}); }
      catch (error) { return {ok:false, error:error.message}; }
      if (monitors.get(deviceId)?.running) return {ok:false,error:tr('已有性能采样正在进行。')};
    } else await stopMonitor(deviceId);
    // Only the main dashboard can request a separate, connection-bound memory tail.
    let logRef;
    const main = args?.includeLogs === true && ctx.getMainWindow?.();
    if (main && !main.isDestroyed() && event?.sender === main.webContents && event.senderFrame && event.senderFrame === main.webContents.mainFrame) {
      try { logRef = resolveDeviceRef(deviceId, {deviceRef:args.logBinding, requireBinding:true}); }
      catch { /* Logs are optional; a failed binding must not fall back to a different device. */ }
    }
    const monitor = {
      deviceId,
      ...performanceTarget(deviceId),
      intervalMs,
      includeProcesses: isVip && args?.includeProcesses !== false,
      vip: isVip,
      running: true,
      startedAt: new Date().toISOString(),
      inFlight: false
    };
    monitors.set(deviceId, monitor);
    monitor.activity = activities?.begin('performance', tr('性能采样'), deviceId, async () => {
      if (monitors.get(deviceId) !== monitor) return { ok:false };
      await stopMonitor(deviceId);
      if (!monitors.has(deviceId)) broadcastUpdate(deviceId, { ok:true, running:false });
      return { ok:true };
    }, undefined, {intervalMs,includeProcesses:monitor.includeProcesses});
    const workerResult = await requestWorker('start', {
      deviceId,
      intervalMs,
      includeProcesses: monitor.includeProcesses,
      startedAt: monitor.startedAt,
      thresholds: readThresholds(),
      ...performanceTarget(deviceId),
      adbPath: getAdbCommand()
    }, 3000);
    if (!workerResult.ok) {
      if (monitors.get(deviceId) === monitor) {
        monitors.delete(deviceId);
        monitor.activity?.finish('failed');
        if (workerResult.error === 'worker_timeout') postWorker('stop', { deviceId });
      }
      return { ok: false, error: workerResult.error || tr("性能采样 Worker 启动失败") };
    }
    if (logRef && !shutdown && monitors.get(deviceId) === monitor && monitor.running) {
      try {
        const ref = resolveDeviceRef(deviceId, {deviceRef:logRef, requireBinding:true});
        incidentLogs ||= require('./performance-log-buffer.cjs').performanceLogs;
        monitor.includeLogs = incidentLogs.start(ref);
      } catch { monitor.includeLogs = false; }
    }
    return { ok: true, deviceId, intervalMs, vip: isVip, includeLogs: monitor.includeLogs === true };
  });

  ipcMain.handle('perf:stop', async (event, args) => {
    const deviceId = normalizeDeviceId(args?.deviceId);
    if (!deviceId) return { ok: false, error: 'device_required' };
    const stopped = await stopMonitor(deviceId);
    return { ok: true, stopped };
  });

  ipcMain.handle('perf:snapshot', async (event, args) => {
    const deviceId = normalizeDeviceId(args?.deviceId);
    if (!deviceId) return { ok: false, error: 'device_required' };
    const status = await vip.getStatusAsync();
    try {
      const isVip = canUseMembershipFeature(status, 'performance');
      const snapshot = await collectSnapshot(deviceId, isVip, { timeoutMs: 12000 });
      if (snapshot.sampleError) return { ok: false, error: snapshot.sampleError };
      appendHistory(deviceId, snapshot, isVip);
      return { ok: true, snapshot, historyLimit: historyLimit(isVip) };
    } catch (error) {
      return { ok: false, error: error.message || 'snapshot_failed' };
    }
  });

  ipcMain.handle('perf:history', async (event, args) => {
    const deviceId = normalizeDeviceId(args?.deviceId);
    if (!deviceId) return { ok: false, error: 'device_required' };
    return { ok: true, history: historyByDevice.get(deviceId) || [] };
  });

  ipcMain.handle('perf:state', async (event, args) => {
    const deviceId = normalizeDeviceId(args?.deviceId);
    const monitor = deviceId ? monitors.get(deviceId) : null;
    return {
      ok: true,
      monitor: publicMonitor(monitor),
      revision: updateRevision,
      monitors: Array.from(monitors.values()).map(publicMonitor),
      history: deviceId ? historyByDevice.get(deviceId) || [] : []
    };
  });

  ipcMain.handle('perf:export', async (event, args) => withVip(async () => {
    const deviceId = normalizeDeviceId(args?.deviceId);
    if (!deviceId) return { ok: false, error: 'device_required' };
    const history = historyByDevice.get(deviceId) || [];
    if (history.length === 0) return { ok: false, error: 'no_history' };
    const outputPath = await writeExport(deviceId, history, args?.outputPath, args?.outputBaseDir);
    return { ok: true, path: outputPath, count: history.length };
  }));

  ipcMain.handle('perf:report', async (event, args) => withVip(async () => {
    if (currentReportTask) {
      return { ok: false, error: tr("已有性能报告正在生成，请等待完成") };
    }
    const deviceId = normalizeDeviceId(args?.deviceId);
    if (!deviceId) return { ok: false, error: 'device_required' };
    const history = [...(historyByDevice.get(deviceId) || [])];
    if (history.length === 0) return { ok: false, error: 'no_history' };
    const task = {
      id: `perf-report-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      deviceId,
      sender: event.sender,
      status: 'running',
      startedAt: new Date().toISOString(),
      progress: { percent: 5, message: tr("准备性能报告") },
      result: null
    };
    currentReportTask = task;
    lastReportTask = publicReportTask(task);
    sendReportProgress(task);
    runReportTask(task, {
      deviceId,
      history,
      outputPath: args?.outputPath,
      outputBaseDir: args?.outputBaseDir,
      includeAiSummary: args?.includeAiSummary === true
    });
    return { ok: true, task: publicReportTask(task) };
  }));

  ipcMain.handle('perf:reportState', async (event, args) => {
    const deviceId = normalizeDeviceId(args?.deviceId);
    const task = currentReportTask ? publicReportTask(currentReportTask) : lastReportTask;
    if (deviceId && task?.deviceId && task.deviceId !== deviceId) {
      return { ok: true, task: null };
    }
    return { ok: true, task: task || null };
  });

  ipcMain.handle('perf:getThresholds', async () => {
    return { ok: true, thresholds: readThresholds() };
  });

  ipcMain.handle('perf:setThresholds', async (event, args) => withVip(async () => {
    const next = {
      ...readThresholds(),
      ...sanitizeThresholds(args?.thresholds || {})
    };
    writeThresholds(next);
    postWorker('updateThresholds', { thresholds: next });
    return { ok: true, thresholds: next };
  }));
}

async function updateMonitorInterval(monitor, intervalMs) {
  if (!monitor?.running || monitor.changingInterval) return { ok: false };
  const { deviceId, startedAt } = monitor;
  monitor.changingInterval = true;
  try {
    const result = await requestWorker('setInterval', { deviceId, startedAt, intervalMs }, 3000);
    if (!monitor.running || monitors.get(deviceId) !== monitor) return { ok: false };
    if (!result.ok) {
      // A timed-out message may still reach the worker. Restore the acknowledged interval in FIFO order.
      if (result.error === 'worker_timeout') postWorker('setInterval', { deviceId, startedAt, intervalMs: monitor.intervalMs });
      return result;
    }
    monitor.intervalMs = intervalMs;
    broadcastUpdate(deviceId, { ok: true, running: true, intervalMs });
    return { ok: true, deviceId, intervalMs };
  } finally {
    monitor.changingInterval = false;
  }
}

async function withVip(action) {
  const status = await vip.getStatusAsync();
  if (!canUseMembershipFeature(status, 'performance')) {
    return { ok: false, code: 'vip_required', error: tr("VIP 会员专属功能，请先开通会员") };
  }
  try {
    return await action(status);
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function runReportTask(task, options) {
  const lifetime = bindSummaryLifetime(task);
  try {
    const result = await writeReport(
      options.deviceId,
      options.history,
      options.outputPath,
      options.outputBaseDir,
      options.includeAiSummary,
      (progress) => updateReportProgress(task, progress),
      lifetime.signal
    );
    const payload = { ok: true, path: result.path, aiSummary: result.aiSummary, count: options.history.length };
    task.status = 'success';
    task.progress = { percent: 100, message: tr("性能报告已生成") };
    task.result = payload;
    lastReportTask = publicReportTask(task);
    sendReportDone(task, payload);
  } catch (error) {
    const payload = { ok: false, error: error.message || tr("性能报告生成失败") };
    task.status = 'failed';
    task.progress = { percent: 100, message: tr("性能报告生成失败") };
    task.result = payload;
    lastReportTask = publicReportTask(task);
    sendReportDone(task, payload);
  } finally {
    lifetime.dispose();
    if (currentReportTask === task) currentReportTask = null;
  }
}

function updateReportProgress(task, progress) {
  task.progress = {
    percent: Math.max(0, Math.min(100, Number(progress?.percent) || 0)),
    message: String(progress?.message || tr("正在生成性能报告"))
  };
  task.status = 'running';
  lastReportTask = publicReportTask(task);
  sendReportProgress(task);
}

async function collectSnapshot(deviceId, includeProcesses, options = {}) {
  const normalizedDeviceId = normalizeDeviceId(deviceId);
  if (!normalizedDeviceId) throw new Error('device_required');
  const target = options.deviceRef && !isHarmonyDevice(normalizedDeviceId)
    ? { deviceRef: resolveDeviceRef(normalizedDeviceId, {deviceRef:options.deviceRef,requireBinding:true}) }
    : performanceTarget(normalizedDeviceId);
  const result = await requestWorker('snapshot', {
    deviceId: normalizedDeviceId,
    includeProcesses: includeProcesses === true,
    forceHeavy: options.includeFps !== false,
    captureId: options.captureId,
    thresholds: readThresholds(),
    ...target,
    adbPath: getAdbCommand()
  }, options.timeoutMs || 12000);
  if (isHarmonyDevice(normalizedDeviceId) && resolveDeviceRef(normalizedDeviceId).generation !== target.deviceRef.generation) throw new Error(tr('设备连接已变化，请重新开始采样。'));
  if (result.ok && result.snapshot) return result.snapshot;
  if (options.fallbackToLegacy === true) {
    if (isHarmonyDevice(normalizedDeviceId)) return require('./harmony-metrics.cjs').collectHarmonySnapshot(normalizedDeviceId, { ...options, includeProcesses });
    return collectSnapshotLegacy(normalizedDeviceId, includeProcesses, options);
  }
  throw new Error(result.error || 'snapshot_failed');
}

async function collectSnapshotLegacy(deviceId, includeProcesses, options = {}) {
  const previousSnapshot = options.previousSnapshot || lastSnapshotByDevice.get(deviceId) || null;
  const includeFps = options.includeFps !== false;
  const [cpu, meminfo, df, battery, thermal, top, fps] = await Promise.all([
    runAdb(['-s', deviceId, 'shell', 'cat', '/proc/stat']),
    runAdb(['-s', deviceId, 'shell', 'cat', '/proc/meminfo']),
    runAdb(['-s', deviceId, 'shell', 'df', '-k']),
    runAdb(['-s', deviceId, 'shell', 'dumpsys', 'battery']),
    runAdb(['-s', deviceId, 'shell', 'dumpsys', 'thermalservice']),
    includeProcesses ? runTop(deviceId) : Promise.resolve({ ok: true, stdout: '' }),
    // FPS 采样失败不影响基础性能指标。
    includeFps ? collectFps(deviceId).catch(error => buildEmptyFps(error.message)) : Promise.resolve(previousSnapshot?.fps || buildEmptyFps(''))
  ]);
  const snapshot = {
    timestamp: Date.now(),
    deviceId,
    cpu: parseCpu(deviceId, cpu.stdout),
    memory: parseMeminfo(meminfo.stdout),
    disk: parseDisk(df.stdout),
    battery: parseBattery(battery.stdout),
    thermal: parseThermal(thermal.stdout),
    fps,
    processes: includeProcesses ? parseTop(top.stdout) : previousSnapshot?.processes || [],
    warnings: []
  };
  snapshot.warnings = buildWarnings(snapshot, readThresholds());
  return snapshot;
}

async function runTop(deviceId) {
  const preferred = await runAdb(['-s', deviceId, 'shell', 'top', '-b', '-n', '1', '-m', '12']);
  if (preferred.ok && preferred.stdout.trim()) return preferred;
  return runAdb(['-s', deviceId, 'shell', 'toybox', 'top', '-b', '-n', '1', '-m', '12']);
}

function parseCpu(deviceId, text) {
  const line = String(text || '').split(/\r?\n/).find(item => item.startsWith('cpu '));
  if (!line) return { usage: null };
  const parts = line.trim().split(/\s+/).slice(1).map(value => Number(value) || 0);
  const idle = (parts[3] || 0) + (parts[4] || 0);
  const total = parts.reduce((sum, value) => sum + value, 0);
  const prev = cpuTicksByDevice.get(deviceId);
  cpuTicksByDevice.set(deviceId, { idle, total });
  if (!prev) return { usage: null };
  const totalDelta = total - prev.total;
  const idleDelta = idle - prev.idle;
  const usage = totalDelta > 0 ? Math.max(0, Math.min(100, (1 - idleDelta / totalDelta) * 100)) : null;
  return { usage: usage == null ? null : Number(usage.toFixed(1)) };
}

function parseMeminfo(text) {
  const values = {};
  String(text || '').split(/\r?\n/).forEach(line => {
    const match = line.match(/^(\w+):\s+(\d+)/);
    if (match) values[match[1]] = Number(match[2]);
  });
  const total = values.MemTotal || 0;
  const available = values.MemAvailable || values.MemFree || 0;
  const used = Math.max(0, total - available);
  return {
    totalKb: total,
    usedKb: used,
    availableKb: available,
    usage: total ? Number((used / total * 100).toFixed(1)) : null
  };
}

function parseDisk(text) {
  const rows = String(text || '').split(/\r?\n/).slice(1).map(line => line.trim()).filter(Boolean);
  return rows.map(line => {
    const parts = line.split(/\s+/);
    const usedPct = firstPercent(parts);
    return {
      filesystem: parts[0] || '',
      sizeKb: Number(parts[1]) || 0,
      usedKb: Number(parts[2]) || 0,
      availableKb: Number(parts[3]) || 0,
      usage: usedPct,
      mount: parts[parts.length - 1] || ''
    };
  });
}

function parseBattery(text) {
  const level = firstNumber(text, /level:\s*(\d+)/i);
  const temperatureRaw = firstNumber(text, /temperature:\s*(\d+)/i);
  const present = /present:\s*true/i.test(String(text || ''));
  return {
    present,
    level: present ? level : null,
    status: firstText(text, /status:\s*(\d+)/i),
    plugged: firstText(text, /plugged:\s*(\d+)/i),
    health: firstText(text, /health:\s*(\d+)/i),
    temperature: present && temperatureRaw ? Number((temperatureRaw / 10).toFixed(1)) : null
  };
}

function parseThermal(text) {
  const sensors = [];
  String(text || '').split(/\r?\n/).forEach(line => {
    const status = firstNumber(line, /mStatus=(\d+)/);
    const value = firstNumber(line, /mValue=([0-9.]+)/);
    const name = firstText(line, /mName=([^,\]\s]+)/);
    if (value != null || name) sensors.push({ name: name || 'thermal', value, status });
  });
  const hottest = sensors.reduce((max, item) => item.value != null && item.value > max ? item.value : max, null);
  return { sensors: sensors.slice(0, 12), hottest };
}

function parseTop(text) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const headerIndex = lines.findIndex(line => /PID/i.test(line) && /CPU|%CPU/i.test(line));
  if (headerIndex < 0) return [];
  const header = lines[headerIndex].split(/\s+/);
  const cpuIndex = header.findIndex(item => /%?CPU/i.test(item));
  const memIndex = header.findIndex(item => /%?MEM/i.test(item));
  const pidIndex = header.findIndex(item => item === 'PID');
  return lines.slice(headerIndex + 1, headerIndex + 13).map(line => {
    const parts = line.split(/\s+/);
    return {
      pid: parts[pidIndex] || parts[0] || '',
      cpu: parseFloat(String(parts[cpuIndex] || '0').replace('%', '')) || 0,
      memory: parseFloat(String(parts[memIndex] || '0').replace('%', '')) || 0,
      name: parts.slice(Math.max(header.length - 1, 0)).join(' ') || parts[parts.length - 1] || ''
    };
  }).filter(item => item.pid);
}

// 采集前台应用 FPS 与 SurfaceFlinger 合成 FPS。
async function collectFps(deviceId) {
  const foreground = await getForegroundApp(deviceId);
  const [foregroundFps, surfaceFlingerFps] = await Promise.all([
    collectForegroundFps(deviceId, foreground),
    collectSurfaceFlingerFps(deviceId, foreground)
  ]);
  return {
    foreground: foregroundFps,
    surfaceFlinger: surfaceFlingerFps
  };
}

function buildEmptyFps(error) {
  return {
    foreground: { fps: null, packageName: '', activityName: '', error: error || '' },
    surfaceFlinger: { fps: null, layer: '', refreshRate: null, error: error || '' }
  };
}

async function getForegroundApp(deviceId) {
  const res = await runAdb(['-s', deviceId, 'shell', 'dumpsys', 'window'], FPS_COMMAND_TIMEOUT_MS);
  if (!res.ok) return { packageName: '', activityName: '', component: '', error: res.error || res.stderr || '' };
  return parseForegroundWindow(res.stdout);
}

function parseForegroundWindow(text) {
  const lines = String(text || '').split(/\r?\n/);
  const preferred = [
    /mCurrentFocus=.*?([A-Za-z0-9_.]+)\/([A-Za-z0-9_.$]+)\b/,
    /topResumedActivity=.*?([A-Za-z0-9_.]+)\/([A-Za-z0-9_.$]+)\b/,
    /mFocusedApp=.*?([A-Za-z0-9_.]+)\/([A-Za-z0-9_.$]+)\b/
  ];
  for (const regex of preferred) {
    for (const line of lines) {
      const match = line.match(regex);
      if (match) {
        const packageName = match[1];
        const activityName = normalizeActivityName(packageName, match[2]);
        return { packageName, activityName, component: `${packageName}/${activityName}` };
      }
    }
  }
  return { packageName: '', activityName: '', component: '' };
}

async function collectForegroundFps(deviceId, foreground) {
  if (!foreground.packageName) {
    gfxFrameStatsByDevice.delete(deviceId);
    return { fps: null, ...foreground, source: 'window' };
  }
  const res = await runAdb(['-s', deviceId, 'shell', 'dumpsys', 'gfxinfo', foreground.packageName, 'framestats'], FPS_COMMAND_TIMEOUT_MS);
  if (!res.ok) {
    gfxFrameStatsByDevice.delete(deviceId);
    return { fps: null, ...foreground, source: 'gfxinfo', error: res.error || res.stderr || '' };
  }
  return {
    ...measureForeground(gfxFrameStatsByDevice, deviceId, foreground.packageName, res.stdout),
    ...foreground,
    source: 'gfxinfo'
  };
}

async function collectSurfaceFlingerFps(deviceId, foreground) {
  const layer = await getSurfaceLayer(deviceId, foreground);
  if (!layer) {
    const res = await runAdb(['-s', deviceId, 'shell', 'dumpsys', 'SurfaceFlinger', '--latency'], FPS_COMMAND_TIMEOUT_MS);
    const framePeriodNs = res.ok ? parseFramePeriod(res.stdout) : null;
    const refreshRate = framePeriodToFps(framePeriodNs);
    return {
      fps: null,
      layer: '',
      refreshRate,
      framePeriodMs: framePeriodNs ? Number((framePeriodNs / 1e6).toFixed(2)) : null,
      state: 'refresh_rate',
      source: 'surfaceflinger'
    };
  }
  const res = await runAdb(['-s', deviceId, 'shell', 'dumpsys', 'SurfaceFlinger', '--latency', layer], FPS_COMMAND_TIMEOUT_MS);
  if (!res.ok) {
    return { fps: null, layer, refreshRate: null, source: 'surfaceflinger', error: res.error || res.stderr || '' };
  }
  return parseSurfaceLatency(deviceId, layer, res.stdout);
}

async function getSurfaceLayer(deviceId, foreground) {
  const packageName = foreground.packageName || '';
  const cached = surfaceLayerCacheByDevice.get(deviceId);
  if (cached && cached.packageName === packageName && Date.now() - cached.updatedAt < SURFACE_LAYER_CACHE_MS) {
    return cached.layer;
  }
  const res = await runAdb(['-s', deviceId, 'shell', 'dumpsys', 'SurfaceFlinger', '--list'], FPS_COMMAND_TIMEOUT_MS);
  if (!res.ok) return '';
  const layer = pickSurfaceLayer(parseSurfaceLayers(res.stdout), foreground);
  surfaceLayerCacheByDevice.set(deviceId, { packageName, layer, updatedAt: Date.now() });
  return layer;
}

function parseSurfaceLayers(text) {
  return String(text || '').split(/\r?\n/)
    .map(line => line.trim())
    .map(line => {
      const requested = line.match(/^RequestedLayerState\{(.+?#[0-9]+)/);
      return requested ? requested[1].trim() : line;
    })
    .filter(Boolean);
}

function pickSurfaceLayer(layers, foreground) {
  const packageName = String(foreground.packageName || '').toLowerCase();
  const activityName = String(foreground.activityName || '').toLowerCase();
  const activitySimple = activityName.split('.').filter(Boolean).pop() || '';
  let best = { layer: '', score: 0 };
  layers.forEach(layer => {
    const lower = layer.toLowerCase();
    let score = 0;
    if (packageName && lower.includes(packageName)) score += 60;
    if (activityName && lower.includes(activityName)) score += 30;
    if (activitySimple && lower.includes(activitySimple)) score += 10;
    if (!/\s/.test(layer)) score += 8;
    if (/inputsink|activityrecord|statusbar|navigationbar|taskbar|wallpaper|sprite/i.test(layer)) score -= 40;
    if (score > best.score) best = { layer, score };
  });
  return best.score > 0 ? best.layer : '';
}

function parseSurfaceLatency(deviceId, layer, text) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const framePeriodNs = parseFramePeriod(text);
  const timestamps = lines.slice(1)
    .map(line => line.split(/\s+/).map(value => Number(value)))
    .filter(parts => parts.length >= 3)
    .map(parts => parts[1])
    .filter(value => Number.isFinite(value) && value > 0 && value < 2 ** 63)
    .sort((a, b) => a - b);
  const prev = surfaceFrameStatsByDevice.get(deviceId);
  const fresh = prev?.layer === layer ? timestamps.filter(value => value > prev.lastPresentNs) : [];
  if (timestamps.length) surfaceFrameStatsByDevice.set(deviceId, { layer, lastPresentNs: timestamps.at(-1) });
  else surfaceFrameStatsByDevice.delete(deviceId);
  const elapsed = fresh.at(-1) - fresh[0];
  const fps = elapsed > 0 ? roundFps((fresh.length - 1) * 1e9 / elapsed) : null;
  const refreshRate = framePeriodToFps(framePeriodNs);
  return {
    fps, rawFps: fps, frames: fresh.length,
    state: fps == null ? 'idle' : 'active',
    layer,
    refreshRate,
    framePeriodMs: framePeriodNs ? Number((framePeriodNs / 1e6).toFixed(2)) : null,
    source: 'surfaceflinger'
  };
}

function parseFramePeriod(text) {
  const first = String(text || '').split(/\r?\n/).map(line => line.trim()).find(Boolean);
  const value = Number(first);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function framePeriodToFps(framePeriodNs) {
  return framePeriodNs ? roundFps(1e9 / framePeriodNs) : null;
}

function roundFps(value) {
  if (!Number.isFinite(value)) return null;
  return Number(Math.max(0, Math.min(240, value)).toFixed(1));
}

function normalizeActivityName(packageName, activityName) {
  const value = String(activityName || '');
  return value.startsWith('.') ? `${packageName}${value}` : value;
}

function clearDeviceFpsState(deviceId) {
  gfxFrameStatsByDevice.delete(deviceId);
  surfaceFrameStatsByDevice.delete(deviceId);
  surfaceLayerCacheByDevice.delete(deviceId);
}

function buildWarnings(snapshot, thresholds) {
  const warnings = [];
  if (snapshot.cpu.usage != null && snapshot.cpu.usage >= thresholds.cpu) warnings.push({ type: 'cpu', label: `CPU ${snapshot.cpu.usage}%` });
  if (snapshot.memory.usage != null && snapshot.memory.usage >= thresholds.memory) warnings.push({ type: 'memory', label: tr("内存 {0}%", { 0: snapshot.memory.usage }) });
  const temperature = getBatteryTemperature(snapshot);
  if (Number.isFinite(temperature) && temperature >= thresholds.batteryTemp) warnings.push({ type: 'batteryTemp', label: tr("电池温度达到 {0}°C", { 0: temperature }) });
  const highDisk = snapshot.disk.find(item => item.mount === '/data' && item.usage >= thresholds.dataUsed);
  if (highDisk) warnings.push({ type: 'disk', label: tr("存储空间 {0}%", { 0: highDisk.usage }) });
  return warnings;
}

function historyLimit(isVip) {
  return isVip ? VIP_HISTORY_LIMIT : FREE_HISTORY_LIMIT;
}

function appendHistory(deviceId, snapshot, isVip) {
  const history = historyByDevice.get(deviceId) || [];
  // A manual request may return the monitor's cached sample.
  if (history.at(-1)?.timestamp !== snapshot.timestamp) history.push(snapshot);
  const limit = historyLimit(isVip);
  while (history.length > limit) history.shift();
  historyByDevice.set(deviceId, history);
  lastSnapshotByDevice.set(deviceId, snapshot);
}

function broadcastUpdate(deviceId, payload) {
  ctx.broadcastToAllWindows('performance:update', {
    deviceId, ...payload, historyLimit: historyLimit(monitors.get(deviceId)?.vip), revision: ++updateRevision
  });
}

function syncDeviceConnections(devices) {
  incidentLogs?.sync(devices);
  for (const monitor of monitors.values()) {
    if (!isHarmonyDevice(monitor.deviceId)) continue;
    const current = devices.find(device => device.id === monitor.deviceId);
    if (['device', 'unconfirmed'].includes(current?.status) && current.generation === monitor.deviceRef?.generation) continue;
    void stopMonitor(monitor.deviceId, 'failed').catch(() => {});
    historyByDevice.delete(monitor.deviceId);
    lastSnapshotByDevice.delete(monitor.deviceId);
    broadcastUpdate(monitor.deviceId, { running: false, historyInvalidated: true, error: tr('设备连接已变化，请重新开始采样。') });
  }
}

function ensurePerformanceWorker() {
  if (shutdown) throw Error('cleanup');
  if (performanceWorker) return performanceWorker;
  const isolated = globalThis.process?.type === 'browser' && process.platform === 'win32';
  const file = getPerformanceWorkerPath();
  // The first start/snapshot message carries locale, thresholds and the selected tool path.
  const worker = isolated
    ? utilityProcess.fork(file, [], { serviceName: 'performance-sampler', stdio: 'ignore' })
    : new (require('worker_threads').Worker)(file, {
      workerData: { locale: getLocale(), adbPath: getAdbCommand(), thresholds: readThresholds() }
    });
  performanceWorker = worker;
  worker.on('message', message => {
    if (performanceWorker === worker) handleWorkerMessage(message);
  });
  worker.on('error', error => {
    if (performanceWorker !== worker) return;
    performanceWorker = null;
    handleWorkerFailure(error);
    void terminateSampler(worker);
  });
  worker.on('exit', code => {
    if (performanceWorker !== worker) return;
    performanceWorker = null;
    handleWorkerFailure(new Error(tr("性能采样 Worker 已退出：{0}", { 0: code })));
  });
  return worker;
}

async function terminateSampler(worker) {
  if (worker.terminate) return worker.terminate();
  await new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      worker.off('exit', finish);
      resolve();
    };
    const timer = setTimeout(finish, 500);
    worker.once('exit', finish);
    try { worker.kill(); } catch { finish(); }
  });
}

function getPerformanceWorkerPath() {
  const workerPath = path.join(__dirname, 'performance-worker.cjs');
  if (!app.isPackaged) return workerPath;
  const unpackedPath = workerPath.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
  return fs.existsSync(unpackedPath) ? unpackedPath : workerPath;
}

function handleWorkerMessage(message) {
  if (message?.type === 'response' && message.id) {
    const pending = workerRequests.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    workerRequests.delete(message.id);
    pending.resolve(message);
    return;
  }
  if (message?.type !== 'snapshot' && message?.type !== 'monitorError') return;
  const monitor = monitors.get(message.deviceId);
  if (!monitor?.running || monitor.startedAt !== message.startedAt) return;
  if (message.enrichment) {
    const rows = historyByDevice.get(message.deviceId), snapshot = message.snapshot;
    if (!snapshot || monitor.sampleError || monitor.lastGoodAt !== snapshot.timestamp || rows?.at(-1)?.timestamp !== snapshot.timestamp) return;
    rows[rows.length - 1] = snapshot; lastSnapshotByDevice.set(message.deviceId, snapshot);
    broadcastUpdate(message.deviceId, { ok: true, running: true, snapshot });
    return;
  }
  if (message.type === 'monitorError' || message.snapshot?.sampleError) {
    monitor.sampleError = String(message.error || message.snapshot?.sampleError || tr('性能采样失败')).slice(0, 400);
    broadcastUpdate(message.deviceId, { ok: false, running: true, error: monitor.sampleError, timestamp: message.timestamp || Date.now() });
  } else if (message.snapshot) {
    monitor.sampleError = ''; monitor.lastGoodAt = message.snapshot.timestamp;
    appendHistory(message.deviceId, message.snapshot, monitor.vip === true);
    broadcastUpdate(message.deviceId, { ok: true, running: true, snapshot: message.snapshot });
  }
}

function handleWorkerFailure(error) {
  workerRequests.forEach(pending => {
    clearTimeout(pending.timer);
    pending.resolve({ ok: false, error: error.message || tr("性能采样 Worker 异常") });
  });
  workerRequests.clear();
  monitors.forEach(monitor => {
    if (!monitor.running) return;
    monitor.running = false;
    monitor.inFlight = false;
    monitor.sampleError = tr('性能采样 Worker 异常');
    if (monitor.includeLogs) incidentLogs.stop(monitor.deviceId);
    monitor.activity?.finish('failed');
    broadcastUpdate(monitor.deviceId, { ok: false, running: false, error: monitor.sampleError });
  });
}

function requestWorker(action, payload = {}, timeoutMs = 5000) {
  let worker;
  try {
    worker = ensurePerformanceWorker();
  } catch (error) {
    return Promise.resolve({ ok: false, error: error.message || 'worker_unavailable' });
  }
  const id = `perf-${++workerRequestSeq}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      workerRequests.delete(id);
      resolve({ ok: false, error: 'worker_timeout' });
    }, timeoutMs);
    workerRequests.set(id, { resolve, timer });
    try {
      worker.postMessage({ id, action, ...payload, locale: getLocale() });
    } catch (error) {
      clearTimeout(timer);
      workerRequests.delete(id);
      resolve({ ok: false, error: error.message || 'worker_post_failed' });
    }
  });
}

function postWorker(action, payload = {}) {
  try {
    if (!shutdown) performanceWorker?.postMessage({ action, ...payload, adbPath: getAdbCommand(), locale: getLocale() });
  } catch {}
}

function sendReportProgress(task) {
  sendReportEvent(task, 'perf:reportProgress', publicReportTask(task));
}

function sendReportDone(task, payload) {
  sendReportEvent(task, 'perf:reportDone', { ...publicReportTask(task), result: payload });
}

function sendReportEvent(task, channel, payload) {
  if (task.sender && !task.sender.isDestroyed()) {
    task.sender.send(channel, payload);
    return;
  }
  ctx.broadcastToAllWindows(channel, payload);
}

function publicReportTask(task) {
  if (!task) return null;
  return {
    id: task.id,
    taskId: task.id,
    deviceId: task.deviceId,
    status: task.status,
    startedAt: task.startedAt || null,
    progress: task.progress || null,
    result: task.result || null
  };
}

async function stopMonitor(deviceId, status = 'completed') {
  const monitor = monitors.get(deviceId);
  if (!monitor) return false;
  const running = monitor.running;
  monitor.running = false;
  monitors.delete(deviceId);
  if (monitor.includeLogs) incidentLogs.stop(deviceId);
  if (running && performanceWorker) await requestWorker('stop', { deviceId, adbPath: getAdbCommand() }, 3000).catch(() => {});
  // 停止监控时清理该设备的 FPS 差值状态，避免下次启动使用过期采样点。
  clearDeviceFpsState(deviceId);
  monitor.activity?.finish(status);
  return true;
}

function publicMonitor(monitor) {
  if (!monitor) return null;
  return {
    deviceId: monitor.deviceId,
    intervalMs: monitor.intervalMs,
    includeProcesses: monitor.includeProcesses,
    includeLogs: monitor.includeLogs === true,
    running: monitor.running === true,
    startedAt: monitor.startedAt || null,
    sampleError: monitor.sampleError || '', lastGoodAt: monitor.lastGoodAt || null,
    inFlight: monitor.inFlight === true,
    worker: true
  };
}

function cleanup() {
  if (shutdown) return shutdown;
  const traceDrain = traceRuntime?.cleanup();
  currentReportTask?.aiSummaryController?.abort();
  incidentLogs?.clear();
  monitors.forEach(monitor => monitor.activity?.finish('cancelled'));
  monitors.clear();
  workerRequests.forEach(pending => {
    clearTimeout(pending.timer);
    pending.resolve({ ok: false, error: 'cleanup' });
  });
  workerRequests.clear();
  // Give the sampler a bounded chance to stop its own commands before terminating it.
  const worker = performanceWorker;
  const samplerDrain = worker && requestWorker('shutdown', {}, 300).then(() => {
    if (performanceWorker !== worker) return;
    performanceWorker = null;
    return terminateSampler(worker);
  });
  shutdown = Promise.all([traceDrain, samplerDrain]);
  return shutdown;
}

function runAdb(args, timeoutMs = COMMAND_TIMEOUT_MS) {
  return runRuntimeAdb(args, { timeoutMs });
}

function readThresholds() {
  if (thresholdCache) return thresholdCache;
  try {
    const parsed = JSON.parse(fs.readFileSync(getThresholdPath(), 'utf8'));
    thresholdCache = { ...DEFAULT_THRESHOLDS, ...sanitizeThresholds(parsed) };
  } catch {
    thresholdCache = { ...DEFAULT_THRESHOLDS };
  }
  return thresholdCache;
}

function writeThresholds(thresholds) {
  thresholdCache = { ...DEFAULT_THRESHOLDS, ...sanitizeThresholds(thresholds) };
  fs.mkdirSync(path.dirname(getThresholdPath()), { recursive: true });
  fs.writeFileSync(getThresholdPath(), JSON.stringify(thresholdCache, null, 2), 'utf8');
}

function sanitizeThresholds(value) {
  const next = {};
  ['cpu', 'memory', 'batteryTemp', 'dataUsed'].forEach(key => {
    const n = Number(value[key]);
    if (Number.isFinite(n)) next[key] = Math.max(1, Math.min(100, n));
  });
  return next;
}

async function writeExport(deviceId, history, outputPath, outputBaseDir) {
  const filePath = await resolvePerformanceFile(deviceId, outputPath, outputBaseDir, 'performance', 'json');
  await fs.promises.writeFile(filePath, JSON.stringify({ deviceId, exportedAt: new Date().toISOString(), history }, null, 2), 'utf8');
  return filePath;
}

async function writeReport(deviceId, history, outputPath, outputBaseDir, includeAiSummary, onProgress, signal) {
  onProgress?.({ percent: 15, message: tr("统计性能采样数据") });
  const filePath = await resolvePerformanceFile(deviceId, outputPath, outputBaseDir, 'performance-report', 'md');
  const summary = summarizeHistory(history);
  const warningRows = history
    .flatMap(item => (item.warnings || []).map(warning => ({ at: item.timestamp, ...warning })))
    .slice(-50);
  onProgress?.({ percent: includeAiSummary ? 45 : 75, message: includeAiSummary ? tr("生成 AI 分析") : tr("写入性能报告") });
  const aiSummary = includeAiSummary ? await buildPerformanceAiSummary(deviceId, history, summary, warningRows, signal) : { ok: false, skipped: true, summary: '' };
  onProgress?.({ percent: 85, message: tr("写入性能报告") });
  await fs.promises.writeFile(filePath, buildPerformanceReport(deviceId, history, aiSummary), 'utf8');
  return { path: filePath, aiSummary };
}

async function resolvePerformanceFile(deviceId, outputPath, outputBaseDir, prefix, extension) {
  const baseDir = outputBaseDir && typeof outputBaseDir === 'string'
    ? path.resolve(outputBaseDir)
    : path.join(app.getPath('userData'), EXPORT_DIR);
  await fs.promises.mkdir(baseDir, { recursive: true });
  if (outputPath && typeof outputPath === 'string') {
    return path.resolve(outputPath);
  }
  return path.join(baseDir, `${prefix}-${sanitizeName(deviceId)}-${formatStamp(new Date())}.${extension}`);
}

function buildPerformanceReport(deviceId, history, aiSummary) {
  const summary = summarizeHistory(history);
  const latest = history[history.length - 1] || {};
  const warningRows = history.flatMap(item => (item.warnings || []).map(warning => ({ at: item.timestamp, ...warning })));
  const lines = [
    tr("# 性能分析报告"),
    '',
    tr("## 概要"),
    '',
    tr("- 设备 ID：{0}", { 0: deviceId }),
    tr("- 生成时间：{0}", { 0: new Date().toISOString() }),
    tr("- 样本数量：{0}", { 0: history.length }),
    tr("- 时间范围：{0} ~ {1}", { 0: formatIso(summary.startedAt), 1: formatIso(summary.endedAt) }),
    '',
    tr("## 指标统计"),
    '',
    tr("| 指标 | 平均 | 峰值 | 最近一次 |"),
    '| --- | ---: | ---: | ---: |',
    `| CPU | ${formatPercent(summary.cpu.avg)} | ${formatPercent(summary.cpu.max)} | ${formatPercent(latest.cpu?.usage)} |`,
    tr("| 内存 | {0} | {1} | {2} |", { 0: formatPercent(summary.memory.avg), 1: formatPercent(summary.memory.max), 2: formatPercent(latest.memory?.usage) }),
    tr("| 存储空间 | {0} | {1} | {2} |", { 0: formatPercent(summary.data.avg), 1: formatPercent(summary.data.max), 2: formatPercent(getDataDisk(latest)?.usage) }),
    ['|',tr('电池温度'),'|',formatTemp(summary.temperature.avg),'|',formatTemp(summary.temperature.max),'|',formatTemp(getBatteryTemperature(latest)),'|'].join(' '),
    ['|',tr('热区温度'),'|',formatTemp(summary.thermal.avg),'|',formatTemp(summary.thermal.max),'|',formatTemp(latest.thermal?.hottest),'|'].join(' '),
    tr("| 前台 FPS | {0} | {1} | {2} |", { 0: formatFps(summary.foregroundFps.avg), 1: formatFps(summary.foregroundFps.max), 2: formatFps(measuredFps(latest.fps?.foreground)) }),
    tr("| 合成 FPS | {0} | {1} | {2} |", { 0: formatFps(summary.surfaceFps.avg), 1: formatFps(summary.surfaceFps.max), 2: formatFps(measuredFps(latest.fps?.surfaceFlinger)) }),
    ['|',tr('屏幕刷新率'),'|',formatHz(summary.refreshRate.avg),'|',formatHz(summary.refreshRate.max),'|',formatHz(displayRefreshRate(latest.fps?.surfaceFlinger)),'|'].join(' '),
    '',
    tr("## 告警"),
    ''
  ];

  if (warningRows.length === 0) {
    lines.push(tr("- 采样窗口内未触发阈值告警"));
  } else {
    if (warningRows.length > 50) lines.push(tr('仅列出最近 {0} 条告警。', { 0: 50 }), '');
    warningRows.slice(-50).forEach(item => lines.push(`- ${formatIso(item.at)}：${item.label}`));
  }

  lines.push('', tr("## 最近进程占用"), '');
  const processes = latest.processes || [];
  if (processes.length === 0) {
    lines.push(tr("- 无进程明细数据"));
  } else {
    lines.push(tr("| PID | 进程 | CPU | 内存 |"), '| --- | --- | ---: | ---: |');
    processes.slice(0, 12).forEach(proc => {
      lines.push(`| ${proc.pid || '-'} | ${escapeTable(proc.name || '-')} | ${formatPercent(proc.cpu)} | ${formatPercent(proc.memory)} |`);
    });
  }

  lines.push('', tr("## 结论"), '', buildPerformanceConclusion(summary, warningRows), '', tr("## AI 分析"), '', ...formatAiAnalysisLines(aiSummary), '');
  return lines.join('\n');
}

function formatAiAnalysisLines(aiSummary) {
  if (!aiSummary || aiSummary.skipped) return [tr("- 未勾选 AI 分析")];
  if (!aiSummary.ok) return [tr("- AI 分析未生成：{0}", { 0: aiSummary.error || tr("未知错误") })];
  const lines = String(aiSummary.summary || '')
    .split(/\r?\n/)
    .map(line => line.trimEnd());
  return lines.some(Boolean) ? lines : [tr("- AI 分析为空")];
}

async function buildPerformanceAiSummary(deviceId, history, summary, warnings, signal) {
  const latest = history[history.length - 1] || {};
  const processes = (latest.processes || [])
    .slice(0, 8)
    .map(item => `- ${item.name || '-'} pid=${item.pid || '-'} cpu=${formatPercent(item.cpu)} mem=${formatPercent(item.memory)}`)
    .join('\n') || tr("- 无");
  const warningText = warnings
    .slice(-20)
    .map(item => `- ${formatIso(item.at)} ${item.label}`)
    .join('\n') || tr("- 无");
  const prompt = [
    tr("设备 ID: {0}", { 0: deviceId }),
    tr("样本数: {0}", { 0: history.length }),
    tr("时间范围: {0} ~ {1}", { 0: formatIso(summary.startedAt), 1: formatIso(summary.endedAt) }),
    '',
    tr("指标统计:"),
    tr("- CPU 平均 {0} 峰值 {1}", { 0: formatPercent(summary.cpu.avg), 1: formatPercent(summary.cpu.max) }),
    tr("- 内存 平均 {0} 峰值 {1}", { 0: formatPercent(summary.memory.avg), 1: formatPercent(summary.memory.max) }),
    tr("- 存储空间 平均 {0} 峰值 {1}", { 0: formatPercent(summary.data.avg), 1: formatPercent(summary.data.max) }),
    tr('电池温度')+' '+tr("- 温度 平均 {0} 峰值 {1}", { 0: formatTemp(summary.temperature.avg), 1: formatTemp(summary.temperature.max) }),
    tr('热区温度')+' '+tr("- 温度 平均 {0} 峰值 {1}", { 0: formatTemp(summary.thermal.avg), 1: formatTemp(summary.thermal.max) }),
    tr("- 前台 FPS 平均 {0} 峰值 {1}", { 0: formatFps(summary.foregroundFps.avg), 1: formatFps(summary.foregroundFps.max) }),
    tr("- 合成 FPS 平均 {0} 峰值 {1}", { 0: formatFps(summary.surfaceFps.avg), 1: formatFps(summary.surfaceFps.max) }),
    '',
    tr("告警:"),
    warningText,
    '',
    tr("最近进程占用:"),
    processes,
    '',
    tr("请输出一段面向 Android 性能排查的中文 AI 总结，包含：总体判断、风险点、建议验证动作。不要编造未提供的数据。")
  ].join('\n');
  return aiAnalyze.generateAiSummary({
    signal,
    systemPrompt: tr("你是 Android 性能分析报告助手，只根据给定性能指标输出简洁、可执行的中文结论。"),
    userContent: prompt,
    timeoutMs: 60000,
    temperature: 0.2
  });
}

function summarizeHistory(history) {
  const values = {
    cpu: history.map(item => item.cpu?.usage),
    memory: history.map(item => item.memory?.usage),
    data: history.map(item => getDataDisk(item)?.usage),
    temperature: history.map(getBatteryTemperature),
    thermal: history.map(item=>item.thermal?.hottest),
    foregroundFps: history.map(item => measuredFps(item.fps?.foreground)),
    surfaceFps: history.map(item => measuredFps(item.fps?.surfaceFlinger)),
    refreshRate: history.map(item => displayRefreshRate(item.fps?.surfaceFlinger))
  };
  return {
    startedAt: history[0]?.timestamp,
    endedAt: history[history.length - 1]?.timestamp,
    cpu: summarizeNumbers(values.cpu),
    memory: summarizeNumbers(values.memory),
    data: summarizeNumbers(values.data),
    temperature: summarizeNumbers(values.temperature),
    thermal: summarizeNumbers(values.thermal),
    foregroundFps: summarizeNumbers(values.foregroundFps),
    surfaceFps: summarizeNumbers(values.surfaceFps),
    refreshRate: summarizeNumbers(values.refreshRate)
  };
}

function summarizeNumbers(values) {
  const nums = values.filter(Number.isFinite);
  if (nums.length === 0) return { avg: null, max: null };
  return {
    avg: Number((nums.reduce((sum, value) => sum + value, 0) / nums.length).toFixed(1)),
    max: Number(Math.max(...nums).toFixed(1))
  };
}

function buildPerformanceConclusion(summary, warnings) {
  const items = [];
  if (summary.cpu.max != null && summary.cpu.max >= readThresholds().cpu) items.push(tr("CPU 峰值达到 {0}", { 0: formatPercent(summary.cpu.max) }));
  if (summary.memory.max != null && summary.memory.max >= readThresholds().memory) items.push(tr("内存峰值达到 {0}", { 0: formatPercent(summary.memory.max) }));
  if (summary.temperature.max != null && summary.temperature.max >= readThresholds().batteryTemp) items.push(tr("电池温度达到 {0}°C", { 0: summary.temperature.max }));
  if (summary.data.max != null && summary.data.max >= readThresholds().dataUsed) items.push(tr("存储空间使用率峰值达到 {0}", { 0: formatPercent(summary.data.max) }));
  if (warnings.length > 0) items.push(tr("采样期间触发 {0} 条阈值告警", { 0: warnings.length }));
  return items.length === 0 ? tr("- 采样窗口内未发现明确性能风险。") : items.map(item => `- ${item}`).join('\n');
}

function getDataDisk(snapshot) {
  const disks = snapshot?.disk || [];
  return disks.find(item => item.mount === '/data') || disks.find(item => item.mount === '/storage/emulated') || null;
}

function getBatteryTemperature(snapshot) {
  return snapshot?.battery?.present===false ? null : snapshot?.battery?.temperature ?? null;
}

function formatIso(timestamp) {
  return timestamp ? new Date(timestamp).toISOString() : '-';
}

function formatPercent(value) {
  return value == null ? '-' : `${Number(value).toFixed(1)}%`;
}

function formatTemp(value) {
  return value == null ? '-' : `${Number(value).toFixed(1)}°C`;
}

function formatFps(value) {
  return value == null ? '-' : `${Number(value).toFixed(1)} FPS`;
}

function formatHz(value) {
  return value == null ? '-' : Number(value).toFixed(1) + ' Hz';
}

function escapeTable(value) {
  return String(value || '').replace(/\|/g, '\\|');
}

function getThresholdPath() {
  return path.join(app.getPath('userData'), THRESHOLDS_FILE);
}

function normalizeInterval(value, isVip) {
  const requested = Number(value) || DEFAULT_INTERVAL_MS;
  const min = isVip ? VIP_MIN_INTERVAL_MS : FREE_MIN_INTERVAL_MS;
  return Math.max(min, Math.min(60000, requested));
}

function normalizeDeviceId(value) {
  return String(value || '').trim();
}

function sanitizeName(value) {
  return String(value || '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 80) || 'device';
}

function formatStamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function firstNumber(text, regex) {
  const match = String(text || '').match(regex);
  return match ? Number(match[1]) : null;
}

function firstText(text, regex) {
  const match = String(text || '').match(regex);
  return match ? String(match[1] || '').trim() : '';
}

function firstPercent(parts) {
  const value = parts.find(part => /%$/.test(part));
  return value ? Number(value.replace('%', '')) : null;
}

function readTraceEvidence(reference,options) {
  if(!traceRuntime)throw Error('missing');
  return traceRuntime.aiContext(reference,options);
}
module.exports = { register, cleanup, collectSnapshot, syncDeviceConnections, readTraceEvidence,
  readTraceWindows: () => shutdown ? [] : traces().list(),
  readTraceSummary: id => shutdown ? null : traces().summary(id) };
