const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { tr } = require('./localization.cjs');
const { createReproductionService } = require('./reproduction-session.cjs');
const { createAutoReproduction } = require('./reproduction-auto.cjs');
const { openAutomaticLogs } = require('./reproduction-auto-logs.cjs');
const { createSourceSnapshots, listSources } = require('./reproduction-sources.cjs');
const activity = require('./workbench-activity.cjs');
const { readMarkerNeighborhood } = require('./reproduction-neighborhood.cjs');

let singleton, automatic, flight;
function getFlight() {
  return flight ||= require('./flight-service.cjs').recorder({
    root:path.join(require('electron').app.getPath('userData'),'flight-recorder'),
    verify:async id=>{
      const ref=require('./device-registry.cjs').resolveDeviceRef(id);
      await verifyDevice(id,ref);
      return assertAutomaticDevice(id,ref);
    },
    check:assertAutomaticDevice,logs:openAutomaticLogs,
    stations:()=>require('./test-stations.cjs').getStationStore().list(),activity,
    metrics:id=>require('./performance-monitor.cjs').collectSnapshot(id,false,{timeoutMs:12000,includeFps:false}),
    adb:(args,options)=>require('./adb-runtime.cjs').runAdb(args,options),
    subscribe:sink=>require('./task-center.cjs').setFlightSink(sink),
  });
}
const isVideoEvidence = file => /^video\.(?:mp4|webm)$/.test(file.name);
async function verifyDevice(deviceId, deviceRef) {
  if (require('./device-platform.cjs').isHarmonyDevice(deviceId)) {
    require('./device-registry.cjs').resolveDeviceRef(deviceId);
    const result = await require('./hdc-runtime.cjs').runHdc(deviceId, ['shell', 'echo', 'AWB_READY'], { deviceRef, timeoutMs: 5000, maxBuffer: 1024 });
    if (result.ok && String(result.stdout).trim() === 'AWB_READY') return;
  } else {
    const result = await require('./adb-runtime.cjs').runAdb(['-s', deviceId, 'get-state'], { deviceRef, timeoutMs: 5000, maxBuffer: 1024 });
    if (result.ok && String(result.stdout).trim() === 'device') return;
  }
  throw new Error(tr('所选设备已离线，未切换到其他设备。'));
}

function assertAutomaticDevice(deviceId, pinned) {
  try {
    const current = require('./device-registry.cjs').resolveDeviceRef(deviceId);
    if (current.generation === pinned.generation && current.transport === pinned.transport && current.targetKey === pinned.targetKey) return current;
  } catch { /* A missing or unconfirmed connection is never silently replaced. */ }
  throw Object.assign(new Error(tr('设备连接已变化，请重新开始采样。')), { code: 'AUTO_CAPTURE_CONNECTION' });
}

function getAutomatic() {
  if (automatic) return automatic;
  let activityId;
  automatic = createAutoReproduction({
    verifyDevice: async deviceId => {
      const ref = require('./device-registry.cjs').resolveDeviceRef(deviceId);
      await verifyDevice(deviceId, ref);
      return assertAutomaticDevice(deviceId, ref);
    },
    openLogs: openAutomaticLogs,
    samplePerformance: async (deviceId, pinned) => {
      assertAutomaticDevice(deviceId, pinned);
      const snapshot = await require('./performance-monitor.cjs').collectSnapshot(deviceId, false, { timeoutMs: 12000, includeFps: false });
      assertAutomaticDevice(deviceId, pinned);
      return snapshot;
    },
    saveClip: clip => getService().saveAutomatic(clip),
    publish: state => {
      require('./app-context.cjs').broadcastToAllWindows('reproduction:update', { auto: state });
      if (!activityId && state.phase === 'starting') {
        activityId = activity.begin({ id: `reproduction-auto:${randomUUID()}`, kind: 'reproduction', title: tr('自动留证'),
          deviceId: state.deviceId, target: { page: 'reproduction', deviceId: state.deviceId }, cancel: () => automatic.stop() });
      }
      if (!activityId) return;
      if (state.phase === 'idle') {
        activity.finish(activityId, { status: state.error ? 'failed' : 'completed', stage: tr('自动留证已停止'), detail: state.error || '' });
        activityId = null;
      } else {
        const stage = { starting: tr('正在准备'), monitoring: tr('等待异常'), capturing: tr('正在采集异常后证据'), saving: tr('正在保存'), stopping: tr('正在保存') }[state.phase];
        activity.update(activityId, { stage });
      }
    },
  });
  return automatic;
}

