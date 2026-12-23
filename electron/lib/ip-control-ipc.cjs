const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
let analysisSource;
function readAnalysisSnapshot(sessionId) { return analysisSource?.()?.snapshotForAnalysis(sessionId) ?? null; }
function isAnalysisSessionCurrent(sessionId) { return !!sessionId && analysisSource?.()?.currentSessionId() === sessionId; }
function readStationConnectionStatus() { return analysisSource?.()?.connectionStatus() ?? null; }
function readProtocolPanel(limit,id) { return analysisSource?.()?.readProtocolPanel(limit,id) ?? null; }
function protocolTaskTarget() { return analysisSource?.()?.taskTarget() ?? null; }
function reserveProtocolTask(target, commands) {
  const service = analysisSource?.();
  if (!service) throw require('./task-ip-control.cjs').changed();
  return service.reserveTask(target, commands);
}

// The current main-window document owns the sockets. The empty id is
// reserved for task execution, the station inspector and legacy callers.
function registerIpControl(ipc, { getOwner, appRoot, isDev, createService, history, chooseRecordFile, writeRecordFile }) {
  const { validChannelId, MAX_CHANNELS } = require('./serial-channels.cjs');
  const page = pathToFileURL(resolve(appRoot, 'dist/index.html')).href;
  const channels = new Map();
  let active, disposed = false, historyRevision = 0, historyError = '';
  async function changeHistory(operation) {
    try {
      const result = await operation();
      historyError = result.ok ? '' : result.code;
      return result;
    } catch {
      historyError = 'HISTORY_UNAVAILABLE';
      return { ok: false, code: historyError };
    } finally { historyRevision++; }
  }
  function release() {
    const old = active;
    active = undefined;
    if (!old) return;
    old.contents.off('did-start-navigation', old.navigate);
    old.contents.off('render-process-gone', release);
    old.contents.off('destroyed', release);
    for (const channel of channels.values()) channel.service.dispose();
    channels.clear();
  }
  function trusted(frame) {
    try {
      const url = new URL(frame.url);
      url.hash = '';
      return url.href === page || (isDev && url.href === 'http://localhost:5173/');
    } catch { return false; }
  }
  const denied = () => ({ ok: false, code: 'NOT_AUTHORIZED' });
  const ownedService = (id = '') => {
    const owner = getOwner();
    if (!active || disposed || !owner || owner.isDestroyed() || owner.webContents !== active.contents ||
      active.contents.isDestroyed() || active.frame !== active.contents.mainFrame || !trusted(active.frame)) return null;
    return channels.get(id)?.service || null;
  };
  analysisSource = ownedService;
  async function saveRecords(current, owner, scope) {
    if (current.saving) return { ok: false, code: 'SAVE_BUSY' };
    current.saving = true;
    try {
      const frozen = current.service.snapshotForExport(scope);
      if (!frozen.ok) return frozen;
      const chosen = await chooseRecordFile(owner, frozen.snapshot.mode);
      if (chosen.canceled || !chosen.filePath) return { ok: true, cancelled: true };
      const isCurrent = () => ownedService(current.id) === current.service && current.service.isRecordScopeCurrent(scope);
      if (!isCurrent()) return { ok: false, code: 'STALE_RECORDS' };
      await writeRecordFile(chosen.filePath, frozen.snapshot, { isCurrent });
      return { ok: true };
    } catch (error) {
      return { ok: false, code: error.code === 'STALE_RECORDS' ? 'STALE_RECORDS' : 'SAVE_FAILED' };
    } finally { current.saving = false; }
  }
  function createChannel(id) {
    const entry = { id };
    function publish(type, ...payload) {
      const owner = getOwner();
      if (channels.get(id) !== entry || !active || !owner || owner !== active.owner || owner.isDestroyed() ||
          !owner.isVisible() || owner.isMinimized() || active.contents.isDestroyed() || active.contents.mainFrame !== active.frame) return;
      if (id) active.contents.send('serial:channel-event',id,type,...payload);
      else active.contents.send(type,...payload);
    }
    entry.service = createService({
      onViewChange() {
        if (!entry.wakeOnChange) return;
        entry.wakeOnChange = false;
        try { publish('ip-control:view-changed'); }
        catch { /* Disappearing view; leave the socket alone. */ }
      },
      onStatusChange(status) {
        if (entry.subscribed) publish('ip-control:connection-status',status);
      },
      onSuccessfulEndpoint: endpoint => changeHistory(() => history.record(endpoint)),
    });
    channels.set(id,entry);
    return entry;
  }
  async function handle(event, action, args, id = '') {
    const owner = getOwner(), contents = owner?.webContents, frame = event.senderFrame;
    if (disposed || !owner || owner.isDestroyed() || !contents || contents.isDestroyed() ||
        contents !== event.sender || !frame || contents.mainFrame !== frame || !trusted(frame)) return denied();
    if (active?.frame !== frame || active.contents !== contents) {
      release();
      const navigate = details => { if (details.isMainFrame && !details.isSameDocument) release(); };
      active = { contents, frame, owner, navigate };
      contents.on('did-start-navigation', navigate);
      contents.once('render-process-gone', release);
      contents.once('destroyed', release);
    }
    if (action === 'close') {
      const entry = channels.get(id);
      channels.delete(id);
      entry?.service.dispose();
      return {ok:true};
    }
    if (action === 'save-records' || action === 'clear-records') {
      if (!args || Object.keys(args).length !== 2 || typeof args.sessionId !== 'string' || !args.sessionId ||
        !Number.isSafeInteger(args.recordEpoch) || args.recordEpoch < 0) return { ok: false, code: 'INVALID_SCOPE' };
      if (!ownedService(id)) return { ok:false, code:'STALE_SESSION' };
    }
    if (id && !channels.has(id)) {
      if (!['read','connect','connection-status-subscribe'].includes(action)) return {ok:false,code:'STALE_SESSION'};
      const count = channels.size - Number(channels.has(''));
      if (count >= MAX_CHANNELS) return {ok:false,code:'CONNECT_BUSY'};
    }
    const current = channels.get(id) || createChannel(id);
    let result;
    if (action === 'save-records') result = await saveRecords(current, owner, args);
    else if (action === 'clear-records') result = current.service.clearRecords(args);
    else if (action === 'connection-status-subscribe') {
      if (typeof args?.active !== 'boolean') return { success: false };
      current.subscribed = args.active;
      result = { success: true, status: current.service.connectionStatus() };
    } else if (action === 'history') {
      result = await history.list();
      if (historyError && result.ok) result = { ...result, error: historyError };
    } else if (action === 'remove-history') result = await changeHistory(() => history.remove(args));
    else if (action === 'clear-history') result = await changeHistory(() => history.clear());
    else {
      if (action === 'read' && typeof args?.wakeOnChange === 'boolean') current.wakeOnChange = args.wakeOnChange;
      result = await current.service[action](args);
      if (action === 'read' && args?.wakeOnChange && result.ok && (result.entries?.length || result.transactions !== undefined)) current.wakeOnChange = false;
      if (action === 'read' && result.ok) result = { ...result, historyRevision };
    }
    return current === channels.get(id) ? result : denied();
  }
  const actions = ['read','connect','send','disconnect','connection-status-subscribe','save-records','clear-records'];
  for (const action of [...actions,'history','remove-history','clear-history']) {
    ipc.handle('ip-control:' + action,(event,args)=>handle(event,action,args));
  }
  ipc.handle('ip-control:extra', async (event, request) => {
    const {channelId,action,args} = request || {};
    if (!validChannelId(channelId) || !(actions.includes(action) || action === 'close')) return denied();
    return handle(event,action,args,channelId);
  });
  return () => { disposed = true; if (analysisSource === ownedService) analysisSource = undefined; release(); return history?.flush(); };
}
module.exports = { registerIpControl, readAnalysisSnapshot, isAnalysisSessionCurrent, readStationConnectionStatus, readProtocolPanel, protocolTaskTarget, reserveProtocolTask };
