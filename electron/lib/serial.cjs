const { tr } = require('./localization.cjs');
const path = require('node:path');
const { writeSerialSnapshot } = require('./serial-export.cjs');
const { serialStatusMetadata, serialConnectionStatus } = require('./connection-status.cjs');

const WORKSPACES = ['rs232', 'terminal'];
const taskError = (code, message) => Object.assign(new Error(message), { code });

function createSerialController({ workspaces, getOwner, saveSnapshot }) {
  let subscribed = false;
  let subscriber;
  let statusSubscribed = false;
  let statusSubscriber;
  let statusSignature = '';
  let statusStates = {};
  let saving = false;
  let migrationReserved = false;
  let driverMaintenance = false;
  const watched = new WeakSet();
  const authorize = (event, mainFrameOnly = false) => {
    const owner = getOwner();
    if (!owner || owner.isDestroyed() || event.sender !== owner.webContents) throw new Error(tr("请在主窗口操作串口"));
    if (mainFrameOnly && (!event.senderFrame || event.senderFrame !== owner.webContents.mainFrame)) throw new Error(tr("请在主窗口操作串口"));
  };
  function taskConnection(service, workspace) {
    if (workspace !== 'rs232') throw taskError('SERIAL_TASK_WORKSPACE', tr('任务串口必须使用 RS232 工作区。'));
    const connection = service.protocolTaskConnection?.();
    if (!connection || connection.busy !== false) throw taskError('SERIAL_TASK_BUSY', tr('RS232 正在处理其他发送或测试，请等待完成后重试。'));
    return connection;
  }
  const watch = sender => {
    if (watched.has(sender)) return;
    watched.add(sender);
    const clear = () => {
      if (subscriber === sender) subscribed = false;
      if (statusSubscriber === sender) { statusSubscribed = false; statusSignature = ''; }
    };
    sender.on('did-start-loading', clear);
    sender.on('render-process-gone', clear);
    sender.once('destroyed', clear);
  };
  function publishStatus(owner) {
    if (!statusSubscribed || !owner || owner.isDestroyed() || !owner.isVisible() || owner.isMinimized()
      || owner.webContents !== statusSubscriber || statusSubscriber.isDestroyed()) return;
    const status = serialConnectionStatus(statusStates);
    const signature = JSON.stringify(status);
    if (signature === statusSignature) return;
    try { statusSubscriber.send('serial:connection-status', status); statusSignature = signature; }
    catch { statusSubscribed = false; }
  }
  async function saveCurrent(workspace = 'rs232') {
    const service = workspaces.get(workspace);
    if (saving) throw new Error(tr("正在保存串口记录，请稍候"));
    saving = true;
    try {
      service.sealReceive();
      const snapshot = workspaces.snapshot(workspace);
      if (!snapshot.entries.length) throw new Error(tr("当前工作区暂无可保存的串口记录"));
      const result = await saveSnapshot(snapshot);
      if (result.success && !result.cancelled) service.markSaved(snapshot.revision);
      return result;
    } finally { saving = false; }
  }
  async function saveAll() {
    const states = workspaces.snapshots();
    const dirty = WORKSPACES.filter(workspace => states[workspace].unsaved && states[workspace].entries.length);
    const candidates = dirty.length ? dirty : WORKSPACES.filter(workspace => states[workspace].entries.length);
    for (const workspace of candidates) {
      const result = await saveCurrent(workspace);
      if (!result.success || result.cancelled) return result;
    }
    return { success: true };
  }
  function publish(delta) {
    const owner = getOwner();
    if (WORKSPACES.includes(delta?.workspace)) {
      statusStates[delta.workspace] = serialStatusMetadata({ ...statusStates[delta.workspace], ...delta });
      publishStatus(owner);
    }
    if (!WORKSPACES.includes(delta?.workspace) || !subscribed || !owner || owner.isDestroyed() || !owner.isVisible() || owner.isMinimized()
      || owner.webContents !== subscriber || subscriber.isDestroyed()) return;
    try { subscriber.send('serial:changed', delta); } catch { subscribed = false; }
  }
  function needsQuitConfirmation() { return workspaces.needsQuitConfirmation(); }
  function driverMaintenanceBlocked() {
    if (migrationReserved) return true;
    const states = workspaces.statusMetadata();
    return WORKSPACES.some(workspace => workspaces.get(workspace).hasActiveConnection() ||
      ['connecting', 'connected', 'disconnecting'].includes(states[workspace]?.status));
  }
  function reserveDriverMaintenance() {
    if (driverMaintenance || driverMaintenanceBlocked()) return null;
    driverMaintenance = true;
    return () => { driverMaintenance = false; };
  }
  function reserveForMigration() {
    if (driverMaintenance) throw new Error(tr('正在安装驱动…'));
    if (needsQuitConfirmation()) throw new Error(tr("请先断开 RS232 和串口终端，并分别保存或清空记录，再导入数据"));
    migrationReserved = true;
    return () => { migrationReserved = false; };
  }
  function register(ipcMain) {
    const handle = (channel, operation, { fixedWorkspace, compact = false, requireWorkspace = false, taskTargetGuard = false, mainFrameOnly = false } = {}) => ipcMain.handle(channel, async (event, args) => {
      let authorized = false;
      let workspace;
      try {
        authorize(event, mainFrameOnly || (taskTargetGuard && args?.taskTarget === true)); authorized = true;
        if (requireWorkspace && args?.workspace === undefined) throw new Error(tr("请明确选择要操作的串口工作区"));
        workspace = fixedWorkspace || (args?.workspace === undefined ? 'rs232' : args.workspace);
        if (!WORKSPACES.includes(workspace)) throw new Error(tr("串口工作区无效"));
        return { success: true, ...await operation(args, event, workspace) };
      }
      catch (error) { return { success: false, error: error.message, ...(error.code ? { code: error.code } : {}),
        ...(authorized && WORKSPACES.includes(workspace) && !compact ? { snapshot: workspaces.snapshot(workspace) } : {}) }; }
    });
    handle('serial:list', async () => ({ ports: await workspaces.get('rs232').listPorts() }));
    handle('serial:snapshot', (_args, _event, workspace) => ({ snapshot: workspaces.snapshot(workspace) }));
    handle('serial:subscribe', (args, event) => {
      if (typeof args?.active !== 'boolean') throw new Error(tr("串口订阅状态无效"));
      subscribed = args.active; subscriber = event.sender;
      watch(subscriber);
      return subscribed ? { snapshots: workspaces.snapshots() } : {};
    });
    handle('serial:connection-status-subscribe', (args, event) => {
      if (typeof args?.active !== 'boolean') throw new Error(tr('连接状态订阅参数无效'));
      statusSubscribed = args.active;
      statusSubscriber = event.sender;
      watch(statusSubscriber);
      if (args.active) statusStates = Object.fromEntries(Object.entries(workspaces.statusMetadata()).map(([workspace, value]) => [workspace, serialStatusMetadata(value)]));
      const status = serialConnectionStatus(statusStates);
      statusSignature = args.active ? JSON.stringify(status) : '';
      return { status };
    }, { compact: true });
    handle('serial:connect', async (args, _event, workspace) => {
      if (driverMaintenance) throw new Error(tr('正在安装驱动…'));
      if (migrationReserved) throw new Error(tr("数据导入已准备，请重启应用后再连接串口"));
      const service = workspaces.get(workspace);
      if (args?.taskTarget === true) {
        const connection = taskConnection(service, workspace);
        if (!['disconnected', 'error'].includes(connection.status) || service.hasActiveConnection()) {
          throw taskError('SERIAL_TASK_CONNECTED', tr("请先断开并释放该工作区的当前串口"));
        }
      }
      await service.connect(args);
      return { snapshot: workspaces.snapshot(workspace) };
    }, { requireWorkspace: true, taskTargetGuard: true });
    handle('serial:disconnect', async (args, _event, workspace) => {
      const service = workspaces.get(workspace);
      if (args?.taskTarget === true) {
        const connection = taskConnection(service, workspace);
        if (connection.status !== 'connected' || !connection.sessionId || args.expectedSessionId !== connection.sessionId || !service.hasActiveConnection()) {
          throw taskError('SERIAL_TASK_SESSION', tr('串口连接已变化，请刷新状态后重试。'));
        }
      }
      await service.disconnect(); return { snapshot: workspaces.snapshot(workspace) };
    }, { requireWorkspace: true, taskTargetGuard: true });
    handle('serial:send', async (args, _event, workspace) => {
      if (workspace !== 'rs232') throw new Error(tr("请在 RS232 调试工作区发送此类数据"));
      const { sessionId, revision } = await workspaces.get(workspace).send(args, { receiptOnly: true });
      return { receipt: { workspace, sessionId, revision } };
    }, { requireWorkspace: true, compact: true });
    handle('serial:self-check', async args => {
      if (migrationReserved) throw new Error(tr('数据导入已准备，请重启应用后再连接串口'));
      if (!args || Object.keys(args).some(k=>!['protocol','sessionId','detached','stationId','revision','confirmation'].includes(k))
        || typeof args.sessionId !== 'string' || !args.sessionId || args.sessionId.length > 64 ||
        args.protocol!==undefined && !['tcl','xbh','unknown','custom','loopback'].includes(args.protocol) ||
        args.detached!==undefined && (args.protocol!=='loopback' || args.detached!==true)) {
        throw new Error(tr('串口自检参数无效。'));
      }
      const service=workspaces.get('rs232');
      if (args.stationId) {
        const {getStationStore,inspectStationTargets}=require('./test-stations.cjs');
        const station=(await getStationStore().list()).find(s=>s.id===args.stationId && s.revision===args.revision);
        if(!station || args.protocol!==station.template?.protocol || station.template?.ruleVersion!==1) {
          throw new Error(tr('测试工位已变更，请刷新后重试。'));
        }
        const ports=await service.listPorts();
        const {issues}=inspectStationTargets({station,needsSerial:true,ports,serial:service.metadata(),confirmation:args.confirmation});
        if(issues.length) throw new Error(tr('串口与工位不一致'));
      }
      return { evidence: await service.protocolSelfCheck(args.sessionId, { protocol:args.protocol || 'unknown', detached:args.detached }) };
    }, { fixedWorkspace: 'rs232', compact: true, mainFrameOnly: true });
    handle('serial:terminal-read', args => workspaces.get('terminal').terminalRead(args), { fixedWorkspace: 'terminal', compact: true });
    handle('serial:terminal-write', args => workspaces.get('terminal').terminalWrite(args), { fixedWorkspace: 'terminal', compact: true });
    handle('serial:clear', (_args, _event, workspace) => {
      workspaces.get(workspace).clear(); return { snapshot: workspaces.snapshot(workspace) };
    }, { requireWorkspace: true });
    handle('serial:save', (_args, _event, workspace) => saveCurrent(workspace), { requireWorkspace: true });
  }
  return { register, publish, saveCurrent, saveAll, needsQuitConfirmation, reserveForMigration, driverMaintenanceBlocked, reserveDriverMaintenance };
}

