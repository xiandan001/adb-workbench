const { performance } = require('node:perf_hooks');
const { randomUUID } = require('node:crypto');
const { tr } = require('./localization.cjs');

const BEFORE_MS = 30_000, AFTER_MS = 15_000, COOLDOWN_MS = 60_000, LIMIT_MS = 30 * 60_000;
const SAMPLE_MS = 5000, MAX_CLIPS = 10, LOG_BYTES = 2 * 1024 * 1024, LOG_RECORDS = 4096;
const allowedDevice = /^[A-Za-z0-9_.:[\]-]{1,160}$/;

// This is a time window of host receipt, not a claim that a remote clock is in sync.
function createLogWindow() {
  const records = [];
  let head = 0, bytes = 0, lostAt = -Infinity;
  function push(record, floor = -Infinity) {
    records.push(record); bytes += record.bytes;
    while (records[head].mono < floor || records.length - head > LOG_RECORDS || bytes > LOG_BYTES) {
      const removed = records[head++]; bytes -= removed.bytes;
      if (removed.mono >= floor) lostAt = Math.max(lostAt, removed.mono);
      if (head === records.length) break;
    }
    if (head >= LOG_RECORDS) { records.splice(0, head); head = 0; }
  }
  return { push, recent: (start, end) => records.slice(head).filter(item => item.mono >= start && item.mono <= end),
    lostSince: floor => lostAt >= floor, noteLoss: mono => { lostAt = Math.max(lostAt, mono); } };
}

