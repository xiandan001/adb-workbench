const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { tr } = require('./localization.cjs');
const { createReproductionStore } = require('./reproduction-store.cjs');
const { trackCapture } = require('./reproduction-segments.cjs');
const { appName, identityRelation } = require('./reproduction-target.cjs');

const ACTIVE = new Set(['starting', 'recording', 'stopping']);
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const clean = (value, max) => String(value || '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, max);
function normalizeSelection(value) {
  if (!plain(value) || Object.keys(value).some(key => !['video', 'logs', 'performance', 'serial', 'ssh'].includes(key))) throw new Error(tr('请选择有效的复现采集来源。'));
  const result = { video: value.video === true, logs: value.logs === true, performance: value.performance === true, serial: [], ssh: [] };
  for (const key of ['video', 'logs', 'performance']) if (value[key] !== undefined && typeof value[key] !== 'boolean') throw new Error(tr('请选择有效的复现采集来源。'));
  for (const [kind, fields, max] of [['serial', ['workspace', 'sessionId'], 2], ['ssh', ['sessionId', 'terminalId'], 4]]) {
    if (!Array.isArray(value[kind] || []) || (value[kind] || []).length > max) throw new Error(tr('请选择有效的复现采集来源。'));
    for (const ref of value[kind] || []) {
      if (!plain(ref) || Object.keys(ref).length !== fields.length || fields.some(key => typeof ref[key] !== 'string' || !ref[key] || ref[key].length > 180)) throw new Error(tr('请选择有效的复现采集来源。'));
      if (kind === 'serial' && !['rs232', 'terminal'].includes(ref.workspace)) throw new Error(tr('请选择有效的复现采集来源。'));
      result[kind].push(Object.fromEntries(fields.map(key => [key, ref[key]])));
    }
    if (new Set(result[kind].map(ref => JSON.stringify(ref))).size !== result[kind].length) throw new Error(tr('请选择有效的复现采集来源。'));
  }
  if (!result.video && !result.logs && !result.performance && !result.serial.length && !result.ssh.length) throw new Error(tr('至少勾选一个采集来源。'));
  return result;
}

function createReproductionService({ directory, recording, startLog, samplePerformance, sourceSnapshots, verifyDevice, currentTarget, readAppVersion,
  broadcast = () => {}, now = Date.now, monotonic = () => performance.now(), intervalMs = 1000, backgroundFirstSample = false,
  setTimer = setTimeout, clearTimer = clearTimeout, store = createReproductionStore(directory) }) {
  let active = null, initializing, starting = false, pendingStart = null, closed = false;
  const listeners = new Set();
  const unsaved = new Map();
  const visible = session => JSON.parse(JSON.stringify(session));
  async function initialize() {
    if (!initializing) initializing = (async () => {
      const existing = await store.list();
      for (const session of existing.sessions) if (ACTIVE.has(session.status)) {
        session.status = 'interrupted'; session.endedAt = now();
        session.warnings = [...session.warnings.slice(0, 29), tr('上次采集未正常结束，已保留已有证据，不会自动恢复采集。')];
        await store.save(session);
      }
    })().catch(error => { initializing = null; throw error; });
    return initializing;
  }
  async function notify(runtime) {
    await store.save(runtime.session);
    publish(runtime.session);
  }
  function publish(value) {
    const session = visible(value);
    try { broadcast({ session }); } catch { /* Persisted evidence does not depend on a renderer. */ }
    for (const listener of listeners) { try { listener(session); } catch { /* Isolate status subscribers. */ } }
  }
  function warning(runtime, message) {
    const value = clean(message, 2000);
    if (value && !runtime.session.warnings.includes(value) && runtime.session.warnings.length < 30) runtime.session.warnings.push(value);
  }
  function file(runtime, name, label, data) {
    let item = runtime.session.files.find(item => item.name === name);
    if (!item) { item = { name, label, bytes: 0, truncated: false }; runtime.session.files.push(item); }
    if (Number.isSafeInteger(data?.bytes) && data.bytes >= 0) item.bytes = data.bytes;
    item.truncated ||= data?.truncated === true;
    if (data?.error) warning(runtime, data.error);
    return item;
  }
  async function openLog(runtime, resumeBytes) {
    const { session, tracker } = runtime;
    const logPath = await store.filePath(session.id, 'device.log', resumeBytes !== undefined);
    if (runtime.stopping) return;
    runtime.logger = await startLog({ deviceId:session.deviceId, deviceRef:tracker?.ref, isCurrent:tracker?.current, recheck:tracker?.check,
      videoPath:logPath.replace(/\.log$/, '.mp4'), onChunk:runtime.timeline.write, resumeBytes });
  }
  async function closeLog(runtime) {
    const logger = runtime.logger;
    runtime.logger = null;
    if (!logger) return;
    try { file(runtime, 'device.log', tr('设备日志'), await logger.stop()); }
    catch (error) { warning(runtime, error.message); }
  }
  async function checkSegment(runtime, final) {
    const tracker = runtime.tracker;
    if (!tracker || await tracker.check()) return true;
    await closeLog(runtime);
    if (final || runtime.stopping || !await tracker.resume() || runtime.stopping) return false;
    runtime.lastPerformance = -Infinity;
    const previous = runtime.session.files.find(item=>item.name==='device.log');
    if (previous && !previous.truncated) {
      try { await openLog(runtime, previous.bytes); } catch(error) { warning(runtime,error.message); }
    }
    return true;
  }
  async function sample(runtime, initial = false, final = false) {
    if (active !== runtime || (closed || runtime.stopping) && !final) return;
    if (!await checkSegment(runtime, final)) { await notify(runtime); return; }
    const sources = await sourceSnapshots(runtime.session.selection, runtime.cursors, false);
    if (active !== runtime || runtime.stopping && !final) return;
    runtime.cursors = sources.cursors;
    if (runtime.tracker && !runtime.tracker.current() && !await runtime.tracker.check()) { await notify(runtime); return; }
    for (const item of sources.items) {
      if (item.warning) warning(runtime, item.warning);
      if (!item.text) continue;
      const result = await store.append(runtime.session.id, item.name, { at: now(), offsetMs: Math.max(0, monotonic() - runtime.monotonicStart), sourceTime: 'host-receipt', text: item.text }, 8 * 1024 * 1024);
      file(runtime, item.name, item.label, { ...result, truncated: result.truncated || item.truncated });
      if (result.truncated) warning(runtime, tr('部分来源达到采集上限，已保留已有内容并标记不完整。'));
    }
    if (!final && !runtime.stopping && runtime.session.selection.performance && (initial || monotonic() - runtime.lastPerformance >= 5000)) {
      try {
        if (runtime.tracker && !runtime.tracker.current() && !await runtime.tracker.check()) { await notify(runtime); return; }
        if (closed || runtime.stopping || active!==runtime) return;
        runtime.lastPerformance = monotonic();
        const snapshot = await samplePerformance(runtime.session.deviceId, runtime.tracker?.ref, runtime.session.id);
        // The worker timestamps CPU/memory before the slower frame queries. Only
        // accept a clock mapping inside this request, never across a wall-clock jump.
        const received=monotonic(), wall=now(), elapsed=received-runtime.lastPerformance;
        const lag=wall-snapshot.timestamp;
        const stamp=Number.isFinite(lag)&&lag>=0&&lag<=elapsed+1 ? received-Math.min(lag,elapsed) : received;
        if (active !== runtime || (runtime.stopping && stamp>runtime.stopAt)) return;
        if (runtime.tracker && !await runtime.tracker.check()) { await notify(runtime); return; }
        if (snapshot.sampleError) throw Error(snapshot.sampleError);
        const { conditions, deviceId } = runtime.session;
        if (conditions) {
          const foreground = appName(snapshot.fps?.foreground?.packageName);
          if (foreground && !conditions.packageName) {
            let version = '';
            try { version = await readAppVersion?.(deviceId, runtime.tracker.ref, foreground); }
            catch { /* Optional version metadata must not discard the sample. */ }
            if (!runtime.tracker.current() && !await runtime.tracker.check()) { await notify(runtime); return; }
            conditions.packageName = foreground;
            conditions.appVersion = version || '';
          }
          conditions.foregroundPackage = foreground;
          if (!foreground) conditions.foregroundUnverified = true;
          else if (foreground !== conditions.packageName) conditions.foregroundMismatch ||= foreground;
        }
        const result = await store.append(runtime.session.id, 'performance.jsonl', { at: Math.round(wall-(received-stamp)), offsetMs: Math.max(0, stamp-runtime.monotonicStart),
          segment:runtime.session.segments?.length, sourceTime: 'host-sample', snapshot }, 2 * 1024 * 1024);
        file(runtime, 'performance.jsonl', tr('性能采样'), result);
      } catch (error) { warning(runtime, tr('性能采样未完成：{0}', { 0: clean(error.message, 500) })); }
    }
    if (runtime.logger) file(runtime, 'device.log', tr('设备日志'), runtime.logger.info());
    await notify(runtime);
  }
  function sampleInBackground(runtime,initial=false) {
    runtime.sampling = sample(runtime,initial).catch(error => warning(runtime, error.message)).finally(() => {
      runtime.sampling = null;
      if (!closed && active === runtime && !runtime.stopping) schedule(runtime);
    });
  }
  function schedule(runtime) {
    const remaining=runtime.session.selection.performance?runtime.lastPerformance+5000-monotonic():intervalMs;
    runtime.timer = setTimer(() => {
      if (closed || active !== runtime || runtime.stopping) return;
      if (monotonic() - runtime.monotonicStart >= runtime.session.durationLimitMs) { void stop({ id: runtime.session.id }).catch(() => {}); return; }
      sampleInBackground(runtime);
    }, remaining>0?Math.min(intervalMs,Math.ceil(remaining)):intervalMs);
    runtime.timer?.unref?.();
  }
  async function start(args = {}, {traceId} = {}) {
    if (closed || starting || active) return { ok: false, error: tr('已有复现采集正在进行，请先结束当前会话。') };
    starting = true;
    let resolveStart;
    const startToken = { cancelled: false, done: new Promise(resolve => { resolveStart = resolve; }) };
    pendingStart = startToken;
    const assertStarting = () => { if (closed || startToken.cancelled) throw Object.assign(new Error(tr('操作已取消')), { code: 'CANCELLED' }); };
    try {
      await initialize();
      assertStarting();
      const selection = normalizeSelection(args.selection);
      if (typeof args.deviceId !== 'string' || !/^[A-Za-z0-9_.:[\]-]{1,160}$/.test(args.deviceId)
        || typeof args.title !== 'string' || !args.title.trim() || args.title.length > 100
        || !Number.isInteger(args.durationMs) || args.durationMs < 10000 || args.durationMs > 300000) throw new Error(tr('复现会话的名称、设备或时长无效。'));
      const baseline = args.retestOf ? await store.load(args.retestOf) : null;
      assertStarting();
      if (args.ideRetest && (!baseline || baseline.automatic || baseline.deviceId !== args.deviceId ||
        !appName(args.packageName) || args.packageName !== baseline.conditions?.packageName ||
        (args.projectName && baseline.projectName && args.projectName !== baseline.projectName))) {
        throw Error(tr('设备或采集条件已变化，请重新核对。'));
      }
      const packageName = appName(baseline?.conditions?.packageName) || args.packageName;
      const target = await verifyDevice(args.deviceId, args.binding, packageName);
      assertStarting();
      const initialSources = await sourceSnapshots(selection, {}, true);
      assertStarting();
      if (initialSources.items.some(item => item.unavailable)) throw new Error(tr('所选串口或 SSH 会话已变化，请重新选择。'));
      const session = { schemaVersion: 1, id: randomUUID(), title: clean(args.title, 100), deviceId: args.deviceId,
        status: 'starting', selection, startedAt: now(), durationLimitMs: args.durationMs, files: [], markers: [], warnings: [], clockBasis: 'host-monotonic' };
      if(traceId)session.traceId=traceId;
      const projectName = baseline?.projectName || args.projectName;
      if (typeof projectName === 'string' && projectName.trim()) session.projectName = clean(projectName.trim(), 128);
      if(args.retestOf){
        if(!['completed','partial'].includes(baseline.status)||!require('./reproduction-insights.cjs').compatible(session,baseline))
          throw Error(tr('设备或采集条件已变化，请重新核对。'));
        if (identityRelation(baseline.conditions, target?.conditions) === 'different') throw Error(tr('设备或采集条件已变化，请重新核对。'));
        session.retestOf=baseline.id;
      }
      await store.create(session);
      let resolveLaunched;
      const runtime = { session, startToken, launched: new Promise(resolve => { resolveLaunched = resolve; }), cursors: initialSources.cursors,
        monotonicStart: monotonic(), lastPerformance: 0, sampling: null, timer: null, stopping: false };
      active = runtime;
      runtime.tracker = trackCapture(session,target,{ currentTarget,verifyDevice,
        offset:()=>Math.max(0,monotonic()-runtime.monotonicStart),
        warn:()=>warning(runtime,tr('设备连接发生变化，缺口期间未合并设备数据。')) });
      try {
        await notify(runtime);
        assertStarting();
        if (selection.video) {
          runtime.videoMonotonicStart = monotonic();
          session.videoAnchorMs = Math.max(0,runtime.videoMonotonicStart-runtime.monotonicStart);
          const result = await recording.start({ deviceId: session.deviceId, deviceRef:runtime.tracker?.ref, withLogs: false });
          if (!result.success) throw new Error(result.error || tr('复现录屏未能启动。'));
          runtime.recordingId = result.session.id; session.recordingId = runtime.recordingId; session.videoStartedAt = result.session.startedAt;
          assertStarting();
        }
        if (selection.logs) {
          assertStarting();
          runtime.timeline = require('./reproduction-receipt.cjs').createReceipt({
            offset:()=>Math.max(0,monotonic()-runtime.monotonicStart),now,
            appendJsonl:(block,limit)=>store.appendJsonl(session.id,'device-timeline.jsonl',block,limit)
          });
          await openLog(runtime);
          assertStarting();
        }
        session.status = 'recording';
        if(backgroundFirstSample&&selection.performance){
          await notify(runtime);
          assertStarting();
          resolveLaunched();
          sampleInBackground(runtime,true);
        }else{
          await sample(runtime, true); assertStarting(); resolveLaunched(); schedule(runtime);
        }
        return { ok: true, session: visible(session) };
      } catch (error) {
        warning(runtime, error.message);
        resolveLaunched();
        await stop({ id: session.id });
        return { ok: false, error: clean(error.message, 1000), session: visible(session) };
      }
    } catch (error) { return { ok: false, error: clean(error.message, 1000) }; }
    finally { starting = false; resolveStart(); if (pendingStart === startToken) pendingStart = null; }
  }
  async function mark({ id, note } = {}) {
    const runtime = active;
    if (!runtime || runtime.session.id !== id || runtime.stopping || runtime.session.status !== 'recording') return { ok: false, error: tr('当前会话没有正在采集。') };
    if (typeof note !== 'string' || !note.trim() || note.length > 240 || runtime.session.markers.length >= 100) return { ok: false, error: tr('标记内容无效或已达到 100 条上限。') };
    const at = now();
    const marker = { id: randomUUID(), note: clean(note.trim(), 240), at, offsetMs: Math.max(0, monotonic() - runtime.monotonicStart),
      videoOffsetMs: Number.isFinite(runtime.videoMonotonicStart) ? Math.max(0, monotonic() - runtime.videoMonotonicStart) : null };
    runtime.session.markers.push(marker);
    await notify(runtime); return { ok: true, marker, session: visible(runtime.session) };
  }
  async function stop({ id } = {}) {
    const runtime = active;
    if (!runtime || runtime.session.id !== id) return { ok: false, error: tr('当前会话没有正在采集。') };
    if (runtime.stopPromise) return runtime.stopPromise;
    runtime.stopAt=monotonic();
    runtime.stopping = true; runtime.startToken.cancelled = true; clearTimer(runtime.timer);
    runtime.stopPromise = (async () => {
      await runtime.launched;
      runtime.session.status = 'stopping';
      try { await notify(runtime); } catch (error) { warning(runtime, error.message); }
      await runtime.sampling?.catch(error => warning(runtime, error.message));
      if(runtime.session.selection.performance&&!runtime.session.files.some(item=>item.name==='performance.jsonl'&&item.bytes))
        warning(runtime,tr('缺少证据：{0}。',{0:tr('性能采样')}));
      try { await sample(runtime, false, true); } catch (error) { warning(runtime, error.message); }
      await closeLog(runtime);
      if(runtime.timeline){
        const info=await runtime.timeline.end();
        if(info.bytes)file(runtime,'device-timeline.jsonl',tr('日志时间线'),info);
        if(info.truncated)warning(runtime,tr('日志时间线不完整，请以设备原始日志为准。'));
      }
      if (runtime.recordingId) {
        try {
          const result = await recording.stopOwned({ id: runtime.recordingId });
          if (!result.success) throw new Error(result.error || tr('录屏尚未保存，请在设备录屏记录中恢复。'));
          const extension = path.extname(result.path).toLowerCase();
          if (!['.mp4', '.webm'].includes(extension)) throw new Error(tr('不支持的媒体文件类型'));
          const videoName = 'video' + extension;
          const target = await store.filePath(id, videoName);
          if (result.path !== target) await fs.copyFile(result.path, target, require('node:fs').constants.COPYFILE_EXCL);
          file(runtime, videoName, tr('复现视频'), { bytes: (await fs.stat(target)).size });
          runtime.session.videoDurationMs = result.session?.durationMs || 0;
        } catch (error) { warning(runtime, error.message); }
      }
      runtime.session.endedAt = now();
      runtime.session.status = runtime.session.warnings.length || runtime.session.files.some(item => item.truncated) ? 'partial' : 'completed';
      try { await notify(runtime); }
      catch (error) {
        runtime.session.status = 'partial'; warning(runtime, error.message); runtime.session.unsaved = true;
        unsaved.set(id, visible(runtime.session)); publish(runtime.session);
        return { ok: false, error: clean(error.message, 1000), session: visible(runtime.session) };
      }
      return { ok: true, session: visible(runtime.session) };
    })().finally(() => { if (active === runtime) active = null; });
    return runtime.stopPromise;
  }
  async function list() {
    await initialize();
    let result;
    try { result = await store.list(); } catch (error) { if (!unsaved.size) throw error; result = { sessions: [], unreadable: 1 }; }
    return { ok: true, ...result, sessions: [...unsaved.values()].map(visible).concat(result.sessions.filter(item => !unsaved.has(item.id))), activeId: active?.session.id || '' };
  }
  async function load(id) { await initialize(); return unsaved.has(id) ? visible(unsaved.get(id)) : store.load(id); }
  async function retrySave({ id } = {}) {
    const record = unsaved.get(id);
    if (!record) return { ok: false, error: tr('没有待重试保存的复现记录。') };
    const session = visible(record); delete session.unsaved;
    try { await store.save(session); unsaved.delete(id); publish(session); return { ok: true, session }; }
    catch (error) { return { ok: false, error: clean(error.message, 1000), session: visible(record) }; }
  }
  async function saveAutomatic(clip) {
    await initialize();
    const trigger = { crash: tr('检测到应用崩溃'), anr: tr('检测到应用无响应'), performance: tr('检测到持续性能异常') }[clip.kind];
    const messages = {
      before: tr('异常前监测时间不足 30 秒，已保存实际可用的前置数据。'),
      after: tr('异常后采集不足 15 秒，已保存实际可用的数据。'),
      connection: tr('设备日志连接中断，未自动重连。'),
      'log-limit': tr('日志达到留证上限，部分记录未保留。'),
      performance: tr('部分性能数据未能采集，不据此判断设备正常。'),
    };
    const session = { schemaVersion: 1, id: randomUUID(), title: `${tr('自动留证')} · ${clip.title}`.slice(0, 100), deviceId: clip.deviceId,
      status: 'stopping', selection: { video: false, logs: true, performance: true, serial: [], ssh: [] }, startedAt: clip.startedAt,
      endedAt: clip.endedAt, durationLimitMs: 45000, clockBasis: 'host-monotonic', files: [], automatic: true,
      markers: [{ ...clip.marker, note: trigger }], warnings: clip.warnings.map(code => messages[code]).filter(Boolean) };
    await store.create(session);
    const clock = item => ({ at: item.at, offsetMs: item.mono - clip.originMono });
    for (const [name, label, records] of [
      ['device-timeline.jsonl', tr('设备日志'), clip.logs.map(item => ({ ...clock(item), sourceTime: 'host-receipt', text: item.text }))],
      ['performance.jsonl', tr('性能采样'), clip.performance.map(item => ({ ...clock(item), sourceTime: 'host-sample', snapshot: item.snapshot }))],
    ]) {
      if (!records.length) { session.warnings.push(tr('缺少证据：{0}。', { 0: label })); continue; }
      try {
        const result = await store.writeAutomaticEvidence(session.id, name, records, 2 * 1024 * 1024);
        if (result.bytes) session.files.push({ name, label, ...result });
        if (result.truncated) session.warnings.push(tr('部分来源达到采集上限，已保留已有内容并标记不完整。'));
      } catch { session.warnings.push(tr('证据写入失败：{0}。请检查本机存储。', { 0: label })); }
    }
    session.status = session.warnings.length ? 'partial' : 'completed';
    try { await store.save(session); publish(session); return visible(session); }
    catch (error) {
      session.status = 'partial'; session.unsaved = true; session.warnings.push(clean(error.message, 1000));
      unsaved.set(session.id, visible(session)); publish(session);
      throw error;
    }
  }
  async function stopCurrent() {
    const pending = pendingStart;
    if (pending) pending.cancelled = true;
    let result = active ? await stop({ id: active.session.id }) : { ok: true };
    await pending?.done;
    for (const id of unsaved.keys()) { const saved = await retrySave({ id }); if (!saved.ok) result = saved; }
    if (!unsaved.size && result?.session?.unsaved) result = { ok: true, session: await load(result.session.id) };
    return result;
  }
  async function cleanup() { closed = true; return stopCurrent(); }
  return { start, mark, stop, stopCurrent, list, load, retrySave, saveAutomatic, cleanup, store, hasActive: () => Boolean(active || starting), hasUnpersisted: () => unsaved.size > 0,
    onChange: callback => { listeners.add(callback); return () => listeners.delete(callback); } };
}
module.exports = { createReproductionService, normalizeSelection };
