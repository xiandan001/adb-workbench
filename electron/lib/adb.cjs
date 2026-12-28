const { tr } = require('./localization.cjs');
// ADB / scrcpy 操作 IPC handlers
// 录屏生命周期由 screen-recording 模块管理。

const { execFile, spawn } = require('child_process');
const path = require('path');
const { findScrcpyPath } = require('./commands.cjs');
const { findExecutable } = require('./android-tool-cleanup.cjs');
const { runAdb, spawnAdb } = require('./adb-runtime.cjs');
const { parseAdbDeviceRows } = require('./adb-device-parser.cjs');
const { createScreenshotActions } = require('./screenshot-actions.cjs');
const screenRecording = require('./screen-recording.cjs');
const { recordMedia } = require('./device-media.cjs');
const { isHarmonyDevice, unsupportedDeviceOperation } = require('./device-platform.cjs');
const applicationLog = require('./application-log.cjs');
const { createMirrorDiagnostics } = require('./mirror-diagnostics.cjs');
const { assertDeviceDiscoveryConfirmed, resolveDeviceRef, onConnectionChange, knownDevices } = require('./device-registry.cjs');

let updateRecovery;
function startUpdateRecovery(directory, version, upgradeFrom, notify) {
  const { createAdbUpdateRecovery } = require('./adb-update-recovery.cjs');
  updateRecovery = createAdbUpdateRecovery({
    directory, version, storage: require('electron').safeStorage, runAdb, knownDevices, notify,
  });
  void updateRecovery.start(upgradeFrom);
}

// 终端 shell 执行：记录运行中的进程，支持主动中断
// key: requestId, value: { proc, deviceId, timer, settle }
const shellProcs = new Map();
// 交互式命令（su/sh/top 等）不会自然退出，设置兜底超时强制结束
const SHELL_TIMEOUT_MS = 30000;
const UNLOCK_ADB_REBOOT_TIMEOUT_MS = 15000;
const UNLOCK_PLATFORM_PROBE_TIMEOUT_MS = 5000;
const UNLOCK_FASTBOOT_COMMAND_TIMEOUT_MS = 300000;
const SCRCPY_STARTUP_WATCH_MS = 10000;
const SCRCPY_READY_GRACE_MS = 800;
const SCRCPY_AUDIO_PROBE_MS = 7000;
const scrcpyAudioModeCache = new Map();
let scrcpyMirrorSequence = 0;

function buildScrcpyArgs(deviceId, settings, extraArgs = []) {
  const args = ['-s', deviceId, '--window-title', `Scrcpy - ${deviceId}`];

  if (settings) {
    if (settings.screenOff) {
      args.push('--turn-screen-off');
    }
    if (settings.stayAwake) {
      args.push('--stay-awake');
    }
    if (settings.bitrate && settings.bitrate !== '0') {
      const bitrateValue = settings.bitrate.replace(' Mbps', 'M');
      args.push('--video-bit-rate', bitrateValue);
    }
    if (settings.maxSize && settings.maxSize !== '0') {
      args.push('--max-size', settings.maxSize);
    }
  }

  return args.concat(extraArgs);
}

function buildScrcpySpawn(scrcpyPath, args) {
  // Own the actual video process. A command interpreter can exit while the
  // player is still alive, breaking both readiness and cancellation.
  return {
    command: scrcpyPath,
    args,
    options: {
      cwd: path.dirname(scrcpyPath),
      ...(process.platform === 'win32' ? {windowsHide:true} : {detached:true}),
      stdio: ['ignore', 'pipe', 'pipe']
    }
  };
}

function stopScrcpyStartupProcess(proc) {
  return new Promise((resolve) => {
    if (!proc || !proc.pid || proc.killed || proc.exitCode != null || proc.signalCode != null) {
      resolve();
      return;
    }

    try {
      if (process.platform === 'win32') {
        execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => resolve());
      } else {
        proc.kill('SIGTERM');
        resolve();
      }
    } catch (error) {
      console.error('Failed to stop failed scrcpy process:', error);
      resolve();
    }
  });
}

