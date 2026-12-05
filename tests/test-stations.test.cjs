const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createStationStore, inspectStationTargets, projectIpStatus, registerTestStations } = require('../electron/lib/test-stations.cjs');
const { inspectTaskRun, inspectStationReview } = require('../electron/lib/task-preflight.cjs');

const config = { baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' };
const port = { path: 'COM4', serialNumber: 'adapter-1', vendorId: '067B', productId: '23A3' };
const actual = { path: port.path, status: 'connected', sessionId: 's1', config };
const station = { id: '41000000-0000-4000-8000-000000000000', revision: 1, name: 'A', deviceId: 'Exact1', serial: { path: 'COM4', identity: '067b:23a3:adapter-1', config }, ip: null };
const evaluate = (overrides = {}) => inspectStationTargets({ station, needsDevice: true, deviceIds: ['Exact1'], needsSerial: true, serial: actual, ports: [port], ...overrides });

test('station store stays independent from legacy worksets and rejects stale or unsupported fields', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'veylo-station-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const legacy = path.join(root, 'workbench-worksets.json');
  await fs.writeFile(legacy, 'legacy unchanged');
  const store = createStationStore({ directory: root, listPorts: async () => [port] });
  assert.deepEqual(await store.list(), []);
  const payload = { name: 'A', deviceId: 'Exact1', serial: { path: 'COM4', config }, ip: { mode: 'udp', host: '127.0.0.1', port: 9000, localPort: 0 } };
  const [item] = await store.save(payload);
  assert.equal(item.serial.identity, station.serial.identity);
  assert.equal(item.ip.localPort, 0);
  assert.equal((await store.save({ ...payload, id: item.id, revision: 1 }))[0].revision, 2);
  await assert.rejects(store.save({ ...payload, id: item.id, revision: 1 }));
  await assert.rejects(store.save({ ...payload, password: 'not stored' }));
  assert.equal(await fs.readFile(legacy, 'utf8'), 'legacy unchanged');
});

test('station matches exact ADB id, confirmed COM identity, and full parameters', () => {
  assert.deepEqual(evaluate().issues, []);
  assert.equal(evaluate({ deviceIds: ['exact1'] }).issues[0].code, 'TASK_STATION_DEVICE');
  assert.equal(evaluate({ ports: [{ ...port, serialNumber: 'other' }], confirmation: 's1' }).issues[0].code, 'TASK_STATION_SERIAL_IDENTITY');
  assert.equal(evaluate({ serial: { ...actual, config: { ...config, flowControl: 'rtscts' } } }).issues[0].code, 'TASK_STATION_SERIAL_CONFIG');
  const moved = { ...port, path: 'COM7' };
  const remapped = evaluate({ serial: { ...actual, path: 'COM7' }, ports: [moved] });
  assert.equal(remapped.issues[0].code, 'TASK_STATION_SERIAL_PORT');
  assert.equal(remapped.targets.serial.candidate, 'COM7');
});

test('missing or duplicated physical identity demands an explicit confirmation for the same serial session', () => {
  const weak = { ...station, serial: { ...station.serial, identity: '' } };
  const noId = [{ path: 'COM4' }], duplicate = [port, { ...port, path: 'COM9' }];
  for (const options of [{ station: weak, ports: noId }, { ports: duplicate }]) {
    assert.equal(evaluate(options).issues[0].code, 'TASK_STATION_SERIAL_CONFIRM');
    assert.deepEqual(evaluate({ ...options, confirmation: 's1' }).issues, []);
    assert.equal(evaluate({ ...options, confirmation: 'old' }).issues[0].code, 'TASK_STATION_SERIAL_CONFIRM');
  }
});

test('IP listener and UDP binding are not reported as device connections', () => {
  assert.equal(projectIpStatus({ status: 'listening', mode: 'tcp-server', host: '127.0.0.1', port: 9000 }).state, 'listening');
  assert.equal(projectIpStatus({ status: 'connected', mode: 'udp', host: '127.0.0.1', port: 9000 }).state, 'bound');
  assert.equal(projectIpStatus({ status: 'connected', mode: 'tcp-client', host: '127.0.0.1', port: 9000 }).state, 'connected');
});

test('station revision binds preflight and a changed connected session is rejected', async () => {
  const input = { script: { steps: [{ id: 'query', type: 'rs232Query', rs232CommandId: 'lango-005' }] }, serialSessionId: actual.sessionId, stationId: station.id };
  let selected = station, connection = actual;
  const deps = { getStation: () => selected, getSerialConnection: () => connection, getStationPorts: () => [port],
    listDevices: () => { throw new Error('serial-only preflight must not query ADB'); } };
  const first = await inspectTaskRun(input, deps);
  assert.equal(first.ok, true);
  selected = { ...station, revision: 2 };
  const second = await inspectTaskRun(input, deps);
  assert.equal(second.ok, true);
  assert.notEqual(second.fingerprint, first.fingerprint);
  assert.notEqual(second.station.signature, first.station.signature);
  const final = await inspectStationReview({ ...input, deviceIds: [], steps: input.script.steps }, deps);
  assert.equal(final.station.signature, second.station.signature);
  connection = { ...actual, sessionId: 's2' };
  assert.equal((await inspectTaskRun(input, deps)).issues[0].code, 'TASK_SERIAL_CHANGED');
  selected = null;
  assert.equal((await inspectTaskRun(input, deps)).issues.some(issue => issue.code === 'TASK_STATION_MISSING'), true);
});

test('station handlers are main-frame-only and listing remains a metadata read', async () => {
  const handlers = new Map(), accepted = [];
  const ipc = { handle: (name, handler) => handlers.set(name, handler) };
  const contents = { mainFrame: {} };
  const context = { getMainWindow: () => ({ isDestroyed: () => false, webContents: contents }) };
  registerTestStations(ipc, context, { list: async (...args) => { accepted.push(args); return [station]; } });
  const list = handlers.get('workbench:test-stations:list');
  assert.equal((await list({ sender: contents, senderFrame: {} })).ok, false);
  assert.equal((await list({ senderFrame: contents.mainFrame })).ok, false);
  const response = await list({ sender: contents, senderFrame: contents.mainFrame });
  assert.deepEqual(response.items, [station]);
  assert.equal(response.ipStatus.state, 'idle');
  assert.equal(accepted.length, 1);
});
