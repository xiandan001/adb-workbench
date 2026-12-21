const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomicWriteAsync } = require('./ai-workspace-store-async.cjs');
const { normalizeConfig } = require('./serial-policy.cjs');
const { normalizeEndpoint } = require('./ip-control-history.cjs');
const { tr } = require('./localization.cjs');
const { parseTemplate, mappingIssues } = require('../station-template.js');

const MAX_BYTES = 64 * 1024, MAX_STATIONS = 20;
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const VID_PID = /^[a-f0-9]{4}$/i;
const string = (value, limit) => typeof value === 'string' && value.length <= limit && !/[\u0000-\u001f\u007f]/.test(value);
const exact = (value, keys) => value && typeof value === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(value)) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const invalid = () => new Error(tr('测试工位配置无效，原配置未更改。'));
const samePort = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const sameConfig = (a, b) => Boolean(a && b && ['baudRate', 'dataBits', 'stopBits', 'parity', 'flowControl'].every(key => a[key] === b[key]));

function portIdentity(port) {
  if (!string(port?.serialNumber, 160) || !port.serialNumber.trim() || !VID_PID.test(port.vendorId || '') || !VID_PID.test(port.productId || '')) return '';
  return `${port.vendorId.toLowerCase()}:${port.productId.toLowerCase()}:${port.serialNumber}`;
}

function normalizeTargets(value, saved) {
  const { name, deviceId } = value;
  if (!string(name, 80) || !name.trim() || !string(deviceId, 300) || /\s/u.test(deviceId) || deviceId==='hdc:') throw invalid();
  let serial = null, ip = null;
  if (value.serial !== null) {
    const fields = saved ? ['path', 'config', 'identity'] : ['path', 'config'];
    if (!exact(value.serial, fields) || !string(value.serial.path, 512) || !value.serial.path || value.serial.path.trim() !== value.serial.path) throw invalid();
    serial = { path: value.serial.path, config: normalizeConfig(value.serial.config) };
    if (saved) {
      if (!string(value.serial.identity, 170) || value.serial.identity && !/^[a-f0-9]{4}:[a-f0-9]{4}:.+$/u.test(value.serial.identity)) throw invalid();
      serial.identity = value.serial.identity;
    }
  }
  if (value.ip !== null && !(ip = normalizeEndpoint(value.ip))) throw invalid();
  if (!deviceId && !serial && !ip) throw invalid();
  const result={ name: name.trim(), deviceId, serial, ip };
  if (value.captureId) {
    if (typeof value.captureId!=='string' || !/^[\p{L}\p{N}_.-]{1,64}$/u.test(value.captureId)) throw invalid();
    result.captureId=value.captureId;
  }
  if (value.board) {
    if (!exact(value.board,['digest','suffix']) || !string(value.board.digest,64) || !/^[a-f0-9]{64}$/.test(value.board.digest) ||
        !string(value.board.suffix,3) || !/^[A-Z0-9._-]{3}$/.test(value.board.suffix) || !value.template) throw invalid();
    result.board={digest:value.board.digest,suffix:value.board.suffix};
  }
  if (Object.hasOwn(value,'template')) {
    try { result.template=parseTemplate(JSON.stringify(value.template)); } catch { throw invalid(); }
    if (mappingIssues(result.template,result).length) throw invalid();
  }
  return result;
}

function normalizeSaved(value) {
  if (!exact(value, ['id', 'revision', 'name', 'deviceId', 'serial', 'ip', ...(value?.captureId ? ['captureId'] : []), ...(value?.template ? ['template'] : []), ...(value?.board ? ['board'] : [])]) || typeof value.id !== 'string' || !ID.test(value.id) ||
      !Number.isSafeInteger(value.revision) || value.revision < 1) throw invalid();
  return { id: value.id, revision: value.revision, ...normalizeTargets(value, true) };
}