function getService() {
  if (singleton) return singleton;
  const { app } = require('electron');
  const sources = { serial: require('./serial.cjs'), ssh: require('./ssh.cjs') };
  const activities = new Map();
  singleton = createReproductionService({ directory: path.join(app.getPath('userData'), 'reproduction-sessions'),
    recording: require('./screen-recording.cjs'), startLog: args => require('./recording-log.cjs').startRecordingLog(args),
    backgroundFirstSample: true,
    samplePerformance: async (deviceId, deviceRef, captureId) => require('./performance-monitor.cjs').collectSnapshot(deviceId, false, { deviceRef, captureId, timeoutMs: 12000 }),
    sourceSnapshots: createSourceSnapshots(sources),
    currentTarget: require('./reproduction-target.cjs').currentTarget,
    readAppVersion: require('./reproduction-target.cjs').readAppVersion,
    verifyDevice: async (id, binding, packageName) => {
      const target = require('./reproduction-target.cjs');
      const ref = target.currentTarget(id, binding);
      await verifyDevice(id, ref);
      return target.bindTarget(id, ref, packageName);
    },
    broadcast: payload => require('./app-context.cjs').broadcastToAllWindows('reproduction:update', payload) });
  singleton.onChange(session => {
    const terminal = ['completed', 'partial', 'interrupted'].includes(session.status);
    if (!activities.has(session.id)) {
      const id = activity.begin({ id: `reproduction:${session.id}`, kind: 'reproduction', title: session.title, deviceId: session.deviceId,
        target: { page: 'reproduction', id: session.id, deviceId: session.deviceId }, cancel: () => singleton.stop({ id: session.id }) });
      activities.set(session.id, id);
    }
    const id = activities.get(session.id);
    const stage = { starting: tr('正在准备复现采集'), recording: tr('正在采集复现证据'), stopping: tr('正在停止并保存证据'), completed: tr('复现采集已完成'), partial: tr('复现采集部分完成'), interrupted: tr('复现采集已中断') }[session.status];
    activity.update(id, { stage });
    if (terminal) activity.finish(id, { status: session.status === 'completed' ? 'completed' : 'failed', stage, detail: session.warnings.join('\n') });
  });
  return singleton;
}

async function openSession({ id } = {}) {
  const service = getService(), session = await service.load(id);
  let videoUrl = '';
  const video = session.files.find(isVideoEvidence);
  if (video) {
    try { videoUrl = pathToFileURL(await service.store.filePath(id, video.name, true)).href; } catch { /* A missing video does not hide the remaining evidence. */ }
  }
  return { ok: true, session, videoUrl };
}
async function analyzeSession(args = {}) {
  const input = await require('./reproduction-analysis.cjs').analysisInput(getService(), args);
  return { ok:true, ...await require('./ai-analysis-handoff.cjs').createInternal(input) };
}

async function exportSession({ id } = {}) {
  const { dialog } = require('electron'), owner = require('./app-context.cjs').getMainWindow();
  const service = getService(), session = await service.load(id);
  if (['starting', 'recording', 'stopping'].includes(session.status)) throw new Error(tr('请先结束采集，再导出证据包。'));
  if (session.unsaved) throw new Error(tr('请先重试保存会话状态，再分析或导出。'));
  const selection = await dialog.showSaveDialog(owner, { title: tr('导出复现证据包'), defaultPath: `reproduction-${id}.zip`, filters: [{ name: 'ZIP', extensions: ['zip'] }] });
  if (selection.canceled || !selection.filePath) return { ok: true, cancelled: true };
  const destination = path.resolve(selection.filePath), sessionDirectory = await service.store.checkedDirectory(id);
  const { isWithin, exportArtifact } = require('./artifact-export.cjs');
  const targetStat = await fs.lstat(destination).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (targetStat && (!targetStat.isFile() || targetStat.isSymbolicLink() || targetStat.nlink > 1)) throw new Error(tr('请选择普通文件作为导出目标。'));
  const realDestination = path.join(await fs.realpath(path.dirname(destination)), path.basename(destination));
  if (isWithin(service.store.root, realDestination)) throw new Error(tr('请将证据包保存在复现记录目录之外。'));
  const stagedDestination = path.join(path.dirname(realDestination), `.reproduction-${randomUUID()}.zip`);
  // Export through an owned staging directory containing only manifest-declared files.
  const idActivity = activity.begin({ id: `reproduction-export:${randomUUID()}`, kind: 'export', title: tr('导出复现证据包'), target: { page: 'reproduction', id } });
  let temporary;
  try {
    temporary = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'awb-reproduction-export-'));
    const names = ['manifest.json', ...session.files.map(file => file.name)];
    for (const name of names) await fs.copyFile(await service.store.filePath(id, name, true), path.join(temporary, name));
    const result = await exportArtifact({ type: 'reproduction', title: session.title, deviceId: session.deviceId, rootPath: temporary, deletePath: temporary }, stagedDestination);
    await fs.rename(stagedDestination, realDestination);
    activity.finish(idActivity); return { ok: true, ...result, path: destination, source: sessionDirectory };
  } catch (error) { activity.finish(idActivity, { status: 'failed', detail: error.message }); throw error; }
  finally {
    await fs.unlink(stagedDestination).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (temporary && path.dirname(temporary) === path.resolve(require('node:os').tmpdir()) && path.basename(temporary).startsWith('awb-reproduction-export-')) await fs.rm(temporary, { recursive: true, force: true });
  }
}