function probeScrcpyAudio(deviceId, scrcpyPath, args, options = {}) {
  return new Promise((resolve) => {
    let settled = false, timer = null, audioFailed = false, failureReason;
    const mirrorNumber = options.mirrorNumber || ++scrcpyMirrorSequence;
    const monitor = createMirrorDiagnostics({ transport: 'adb', mirrorNumber, attemptNumber: 0, phase: 'audio-probe', audioMode: 'required-probe', record: row => { applicationLog.record(row); options.onDiagnostic?.(row); } });
    monitor.event('probe');
    const probeArgs = args.filter(arg => arg !== '--no-audio').concat('--no-window', '--require-audio');
    const scrcpySpawn = buildScrcpySpawn(scrcpyPath, probeArgs);
    let proc;
    try { options.assertCurrent?.(); proc = spawn(scrcpySpawn.command, scrcpySpawn.args, scrcpySpawn.options); }
    catch { monitor.finish('failure', { reason: 'SPAWN_FAILED' }); resolve(true); return; }
    try { applicationLog.observeToolProcess?.(proc, { tool: 'scrcpy', operation: 'audio-probe', stdout: 'text', stderr: 'text', mirrorNumber, attemptNumber: 0 }); }
    catch { /* Optional capture cannot change probing. */ }
    const detach = () => {
      proc.stdout?.removeListener('data', handleStdout); proc.stderr?.removeListener('data', handleStderr);
      proc.removeListener('close', handleClose); proc.removeListener('error', handleError); proc.removeListener('spawn', handleSpawn);
      monitor.dispose();
    };
    const finish = (result, shouldStop = true) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (shouldStop) { monitor.event('stop', { phase: 'stopping', reason: audioFailed ? 'AUDIO_CAPTURE' : 'NONE' }); stopScrcpyStartupProcess(proc).then(() => resolve(result)); }
      else resolve(result);
    };
    const handleOutput = (data, channel) => {
      if (settled) return;
      const status = monitor.output(data, channel);
      failureReason = status.failureReason;
      if (status.audioStartupFailure) { audioFailed = true; finish(false); }
    };
    const handleStdout = data => handleOutput(data, 'stdout'), handleStderr = data => handleOutput(data, 'stderr');
    const handleClose = (code, signal) => {
      if (!settled && code !== 0 && failureReason?.startsWith('ADB_')) options.onTransferFailure?.(failureReason);
      monitor.finish('exit', { exitCode: code, signal, reason: audioFailed ? 'AUDIO_CAPTURE' : code === 0 ? 'CLEAN_EXIT' : failureReason || 'EARLY_EXIT' });
      detach(); finish(!audioFailed, false);
    };
    const handleError = () => { monitor.finish('failure', { reason: 'SPAWN_FAILED' }); finish(true, false); };
    const handleSpawn = () => monitor.event('spawn');
    proc.stdout?.on('data', handleStdout); proc.stderr?.on('data', handleStderr);
    proc.on('close', handleClose); proc.on('error', handleError); proc.on('spawn', handleSpawn);
    timer = setTimeout(() => finish(true), SCRCPY_AUDIO_PROBE_MS);
  });
}