function createStationStore({ directory, io = fs, persist = atomicWriteAsync, uuid = randomUUID, listPorts = () => require('./serial.cjs').listProtocolPorts() }) {
  const root = path.resolve(directory), file = path.join(root, 'test-stations.json');
  let queue = Promise.resolve();
  async function read() {
    let stat;
    try { stat = await io.lstat(file); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw invalid();
    const handle = await io.open(file, 'r');
    try {
      const actual = await handle.stat();
      if (!actual.isFile() || actual.dev !== stat.dev || actual.ino !== stat.ino || actual.size !== stat.size) throw invalid();
      const buffer = Buffer.alloc(stat.size);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== stat.size || (await handle.stat()).mtimeMs !== stat.mtimeMs) throw invalid();
      const value = JSON.parse(buffer.toString('utf8'));
      if (!exact(value, ['version', 'items']) || ![1,2].includes(value.version) || !Array.isArray(value.items) || value.items.length > MAX_STATIONS) throw invalid();
      const items = value.items.map(normalizeSaved);
      if (new Set(items.map(item => item.id)).size !== items.length) throw invalid();
      return items;
    } catch { throw invalid(); }
    finally { await handle.close(); }
  }
  function change(update) {
    const result = queue.catch(() => {}).then(async () => {
      const items = await update(await read());
      const version = items.some(item=>item.template) ? 2 : 1;
      const body = JSON.stringify({ version, items }) + '\n';
      if (items.length > MAX_STATIONS || Buffer.byteLength(body) > MAX_BYTES) throw invalid();
      await io.mkdir(root, { recursive: true });
      if (path.resolve(await io.realpath(root)) !== root) throw invalid();
      if (version===2) {
        try {
          const prior=await io.readFile(file,'utf8');
          if (JSON.parse(prior).version===1) await io.writeFile(file+'.v1.bak',prior,{flag:'wx',mode:0o600});
        } catch(error) { if(!['ENOENT','EEXIST'].includes(error.code)) throw error; }
      }
      await persist(file, body, { io });
      return items;
    });
    queue = result;
    return result;
  }
  function save(value) {
    return change(async items => {
      const editing = value && Object.hasOwn(value, 'id');
      const rebinding = value && Object.hasOwn(value, 'rebindSerial');
      if (!exact(value, ['name', 'deviceId', 'serial', 'ip', ...(value?.captureId ? ['captureId']:[]), ...(value?.template ? ['template']:[]), ...(value?.board ? ['board']:[]), ...(editing ? ['id', 'revision'] : []), ...(rebinding ? ['rebindSerial'] : [])]) ||
        editing && (typeof value.id !== 'string' || !ID.test(value.id)) || rebinding && value.rebindSerial !== true) throw invalid();
      const previous = editing ? items.find(item => item.id === value.id && item.revision === value.revision) : null;
      if (editing && !previous) throw new Error(tr('测试工位已变更，请刷新后重试。'));
      const next = normalizeTargets(value, false);
      if (next.serial) {
        if (previous?.serial && samePort(previous.serial.path, next.serial.path) && !rebinding) next.serial.identity = previous.serial.identity;
        else {
          const ports = await listPorts(), selected = ports.find(port => samePort(port.path, next.serial.path));
          if (!selected) throw new Error(tr('所选串口未发现，请刷新后重新绑定。'));
          next.serial.path = selected.path;
          next.serial.identity = portIdentity(selected);
        }
      }
      const item = normalizeSaved({ ...next, id: previous?.id || uuid(), revision: (previous?.revision || 0) + 1 });
      return [item, ...items.filter(old => old.id !== item.id)];
    });
  }
  return { list: read, save, remove: id => change(items => {
    if (typeof id !== 'string' || !ID.test(id) || !items.some(item => item.id === id)) throw invalid();
    return items.filter(item => item.id !== id);
  }) };
}

function inspectStationTargets({ station, needsDevice, deviceIds, needsSerial, serial, ports, confirmation }) {
  const issues = [];
  const issue = code => { issues.push({ code, section: 'station' }); };
  const targets = { device: { expected: station.deviceId, actual: deviceIds, required: needsDevice }, serial: null, ip: station.ip };
  if (needsDevice && (!station.deviceId || deviceIds.length !== 1 || deviceIds[0] !== station.deviceId)) issue('TASK_STATION_DEVICE');
  const expected = station.serial;
  if (needsSerial) {
    const selected = ports.find(port => samePort(port.path, serial?.path));
    const identity = portIdentity(selected);
    const candidates = expected?.identity ? ports.filter(port => portIdentity(port) === expected.identity) : [];
    targets.serial = { expected: expected?.path || '', actual: serial?.path || '', sessionId: serial?.sessionId || '', candidate: candidates.length === 1 ? candidates[0].path : '',
      expectedConfig: expected?.config || null, actualConfig: serial?.config || null };
    if (!expected || serial?.status !== 'connected' || !samePort(expected.path, serial?.path) || !selected) issue('TASK_STATION_SERIAL_PORT');
    else if (expected.identity && identity && expected.identity !== identity) issue('TASK_STATION_SERIAL_IDENTITY');
    else if (!sameConfig(expected.config, serial?.config)) issue('TASK_STATION_SERIAL_CONFIG');
    else if ((!identity || candidates.length !== 1) && (!serial.sessionId || confirmation !== serial.sessionId)) issue('TASK_STATION_SERIAL_CONFIRM');
    return { issues, targets, signature: [serial?.sessionId || '', selected?.path || '', identity, serial?.config || null] };
  }
  return { issues, targets, signature: null };
}

function projectIpStatus({ status, phase = status, mode, host, port, labels, peerHost, peerPort } = {}) {
  const state = mode === 'udp' && ['ready', 'connected'].includes(phase) ? 'bound' : ['connected', 'listening', 'connecting', 'error'].includes(phase) ? phase : 'idle';
  const [endpoint = host ? `${host}:${port}` : '', peer = peerHost ? `${peerHost}:${peerPort}` : ''] = labels || [];
  return { state, mode, endpoint, peer };
}

let store;
function getStationStore() {
  return store ||= createStationStore({ directory: require('electron').app.getPath('userData') });
}

function registerTestStations(ipcMain, context, injected) {
  for (const method of ['list', 'save', 'remove']) ipcMain.handle(`workbench:test-stations:${method}`, async (event, payload) => {
    const main = context.getMainWindow();
    if (!main || main.isDestroyed() || event.sender !== main.webContents || !event.senderFrame || event.senderFrame !== main.webContents.mainFrame) {
      return { ok: false, error: tr('只允许在应用窗口管理工作集。') };
    }
    try {
      const stationStore = injected || getStationStore();
      if (method === 'remove' && !exact(payload, ['id'])) throw invalid();
      const items = await stationStore[method](method === 'remove' ? payload.id : payload);
      return { ok: true, items, ipStatus: projectIpStatus(require('./ip-control-ipc.cjs').readStationConnectionStatus() || {}) };
    } catch (error) { return { ok: false, error: error.message }; }
  });
}

module.exports = { createStationStore, inspectStationTargets, projectIpStatus, getStationStore, registerTestStations };