function createAutoReproduction({ verifyDevice, openLogs, samplePerformance, saveClip, publish = () => {},
  now = Date.now, monotonic = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
  let active = null, closed = false;
  let last = { phase: 'idle', count: 0 };
  const state = () => ({ ...last });
  function update(runtime, patch = {}) {
    last = { phase: runtime.phase, deviceId: runtime.deviceId, startedAt: runtime.startedAt, count: runtime.count,
      lastSessionId: runtime.lastSessionId, reason: runtime.reason, error: runtime.error, ...patch };
    try { publish(state()); } catch { /* A closing renderer does not own capture. */ }
  }
  function schedule(action, delay) {
    const timer = setTimer(action, delay);
    timer?.unref?.();
    return timer;
  }
  function addWarning(clip, code) { clip.warnings.add(code); }
  function newClip(runtime, mono, at, kind) {
    const clip = { kind, at, mono, floor: Math.max(runtime.readyAt, mono - BEFORE_MS), until: mono + AFTER_MS,
      logs: createLogWindow(), performance: runtime.performance.filter(item => item.mono >= mono - BEFORE_MS), warnings: new Set() };
    for (const item of runtime.logs.recent(clip.floor, mono)) clip.logs.push(item);
    if (mono - runtime.readyAt < BEFORE_MS) addWarning(clip, 'before');
    if (runtime.logs.lostSince(clip.floor)) addWarning(clip, 'log-limit');
    if (runtime.performanceErrorAt >= clip.floor) addWarning(clip, 'performance');
    return clip;
  }

  function trigger(runtime, kind, mono, at) {
    if (active !== runtime || runtime.phase !== 'monitoring' || mono - runtime.lastTrigger < COOLDOWN_MS || runtime.count >= MAX_CLIPS) return;
    runtime.lastTrigger = mono;
    runtime.clip = newClip(runtime, mono, at, kind);
    runtime.phase = 'capturing';
    update(runtime);
    runtime.captureTimer = schedule(() => {
      runtime.phase = 'saving'; update(runtime);
      void persist(runtime).then(ok => {
        if (active !== runtime || runtime.phase === 'stopping') return;
        if (!ok || runtime.count >= MAX_CLIPS) { void stop(ok ? 'quota' : 'save'); return; }
        runtime.phase = 'monitoring'; update(runtime);
      });
    }, AFTER_MS);
  }

  function persist(runtime, stopReason) {
    clearTimer(runtime.captureTimer);
    if (!runtime.clip) return runtime.saving || Promise.resolve(true);
    const clip = runtime.clip;
    runtime.clip = null;
    const ended = monotonic();
    if (ended < clip.until || stopReason === 'connection') addWarning(clip, 'after');
    if (stopReason === 'connection') addWarning(clip, 'connection');
    if (clip.logs.lostSince(clip.floor)) addWarning(clip, 'log-limit');
    if (!clip.performance.length) addWarning(clip, 'performance');
    const build = { deviceId: runtime.deviceId, title: runtime.title, kind: clip.kind,
      startedAt: clip.at - (clip.mono - clip.floor), endedAt: clip.at + Math.max(0, Math.min(ended, clip.until) - clip.mono),
      marker: { id: randomUUID(), at: clip.at, offsetMs: clip.mono - clip.floor, videoOffsetMs: null },
      logs: clip.logs.recent(clip.floor, clip.until), performance: clip.performance, originMono: clip.floor, warnings: [...clip.warnings] };
    runtime.saving = Promise.resolve().then(() => saveClip(build)).then(session => {
      runtime.count++; runtime.lastSessionId = session.id;
      return true;
    }).catch(error => {
      runtime.error = String(error?.message || tr('异常证据保存失败，请检查磁盘空间后重试。')).slice(0, 1000);
      return false;
    }).finally(() => { runtime.saving = null; });
    return runtime.saving;
  }

  function collectLog(runtime, { text, kind } = {}) {
    if (active !== runtime || !['monitoring', 'capturing', 'saving'].includes(runtime.phase) || typeof text !== 'string' || !text) return;
    const mono = monotonic(), at = now();
    const safe = text.slice(0, 8192);
    const record = { text: safe, bytes: Buffer.byteLength(JSON.stringify(safe)) + 96, at, mono };
    runtime.logs.push(record, mono - BEFORE_MS);
    if (runtime.clip && mono <= runtime.clip.until) runtime.clip.logs.push(record);
    if (safe.length !== text.length) logLoss(runtime);
    if (kind === 'crash' || kind === 'anr') trigger(runtime, kind, mono, at);
  }
  function logLoss(runtime) {
    if (active !== runtime) return;
    runtime.logs.noteLoss(monotonic());
    if (runtime.clip) addWarning(runtime.clip, 'log-limit');
  }

  function metric(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null; }
  async function sample(runtime) {
    if (active !== runtime || !['monitoring', 'capturing', 'saving'].includes(runtime.phase)) return;
    try {
      const value = await samplePerformance(runtime.deviceId, runtime.deviceRef);
      if (active !== runtime || runtime.phase === 'stopping') return;
      const mono = monotonic(), at = now(), cpu = metric(value?.cpu?.usage), memory = metric(value?.memory?.usage);
      if (cpu === null && memory === null || value?.sampleError) throw new Error(tr('性能采样失败'));
      const item = { mono, at, snapshot: { cpu: { usage: cpu }, memory: { usage: memory } } };
      runtime.performance = [...runtime.performance.filter(entry => entry.mono >= mono - BEFORE_MS), item].slice(-32);
      if (runtime.clip && mono <= runtime.clip.until) runtime.clip.performance.push(item);
      runtime.highCpu = cpu !== null && cpu >= 90 ? runtime.highCpu + 1 : 0;
      runtime.highMemory = memory !== null && memory >= 90 ? runtime.highMemory + 1 : 0;
      const elevated = runtime.highCpu >= 2 || runtime.highMemory >= 2;
      if (elevated && !runtime.performanceElevated) trigger(runtime, 'performance', mono, at);
      runtime.performanceElevated = elevated;
    } catch (error) {
      if (active !== runtime || runtime.phase === 'stopping') return;
      if (error?.code === 'AUTO_CAPTURE_CONNECTION') { lostConnection(runtime); return; }
      runtime.highCpu = 0; runtime.highMemory = 0; runtime.performanceErrorAt = monotonic();
      if (runtime.clip) addWarning(runtime.clip, 'performance');
    } finally {
      if (active === runtime && ['monitoring', 'capturing', 'saving'].includes(runtime.phase)) runtime.sampleTimer = schedule(() => void sample(runtime), SAMPLE_MS);
    }
  }

  function lostConnection(runtime) {
    if (active !== runtime || runtime.phase === 'stopping') return;
    runtime.error = tr('日志连接已中断。请检查设备连接后手动重新开启，未自动重连。');
    void stop('connection');
  }

  async function start({ deviceId, title } = {}) {
    if (closed || active) return { ok: false, error: tr('已有自动留证在运行，请先停止后重试。') };
    if (typeof deviceId !== 'string' || !allowedDevice.test(deviceId) || typeof title !== 'string' || !title.trim() || title.length > 100) {
      return { ok: false, error: tr('请填写会话名称并选择一台在线设备。') };
    }
    const runtime = { phase: 'starting', deviceId, title: title.replace(/[\x00-\x1f\x7f]/g, ' ').trim(), startedAt: now(), logs: createLogWindow(),
      performance: [], performanceErrorAt: -Infinity, lastTrigger: -Infinity, count: 0, highCpu: 0, highMemory: 0 };
    active = runtime; update(runtime);
    try {
      runtime.deviceRef = await verifyDevice(deviceId);
      if (active !== runtime || runtime.phase !== 'starting') return { ok: false, error: tr('操作已取消') };
      runtime.readyAt = monotonic();
      runtime.logStream = openLogs(deviceId, { onLog: entry => collectLog(runtime, entry), onLoss: () => logLoss(runtime), onEnd: () => lostConnection(runtime) }, runtime.deviceRef);
      runtime.phase = 'monitoring';
      runtime.limitTimer = schedule(() => void stop('limit'), LIMIT_MS);
      update(runtime);
      void sample(runtime);
      return { ok: true, auto: state() };
    } catch (error) {
      if (active === runtime) { runtime.error = String(error?.message || tr('自动留证未能启动。')).slice(0, 1000); await stop('start-failed'); }
      return { ok: false, error: runtime.error || tr('操作已取消') };
    }
  }
  function stop(reason = 'manual') {
    const runtime = active;
    if (!runtime) return Promise.resolve({ ok: true, auto: state() });
    if (runtime.phase === 'stopping') return runtime.stopping;
    runtime.phase = 'stopping'; runtime.reason = reason;
    clearTimer(runtime.limitTimer); clearTimer(runtime.sampleTimer); clearTimer(runtime.captureTimer);
    update(runtime);
    runtime.stopping = (async () => {
      try { runtime.logStream?.stop(); } catch { /* This process is owned solely by the monitor. */ }
      const persisted = await persist(runtime, reason);
      runtime.phase = 'idle'; active = null; update(runtime);
      return persisted ? { ok: true, auto: state() } : { ok: false, error: runtime.error, auto: state() };
    })();
    return runtime.stopping;
  }
  return { start, stop, state, hasActive: () => Boolean(active), cleanup: () => { closed = true; return stop('manual'); } };
}

module.exports = { createAutoReproduction, createLogWindow, BEFORE_MS, AFTER_MS, COOLDOWN_MS, LIMIT_MS };