function startScrcpyProcess(deviceId, scrcpyPath, args, options = {}) {
  const { retryWithoutAudio = true, retriedWithoutAudio = false, mirrorNumber = ++scrcpyMirrorSequence, attemptNumber = 1 } = options;
  return new Promise((resolve, reject) => {
    let settled = false, ended = false, retrying = false, reportedReady = false;
    let startupTimer = null, readyTimer = null, flags = { audioStartupFailure: false, videoReady: false };
    const monitor = createMirrorDiagnostics({ transport: 'adb', mirrorNumber, attemptNumber, phase: 'launch',
      audioMode: args.includes('--no-audio') ? 'disabled' : 'default', record: row => { applicationLog.record(row); options.onDiagnostic?.(row); } });
    monitor.event('opening');
    const scrcpySpawn = buildScrcpySpawn(scrcpyPath, args);
    let proc;
    const clearStartup = () => { clearTimeout(startupTimer); clearTimeout(readyTimer); };
    const unref = () => { proc.stdout?.resume(); proc.stderr?.resume(); proc.stdout?.unref?.(); proc.stderr?.unref?.(); proc.unref?.(); };
    const detach = () => {
      clearStartup();
      proc.stdout?.removeListener('data', handleStdout); proc.stderr?.removeListener('data', handleStderr);
      proc.removeListener('error', handleError); proc.removeListener('close', handleClose); proc.removeListener('spawn', handleSpawn);
      monitor.dispose(); unref();
    };
    const settle = callback => { if (settled) return; settled = true; clearStartup(); if (proc) unref(); callback(); };
    // Reserve attempt 2 before the old process can publish a terminal state.
    // Transfer recovery, profile fallback and audio downgrade share one retry.
    const retryStartup = audioFailed => {
      if (retrying || flags.deviceUnavailable || (settled && reportedReady)) return false;
      const transfer = !reportedReady && flags.failureReason?.startsWith('ADB_');
      if (transfer) {
        if (!options.onTransferRetry || !['ADB_SYNC_CLOSED', 'ADB_TIMEOUT', 'ADB_PUSH_FAILED'].includes(flags.failureReason)) return false;
      } else if (!options.onGlobalFallback && !(audioFailed && retryWithoutAudio && !settled)) return false;
      retrying = true;
      settled = true;
      clearStartup();
      let nextArgs, recovery;
      try {
        options.assertCurrent?.();
        if (transfer) {
          const retry = options.onTransferRetry(flags.failureReason);
          recovery = retry.ready;
          nextArgs = retry.args || args;
        } else if (options.onGlobalFallback) nextArgs = options.onGlobalFallback(attemptNumber, audioFailed);
        else {
          options.onAudioFallback?.(attemptNumber);
          nextArgs = args;
        }
      } catch (error) { reject(error); return false; }
      if (audioFailed) {
        scrcpyAudioModeCache.set(deviceId, 'no-audio');
        if (!nextArgs.includes('--no-audio')) nextArgs = nextArgs.concat('--no-audio');
      }
      const stopped = recovery || (ended || !proc ? Promise.resolve() : stopScrcpyStartupProcess(proc));
      stopped.then(() => startScrcpyProcess(deviceId, scrcpyPath, nextArgs, {
        retryWithoutAudio: false, retriedWithoutAudio: audioFailed, mirrorNumber, attemptNumber: attemptNumber + 1,
        onDiagnostic: options.onDiagnostic, assertCurrent: options.assertCurrent, bindProcess: options.bindProcess
      })).then(resolve, reject);
      return true;
    };
    const resolveStarted = ready => {
      if (settled || ended) return;
      if (proc.exitCode != null || proc.signalCode != null) { handleClose(proc.exitCode, proc.signalCode); return; }
      if (!ready) monitor.event('startup-unconfirmed', { phase: 'awaiting-first-frame', readiness: 'process-grace', reason: 'STARTUP_UNCONFIRMED' });
      settle(() => resolve({ success: true, ready,
        message: !ready ? tr('Scrcpy 进程已启动，尚未确认画面。') : retriedWithoutAudio ? tr('Scrcpy 已使用无音频模式启动') : tr('Scrcpy 已启动') }));
    };
    function handleOutput(data, channel) {
      flags = monitor.output(data, channel);
      if (ended || retrying) return;
      if (!settled && retryWithoutAudio && flags.audioStartupFailure && retryStartup(true)) return;
      if (!flags.videoReady || reportedReady) return;
      reportedReady = true;
      clearTimeout(startupTimer);
      monitor.event('ready', { phase: 'streaming', readiness: 'texture', reason: 'NONE' });
      if (settled) return;
      // The audio fallback window must not delay video readiness in the UI.
      if (retryWithoutAudio || options.onGlobalFallback) readyTimer = setTimeout(() => resolveStarted(true), SCRCPY_READY_GRACE_MS);
      else resolveStarted(true);
    }
    function handleError() {
      const reason = settled ? 'TRANSPORT' : 'SPAWN_FAILED';
      retryStartup(false);
      monitor.finish('failure', { reason });
      settle(() => reject(new Error(tr('Scrcpy 启动失败，请导出应用日志。'))));
    }
    function handleClose(code, signal) {
      if (ended) return; ended = true;
      const clean = code === 0 && !signal && (settled || reportedReady);
      const early = !settled;
      if (!clean) retryStartup(flags.audioStartupFailure && retryWithoutAudio);
      const reason = clean ? 'CLEAN_EXIT' : flags.failureReason || (retrying && flags.audioStartupFailure ? 'AUDIO_CAPTURE' : early ? 'EARLY_EXIT' : undefined);
      monitor.finish('exit', { exitCode: code, signal, reason });
      detach();
      if (settled) return;
      if (clean) { settle(() => resolve({ success: true, ready: true, closed: true })); return; }
      settle(() => reject(new Error(tr('Scrcpy 在画面确认前已退出（{0}），请导出应用日志。', { 0: code ?? signal ?? tr('未知') }))));
    }
    const handleStdout = data => handleOutput(data, 'stdout'), handleStderr = data => handleOutput(data, 'stderr');
    const handleSpawn = () => { monitor.event('spawn'); monitor.event('startup-check', { phase: 'awaiting-first-frame' }); };
    try { options.assertCurrent?.(); proc = spawn(scrcpySpawn.command, scrcpySpawn.args, scrcpySpawn.options); }
    catch { handleError(); return; }
    options.bindProcess?.(proc);
    try { applicationLog.observeToolProcess?.(proc, { tool: 'scrcpy', operation: 'mirror', stdout: 'text', stderr: 'text', mirrorNumber, attemptNumber }); }
    catch { /* Optional capture cannot change playback. */ }
    proc.stdout?.on('data', handleStdout); proc.stderr?.on('data', handleStderr);
    proc.on('error', handleError); proc.on('close', handleClose); proc.on('spawn', handleSpawn);
    startupTimer = setTimeout(() => resolveStarted(false), SCRCPY_STARTUP_WATCH_MS);
  });
}

// 应用退出时自动停止所有录屏进程
async function stopAllScreenRecords() {
  return screenRecording.stopAllRecordings();
}

// 判断是否有正在进行的录屏（供 before-quit 决定是否 preventDefault）
function hasActiveScreenRecords() {
  return screenRecording.hasActiveRecordings();
}

function runTool(command, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(command, args, { windowsHide: true, timeout: timeoutMs }, (error, stdout, stderr) => {
      const output = [stdout, stderr].filter(Boolean).join('\n').trim();
      resolve({
        success: !error,
        output,
        error: error ? (output || error.message) : ''
      });
    });
  });
}

function getAndroidToolCommand(executableName) {
  return findExecutable(executableName) || executableName.replace(/\.exe$/i, '');
}

function hasFastbootFinished(output) {
  return /\bFinished\./i.test(String(output || ''));
}