function register(ipcMain) {
  // Restore metadata only. Never reconnect sources or resume capture after restart.
  void getService().list().catch(() => {});
  const operations = {
    review:args=>require('./reproduction-insights.cjs').review(getService(),args?.id),
    flightState:()=>getFlight().state(),
    flightStart:args=>getService().hasActive()||getAutomatic().hasActive()?{ok:false,error:tr('请先停止自动留证，再开始手动复现采集。')}:getFlight().start(args),
    flightStop:()=>getFlight().stop(),
    flightDisplay:args=>getFlight().display(args),
    flightRead:async args=>({ok:true,...require('./unified-playback.cjs').playback(await getFlight().read(args?.id))}),
    flightExport:args=>require('./unified-playback.cjs').exportFlight(getFlight(),args.id),
    list: () => getService().list(), sources: () => ({ ok: true, ...listSources({ serial: require('./serial.cjs'), ssh: require('./ssh.cjs') }) }),
    start: args => flight?.hasActive() || getAutomatic().hasActive() ? { ok: false, error: tr('请先停止自动留证，再开始手动复现采集。') } : getService().start(args),
    mark: args => getService().mark(args), stop: args => getService().stop(args), retrySave: args => getService().retrySave(args), open: openSession,
    autoState: () => ({ ok: true, auto: getAutomatic().state() }),
    autoStart: args => flight?.hasActive() || getService().hasActive() ? { ok: false, error: tr('请先结束手动复现采集，再开启自动留证。') } : getAutomatic().start(args),
    autoStop: () => getAutomatic().stop(),
    read: async args => {
      const session = await getService().load(args?.id);
      if (args?.markerId) return { ok: true, neighborhood: await readMarkerNeighborhood(getService().store, session, args.markerId) };
      if (args?.playbackOffset!==undefined) return require('./reproduction-clock.cjs').playbackChunk(
        getService().store,session,args.name,args.playbackOffset);
      if (args?.videoMs!==undefined) return {ok:true,neighborhood:await require('./workbench-resources.cjs')
        .schedule('live',()=>readMarkerNeighborhood(getService().store,session,null,args.videoMs),{key:'playback',source:'replay'})};
      if (!session.files.some(file => file.name === args?.name) || isVideoEvidence({ name: args.name })) throw new Error(tr('该证据文件不属于所选复现会话。'));
      return { ok: true, ...await getService().store.readTail(args.id, args.name, 64 * 1024) };
    }, analyze: analyzeSession, export: exportSession,
  };
  for (const [name, operation] of Object.entries(operations)) ipcMain.handle(`reproduction:${name}`, async (event, args) => {
    const owner = require('./app-context.cjs').getMainWindow();
    if (!owner || owner.isDestroyed() || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) return { ok: false, error: tr('仅允许在应用主窗口管理复现会话。') };
    try { return await operation(args); } catch (error) { return { ok: false, error: String(error.message || tr('复现会话操作未完成。')).slice(0, 2000) }; }
  });
}
async function confirmQuit(ask) {
  if (!singleton?.hasActive() && !singleton?.hasUnpersisted() && !automatic?.hasActive() && !flight?.hasActive()) return true;
  const answer = await ask({ type: 'question', title: tr('结束复现采集后退出？'), message: tr('将停止本次复现所拥有的采集并保存已有证据，不会断开其他会话。'),
    buttons: [tr('返回应用'), tr('结束采集并退出')], defaultId: 0, cancelId: 0 });
  if (answer.response !== 1) return false;
  await flight?.stop();
  const stopped = await automatic?.stop();
  if (stopped?.ok === false && !singleton?.hasUnpersisted()) throw new Error(stopped.error);
  const result = await singleton.stopCurrent();
  if (!result.ok) throw new Error(result.error);
  return true;
}
module.exports = { register, getService, openSession, analyzeSession, exportSession, confirmQuit,
  hasActive: () => singleton?.hasActive() || singleton?.hasUnpersisted() || automatic?.hasActive() || flight?.hasActive() || false,
  cleanup: async () => { await require('./reproduction-insights.cjs').shutdown(); await flight?.stop(); await automatic?.cleanup(); return singleton?.cleanup(); } };