let workspaces;
let controller;
function publish(delta) { controller?.publish(delta); }
function register(ipcMain, options = {}) {
  if (Object.hasOwn(options, 'service')) throw new Error(tr("串口工作区必须分别初始化，请使用 createService 或 workspaces"));
  const { app, dialog } = require('electron');
  const ctx = require('./app-context.cjs');
  const { createSerialService } = require('./serial-service.cjs');
  const { createSerialWorkspaces } = require('./serial-workspaces.cjs');
  // Each workspace owns its native handle and caches; enumeration never opens a port.
  workspaces = options.workspaces || createSerialWorkspaces({
    createService: options.createService || ((workspace, onChange) => createSerialService({
      listPorts: () => require('serialport').SerialPort.list(),
      createPort: config => new (require('serialport').SerialPort)(config),
      mergeReceive: workspace === 'rs232', terminalReplayBytes: workspace === 'terminal' ? 16 * 1024 * 1024 : 0, onChange
    })), onChange: publish
  });
  controller = createSerialController({ workspaces, getOwner: () => ctx.getMainWindow(),
    saveSnapshot: async snapshot => {
      const result = await dialog.showSaveDialog(ctx.getMainWindow(), {
        title: tr("保存当前串口记录"), defaultPath: path.join(app.getPath('downloads'), `serial-${snapshot.workspace}-${new Date().toISOString().replace(/[:.]/g, '-')}.log`),
        filters: [{ name: tr("串口记录"), extensions: ['log', 'txt'] }]
      });
      if (result.canceled || !result.filePath) return { success: true, cancelled: true };
      await writeSerialSnapshot(result.filePath, snapshot);
      return { success: true, path: result.filePath };
    }
  });
  controller.register(ipcMain);
}
function snapshot(workspace = 'rs232') { return workspaces?.snapshot(workspace) || { workspace, entries: [], status: 'disconnected', unsaved: false }; }
function snapshots() { return Object.fromEntries(WORKSPACES.map(workspace => [workspace, snapshot(workspace)])); }
function readProtocolPanel(limit, id) { return workspaces?.get('rs232')?.readProtocolPanel(limit,id) ?? null; }
function listProtocolPorts() { return workspaces?.get('rs232')?.listPorts() ?? Promise.resolve([]); }
function protocolDraftSnapshot(queries) {
  const service = workspaces?.get('rs232');
  return service ? { connection: { ...protocolTaskConnection(queries), config: service.metadata()?.config },
    inventory: service.cachedPortInventory?.() ?? null } : null;
}
function protocolTaskConnection(queryIds) {
  const service = workspaces?.get('rs232');
  const connection = service?.protocolTaskConnection?.(queryIds) || { status: 'disconnected', sessionId: '', path: '', busy: false };
  // A released session's ID remains available for old evidence, not as a live-handle indicator.
  return { ...connection, active: service?.hasActiveConnection() === true };
}
function reserveProtocolTask(sessionId, confirmedPlan) {
  const lease = workspaces?.get('rs232')?.reserveProtocolTask?.(sessionId, confirmedPlan);
  if (!lease) throw new Error(tr('串口连接已变化，未继续发送。'));
  return lease;
}
function needsQuitConfirmation() { return controller?.needsQuitConfirmation() || false; }
function reserveForMigration() { return controller?.reserveForMigration() || (() => {}); }
function driverMaintenanceBlocked() { return controller?.driverMaintenanceBlocked() ?? true; }
function reserveDriverMaintenance() { return controller?.reserveDriverMaintenance() ?? null; }
async function saveCurrent(workspace) { return controller?.saveCurrent(workspace); }
async function saveAll() { return controller?.saveAll(); }
async function cleanup() { await workspaces?.dispose(); }

module.exports = { createSerialController, register, publish, snapshot, snapshots, readProtocolPanel, listProtocolPorts, protocolTaskConnection, protocolDraftSnapshot, reserveProtocolTask,
  needsQuitConfirmation, reserveForMigration, driverMaintenanceBlocked, reserveDriverMaintenance, saveCurrent, saveAll, cleanup };