function adbOutput(res) {
  return [res?.stdout, res?.stderr]
    .map(value => Buffer.isBuffer(value) ? value.toString('utf8') : String(value || ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

async function runAdbText(args, options = {}) {
  const res = await runAdb(args, options);
  const output = adbOutput(res);
  if (!res.ok) {
    throw new Error(output || res.error || 'ADB command failed');
  }
  return output;
}

function selectUnlockPlan(platformOutput) {
  const normalized = String(platformOutput || '').toLowerCase();
  const isRockchip = /rockchip|(?:^|[\s._-])rk\d+/.test(normalized);
  return {
    unlockArgs: isRockchip ? ['oem', 'at-unlock-vboot'] : ['flashing', 'unlock'],
    rebootCount: isRockchip ? 2 : 1
  };
}

async function resolveUnlockPlan(deviceId) {
  try {
    const platformOutput = await runAdbText([
      '-s',
      deviceId,
      'shell',
      'getprop ro.hardware; getprop ro.board.platform; getprop ro.boot.hardware'
    ], { timeoutMs: UNLOCK_PLATFORM_PROBE_TIMEOUT_MS });
    return selectUnlockPlan(platformOutput);
  } catch (error) {
    console.warn(`[Unlock] 芯片平台检测失败，按 MTK 指令继续：${error.message}`);
    return {
      unlockArgs: ['flashing', 'unlock'],
      rebootCount: 1
    };
  }
}

function parseAdbDevices(text) {
  return parseAdbDeviceRows(text).map(({ id, status, detail }) => {
    const model = detail.match(/model:([^\s]+)/)?.[1] || '';
    return {
      id,
      status,
      model: status === 'device' ? model : 'Unauthorized / Offline'
    };
  });
}

async function fillMissingDeviceModels(devices) {
  return Promise.all(devices.map(async (device) => {
    if (device.status !== 'device' || device.model) return { ...device };
    try {
      const model = await runAdbText(['-s', device.id, 'shell', ...(isHarmonyDevice(device.id) ? ['param', 'get', 'const.product.model'] : ['getprop', 'ro.product.model'])], {
        timeoutMs: 8000
      });
      return { ...device, model: model || 'Unknown Device' };
    } catch {
      return { ...device, model: 'Unknown Device' };
    }
  }));
}

// 应用退出时清理所有未结束的终端 shell 进程
function stopAllShellProcs() {
  for (const [, entry] of shellProcs) {
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
    try { if (!entry.proc.killed) entry.proc.kill(); } catch (e) {}
    if (typeof entry.settle === 'function') entry.settle('cancelled');
  }
  shellProcs.clear();
  return require('./device-exec.cjs').shutdown();
}

function register(ipcMain, mirrorWorkflow = null) {
  const screenshots = createScreenshotActions(require('electron'));
  screenRecording.register(ipcMain);
  require('./harmony-media-window.cjs').register(ipcMain, mirrorWorkflow);
  ipcMain.handle('adb:screenshotAction', (_event, args) => screenshots.perform(args));
  // IPC Handlers for ADB
  ipcMain.handle('adb:getDevices', async (event, requestId, manual) => {
    const requestingFrame = event?.senderFrame;
    const mainWindow = Number.isSafeInteger(requestId) && requestId > 0 && require('./app-context.cjs').getMainWindow();
    const progressive = mainWindow && requestingFrame
      && event.sender === mainWindow.webContents && requestingFrame === mainWindow.webContents.mainFrame;
    let latest;
    try {
      let probe, routes, identity, identitySource, identitySettled = false;
      const view = (snapshot, devices = snapshot.devices) => ({ devices:probe ? probe.project(devices) : devices, channels: snapshot.channels,
        ...(identitySettled && { identitySettled:true }),
        ...(snapshot.issues?.adb && { adbIssue: snapshot.issues.adb }) });
      const publish = () => {
        try {
          if (latest && requestingFrame === mainWindow.webContents.mainFrame) {
            requestingFrame.send('adb:devicesProgress', requestId, view(latest));
          }
        }
        catch { /* The requesting frame can close before probing completes. */ }
      };
      // Android can be ready long before HDC or missing model names. Start
      // verification on its first inventory and share it with the final read.
      const startIdentity = snapshot => {
        if (snapshot.channels.adb!=='ready') return;
        const source = snapshot.devices.find(row=>row.serverSession);
        if (!source || source===identitySource) return;
        identitySource = source;
        identitySettled = false;
        probe ||= require('./device-channel-link.cjs').channelProbe();
        const rows = snapshot.devices;
        const fresh = probe.project(rows).some(row=>row.status==='device' && row.serverSession && row.transportId && !row.proof);
        routes = rows.some(row=>row.connectionType==='unknown')
          ? probe.readRoutes(rows).then(changed=>{ if (changed && identitySource===source) publish(); }, () => {}) : undefined;
        identity = probe.read(rows).then(() => {
          if (identitySource!==source || !fresh) return;
          identitySettled = true;
          publish();
        });
      };
      const result = await require('./device-discovery.cjs').discoverDevices({}, progressive ? snapshot => {
        latest = snapshot;
        if (snapshot.devices.some(row=>row.serverSession)) {
          probe ||= require('./device-channel-link.cjs').channelProbe();
        }
        publish();
        startIdentity(snapshot);
      } : undefined, Boolean(progressive && manual === true), (errorCode, durationMs) => {
        try {
          require('./feedback.cjs').record({ module:'ipc', operation:'ipc', level:'warn', channel:'adb:getDevices',
            outcome:'failure', errorType:'structured', errorCode, durationMs });
        } catch { /* Diagnostics must never change the result of a read-only probe. */ }
      });
      if (!result.available && !progressive) throw new Error(tr('无法读取设备列表，请运行环境自检。'));
      if (result.channels?.adb === 'ready') void updateRecovery?.observe(result.devices);
      require('./performance-monitor.cjs').syncDeviceConnections(result.devices);
      const models = fillMissingDeviceModels(result.devices);
      if (progressive && result.channels.adb==='ready' && result.devices.some(row=>row.serverSession)) {
        latest = result;
        startIdentity(result);
        // The inventory is already visible. Allow one identity read for
        // reconnects and possible USB + Wi-Fi pairs before the next 5 s poll.
        const reconnect = result.devices.some(row => row.previousChannel) &&
          probe.project(result.devices).some(row => row.verifyingConnection);
        const pair = result.devices.some(row => row.connectionType === 'tcp' && row.status === 'device') &&
          result.devices.some(row => row.transport === 'adb' && row.connectionType !== 'tcp' && row.status === 'device');
        let timer;
        try { await Promise.race([identity,new Promise(resolve=>{ timer=setTimeout(resolve,reconnect || pair ? 2300 : 350); })]); }
        finally { clearTimeout(timer); }
      }
      // Keep the progress listener alive for the bounded Windows transport
      // snapshot, even when the cold-start identity budget expires first.
      const [devices] = await Promise.all([models, routes]);
      return progressive ? view(result, devices) : devices;
    } catch (error) {
      console.error('ADB error:', error);
      throw new Error(tr('无法读取设备列表，请运行环境自检。'));
    } finally {
      latest = null;
    }
  });

  ipcMain.handle('scrcpy:start', async (event, { deviceId, settings, options }) => {
    let prepared;
    try {
      assertDeviceDiscoveryConfirmed(deviceId);
      if (options?.binding) resolveDeviceRef(deviceId,{deviceRef:options.binding,requireBinding:true});
      prepared = mirrorWorkflow ? await mirrorWorkflow.prepare(event, deviceId, settings, options) : { settings };
      if (prepared.alreadyActive) return { success: true, alreadyActive: true, message: tr('此设备的投屏会话仍在运行，请先核对现有窗口。') };
      const observe = mirrorWorkflow ? row => mirrorWorkflow.observe(prepared.ticket, row) : undefined;
      const bindProcess = proc => {
        mirrorWorkflow?.bindStop?.(prepared.ticket, () => proc.exitCode == null && proc.signalCode == null && proc.kill());
        const off = onConnectionChange(ref => {
          if (ref.id !== deviceId) return;
          off();
          scrcpyAudioModeCache.delete(deviceId);
          void stopScrcpyStartupProcess(proc);
        });
        proc.once('close',off);
      };
      const assertCurrent = () => {
        assertDeviceDiscoveryConfirmed(deviceId);
        if (mirrorWorkflow) mirrorWorkflow.guard(prepared.ticket);
      };
      const onAudioFallback = mirrorWorkflow ? attempt => mirrorWorkflow.beginAudioFallback(prepared.ticket, attempt) : undefined;
      assertCurrent?.();
      if (isHarmonyDevice(deviceId)) {
        const result = await require('./harmony-media-window.cjs').openWindow(deviceId);
        if (result.success === false) mirrorWorkflow?.fail(prepared.ticket);
        else if (result.pictureConfirmed) mirrorWorkflow?.completeHdc(prepared.ticket, result.mirrorOrdinal);
        return result;
      }
      const scrcpyPath = await findScrcpyPath();
      if (!scrcpyPath) {
        throw new Error(tr("Scrcpy 未安装或未添加到 PATH。请安装 Scrcpy 并确保在命令行中可用。\n\n安装方法：\n1. Windows: winget install scrcpy 或从 https://github.com/Genymobile/scrcpy/releases 下载\n2. 确保 scrcpy.exe 所在目录已添加到系统 PATH"));
      }

      let transferRetry = mirrorWorkflow ? await mirrorWorkflow.checkTransfer(prepared.ticket) : false;
      assertCurrent();
      const mirrorNumber = ++scrcpyMirrorSequence;
      let args = buildScrcpyArgs(deviceId, transferRetry ? settings : prepared.settings);
      let audioMode = prepared.audioMode === 'disabled' ? 'no-audio' : prepared.audioMode === 'default' ? 'normal' : scrcpyAudioModeCache.get(deviceId);
      if (!audioMode && !transferRetry) {
        let transferError;
        const audioAvailable = await probeScrcpyAudio(deviceId, scrcpyPath, args, {
          mirrorNumber, onDiagnostic: observe, assertCurrent, onTransferFailure: reason => { transferError = reason; }
        });
        assertCurrent();
        if (transferError && mirrorWorkflow) {
          await mirrorWorkflow.recoverTransfer(prepared.ticket, transferError);
          assertCurrent();
          transferRetry = true;
          args = buildScrcpyArgs(deviceId, settings);
        } else {
          audioMode = audioAvailable ? 'normal' : 'no-audio';
          scrcpyAudioModeCache.set(deviceId, audioMode);
        }
      }

      const onGlobalFallback = !transferRetry && prepared.profileMode === 'remembered' ? (attempt, audioFailed) => {
        mirrorWorkflow.beginGlobalFallback(prepared.ticket, attempt, audioFailed);
        scrcpyAudioModeCache.delete(deviceId);
        return buildScrcpyArgs(deviceId, settings);
      } : undefined;
      // A sync failure says nothing about audio support. Keep a known silent mode.
      const noAudio = audioMode === 'no-audio';
      const onTransferRetry = reason => ({
        args: buildScrcpyArgs(deviceId, settings, noAudio ? ['--no-audio'] : []),
        ready: mirrorWorkflow.recoverTransfer(prepared.ticket, reason),
      });
      return await startScrcpyProcess(deviceId, scrcpyPath, noAudio ? args.concat('--no-audio') : args, {
        retryWithoutAudio: !transferRetry && !noAudio, retriedWithoutAudio: noAudio, mirrorNumber,
        attemptNumber: transferRetry ? 2 : 1,
        onTransferRetry: !transferRetry && mirrorWorkflow ? onTransferRetry : undefined,
        onDiagnostic: observe, assertCurrent, onAudioFallback, onGlobalFallback, bindProcess
      });
    } catch (error) {
      if (prepared?.ticket) mirrorWorkflow?.fail(prepared.ticket);
      console.error('Scrcpy error:', error);
      throw error;
    }
  });

  // Basic device control handlers
  // 用户输入的 command（含 |、>、< 等）整体传给 Android shell 执行
  ipcMain.handle('adb:shell', async (event, { deviceId, command, binding }) => {
    const requestId = `${deviceId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      const deviceRef = binding && resolveDeviceRef(deviceId, {deviceRef:binding, requireBinding:true});
      const background = typeof process!=='undefined' && process.type==='browser' && process.platform==='win32' && Boolean(deviceRef?.transportId);
      if (isHarmonyDevice(deviceId) || background) {
        const abort = new AbortController();
        shellProcs.set(requestId, { deviceId, proc: { kill: () => abort.abort(), get killed() { return abort.signal.aborted; } }, settle: () => abort.abort() });
        try {
          const result = await runAdb(['-s', deviceId, 'shell', command], { deviceRef, signal: abort.signal, timeoutMs: SHELL_TIMEOUT_MS,
            ...(background && {queue:false,background:true}) });
          if (background && result.cancelled) return {success:false,cancelled:true,error:tr("命令已中断"),output:''};
          if (background && result.timedOut) return {success:false,
            error:tr("命令执行超时（{0} 秒），可能进入了交互式 Shell（如 su/sh/top），已自动结束", { 0: SHELL_TIMEOUT_MS / 1000 }),
            output:String(result.stdout||result.stderr||'').trim()};
          return { success: result.ok, output: String(result.stdout || '').trim(), error: result.error, cancelled: result.cancelled };
        } finally { shellProcs.delete(requestId); }
      }
      const result = await new Promise((resolve) => {
        const proc = spawnAdb(['-s', deviceId, 'shell', command], {
          deviceRef, encoding: 'utf8'
        });
        let stdout = '';
        let stderr = '';
        let settled = false;
        const entry = { proc, deviceId, timer: null, settle: null };

        const settle = (status) => {
          if (settled) return;
          settled = true;
          if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
          shellProcs.delete(requestId);
          resolve({ status, stdout: stdout.trim(), stderr: stderr.trim() });
        };
        entry.settle = settle;

        proc.stdout.on('data', (data) => { stdout += data.toString(); });
        proc.stderr.on('data', (data) => { stderr += data.toString(); });
        proc.on('error', () => settle('error'));

        // 超时兜底：su 等交互式命令会一直挂起，到点强制结束并返回已收集输出
        entry.timer = setTimeout(() => {
          try { proc.kill(); } catch (e) {}
          settle('timeout');
        }, SHELL_TIMEOUT_MS);

        shellProcs.set(requestId, entry);

        proc.on('close', (code) => {
          settle(code === 0 ? 'ok' : 'fail');
        });
      });

      if (deviceRef) resolveDeviceRef(deviceId, {deviceRef, requireBinding:true});
      if (result.status === 'ok') {
        return { success: true, output: result.stdout };
      }
      if (result.status === 'fail') {
        return { success: false, error: result.stderr || tr("命令执行失败（退出码异常）"), output: result.stdout };
      }
      if (result.status === 'timeout') {
        const hint = tr("命令执行超时（{0} 秒），可能进入了交互式 Shell（如 su/sh/top），已自动结束", { 0: SHELL_TIMEOUT_MS / 1000 });
        return { success: false, error: hint, output: result.stdout || result.stderr };
      }
      if (result.status === 'cancelled') {
        return { success: false, cancelled: true, error: tr("命令已中断"), output: result.stdout };
      }
      return { success: false, error: result.stderr || tr("命令启动失败") };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // 中断指定设备正在执行的 shell 命令
  ipcMain.handle('adb:shell:cancel', async (event, { deviceId }) => {
    let killed = 0;
    for (const [id, entry] of [...shellProcs]) {
      if (entry.deviceId !== deviceId) continue;
      try { if (!entry.proc.killed) entry.proc.kill(); } catch (e) {}
      entry.settle('cancelled');
      killed++;
    }
    return { success: true, killed };
  });

  // Screenshot: pull file from device
  ipcMain.handle('adb:screenshot', async (event, { deviceId, localPath }) => {
    try {
      let output;
      if (isHarmonyDevice(deviceId)) {
        const captured = await require('./harmony-media.cjs').captureScreenshot(deviceId, localPath);
        if (!captured.ok) return { success: false, ...captured };
        output = captured.cleanupWarning || '';
      } else {
        await runAdbText(['-s', deviceId, 'shell', 'screencap', '-p', '/sdcard/screen.png']);
        output = await runAdbText(['-s', deviceId, 'pull', '/sdcard/screen.png', localPath]);
      }
      const saved = screenshots.remember(localPath);
      try {
        const media = await recordMedia({ type: 'image', deviceId, path: localPath, createdAt: Date.now() });
        return { success: true, output, ...saved, mediaId: media.id };
      } catch (error) {
        return { success: true, output, ...saved, historyWarning: tr("截图已保存，但最近文件记录失败：{0}", { 0: error.message }) };
      }
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Reboot device
  ipcMain.handle('adb:reboot', async (event, { deviceId, binding }) => {
    try {
      if (binding) resolveDeviceRef(deviceId,{deviceRef:binding,requireBinding:true});
      if (isHarmonyDevice(deviceId)) {
        const result = await require('./hdc-runtime.cjs').runHdc(deviceId, ['target', 'boot'], { timeoutMs: 15000 });
        return result.ok ? { success: true, message: tr('重启请求已发送，设备可能短暂断开。') } : { success: false, error: result.error };
      }
      spawnAdb(['-s', deviceId, 'reboot'], {
        detached: true,
        stdio: 'ignore'
      }).unref();
      return { success: true, message: tr("设备正在重启") };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Reboot to loader mode
  ipcMain.handle('adb:rebootLoader', async (event, { deviceId, binding }) => {
    try {
      if (binding) resolveDeviceRef(deviceId,{deviceRef:binding,requireBinding:true});
      if (isHarmonyDevice(deviceId)) throw unsupportedDeviceOperation('Loader');
      spawnAdb(['-s', deviceId, 'reboot', 'loader'], {
        detached: true,
        stdio: 'ignore'
      }).unref();
      return { success: true, message: tr("设备正在进入loader模式") };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('adb:unlock', async (event, { deviceId, binding }) => {
    try {
      if (binding) resolveDeviceRef(deviceId,{deviceRef:binding,requireBinding:true});
      if (isHarmonyDevice(deviceId)) throw unsupportedDeviceOperation('Unlock');
      const adbCommand = getAndroidToolCommand('adb.exe');
      const fastbootCommand = getAndroidToolCommand('fastboot.exe');
      const unlockPlan = await resolveUnlockPlan(deviceId);
      if (binding) resolveDeviceRef(deviceId,{deviceRef:binding,requireBinding:true});
      const reboot = await runTool(adbCommand, ['-s', deviceId, 'reboot', 'bootloader'], UNLOCK_ADB_REBOOT_TIMEOUT_MS);
      if (!reboot.success) {
        return { success: false, error: tr("进入 bootloader 失败：{0}", { 0: reboot.error }) };
      }

      const unlock = await runTool(fastbootCommand, unlockPlan.unlockArgs, UNLOCK_FASTBOOT_COMMAND_TIMEOUT_MS);
      if (!unlock.success) {
        return { success: false, error: tr("Unlock 失败：{0}", { 0: unlock.error }) };
      }
      if (!hasFastbootFinished(unlock.output)) {
        return { success: false, error: tr("Unlock 未检测到 Finished 标识：{0}", { 0: unlock.output || tr("无输出") }) };
      }

      for (let rebootIndex = 1; rebootIndex <= unlockPlan.rebootCount; rebootIndex += 1) {
        const fastbootReboot = await runTool(fastbootCommand, ['reboot'], 30000);
        const rebootLabel = unlockPlan.rebootCount > 1 ? tr("第 {0} 次", { 0: rebootIndex }) : '';
        if (!fastbootReboot.success) {
          return { success: false, error: tr("Unlock 已执行，但{0}重启失败：{1}", { 0: rebootLabel, 1: fastbootReboot.error }) };
        }
        if (!hasFastbootFinished(fastbootReboot.output)) {
          return { success: false, error: tr("Unlock 已执行，但{0}重启未检测到 Finished 标识：{1}", { 0: rebootLabel, 1: fastbootReboot.output || tr("无输出") }) };
        }
      }

      return {
        success: true,
        message: tr("Unlock 已完成，设备正在重启")
      };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Adb root
  ipcMain.handle('adb:root', async (event, { deviceId }) => {
    try {
      if (isHarmonyDevice(deviceId)) {
        const result = await require('./hdc-runtime.cjs').runHdc(deviceId, ['smode']);
        return result.ok ? { success: true, message: tr('调试提权请求已发送，请等待设备重新连接后核对。') } : { success: false, error: result.error };
      }
      const output = await runAdbText(['-s', deviceId, 'root']);
      if (output.includes('restarting') || output.includes('running as root')) {
        return { success: true, message: output || tr("Root 权限获取成功") };
      } else {
        return { success: false, error: output || tr("Root 权限获取失败，设备可能不支持或未解锁") };
      }
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Adb remount
  ipcMain.handle('adb:remount', async (event, { deviceId }) => {
    try {
      if (isHarmonyDevice(deviceId)) {
        const result = await require('./hdc-runtime.cjs').runHdc(deviceId, ['target', 'mount']);
        return result.ok ? { success: true, message: result.stdout || tr('挂载请求已完成。') } : { success: false, error: result.error };
      }
      const result = await runAdb(['-s', deviceId, 'remount']);
      return require('./adb-remount.cjs').remountResult(result, adbOutput(result));
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Wi-Fi Connection
  ipcMain.handle('adb:connect', async (event, ipAddress, options) => {
    try {
      const { connectionAddress, connectDevice } = require('./device-connection.cjs');
      if (!isHarmonyDevice(ipAddress)) await updateRecovery?.cancel(connectionAddress(ipAddress));
      return await connectDevice(ipAddress, { adbOnly: options?.adbOnly === true, source: options?.source });
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Install APK
  ipcMain.handle('adb:install', async (event, { deviceId, apkPath }) => {
    try {
      if (isHarmonyDevice(deviceId)) {
        const result = await require('./harmony-apps.cjs').installPackage(deviceId, apkPath);
        return result.ok ? { success: true, message: tr('安装成功') } : { success: false, error: result.error, code: result.code };
      }
      const output = await runAdbText(['-s', deviceId, 'install', '-r', '-d', apkPath], { timeoutMs: 120000 })
        .finally(() => require('./package-inventory.cjs').inventory.invalidate(deviceId));
      if (output.includes('Success')) {
        return { success: true, message: tr("安装成功") };
      } else {
        return { success: false, error: output || tr("安装失败") };
      }
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Push APK to device
  ipcMain.handle('adb:push', async (event, { deviceId, localPath, remotePath, binding }) => {
    try {
      const deviceRef = binding && resolveDeviceRef(deviceId, {deviceRef:binding,requireBinding:true});
      if (isHarmonyDevice(deviceId)) {
        const result = await require('./hdc-runtime.cjs').runHdc(deviceId, ['file', 'send', localPath, remotePath], {
          timeoutMs:120000, assertCurrent:()=>resolveDeviceRef(deviceId,{deviceRef})
        });
        if (deviceRef) resolveDeviceRef(deviceId,{deviceRef});
        return result.ok ? { success: true, message: tr('推送成功') } : { success: false, error: result.error };
      }
      const output = await runAdbText(['-s', deviceId, 'push', localPath, remotePath], { deviceRef, timeoutMs: 120000 });
      if (output.includes('pushed') || output.includes('pushing')) {
        return { success: true, message: tr("推送成功") };
      } else {
        return { success: false, error: output || tr("推送失败") };
      }
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Pull file from device
  ipcMain.handle('adb:pull', async (event, { deviceId, remotePath, localPath }) => {
    try {
      if (isHarmonyDevice(deviceId)) {
        const result = await require('./hdc-runtime.cjs').runHdc(deviceId, ['file', 'recv', remotePath, localPath], { timeoutMs: 120000 });
        return result.ok ? { success: true, message: tr('文件已保存到 {0}', { 0: localPath }) } : { success: false, error: result.error };
      }
      const output = await runAdbText(['-s', deviceId, 'pull', remotePath, localPath], { timeoutMs: 120000 });
      if (output.includes('pulled') || output.includes('pulling')) {
        return { success: true, message: tr("拉取成功！\n设备: {0}\n本地: {1}", { 0: remotePath, 1: localPath }) };
      } else if (output.includes('does not exist')) {
        return { success: false, error: tr("文件不存在") };
      } else {
        return { success: false, error: output || tr("拉取失败") };
      }
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // List files on device (for browsing APK paths)
  ipcMain.handle('adb:shellLs', async (event, { deviceId, path }) => {
    try {
      if (isHarmonyDevice(deviceId)) return await require('./harmony-files.cjs').listHarmonyDirectory(deviceId, path);
      return await require('./android-directory-listing.cjs').listAndroidDirectory(deviceId, path, runAdbText);
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Disconnect Device
  ipcMain.handle('adb:disconnect', async (event, deviceId, binding) => {
    try {
      if (binding) resolveDeviceRef(deviceId,{deviceRef:binding,requireBinding:true,allowOffline:true});
      await updateRecovery?.cancel(deviceId, true);
      if (binding) resolveDeviceRef(deviceId,{deviceRef:binding,requireBinding:true,allowOffline:true});
      return await require('./device-connection.cjs').disconnectDevice(deviceId);
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

}

module.exports = {
  register,
  startUpdateRecovery,
  saveUpdateConnections: updating => updateRecovery?.save(updating),
  stopAllShellProcs,
  stopAllScreenRecords,
  hasActiveScreenRecords,
};
