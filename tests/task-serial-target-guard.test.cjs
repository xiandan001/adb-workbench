const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSerialController } = require('../electron/lib/serial.cjs');
const { createSerialService } = require('../electron/lib/serial-service.cjs');
const { createSerialWorkspaces } = require('../electron/lib/serial-workspaces.cjs');

function fixture(t) {
  const operations = [];
  const ports = [{ path: 'COM4' }, { path: 'COM5' }];
  const fake = { listPorts: async () => ports, closeError: null };
  const workspaces = createSerialWorkspaces({ createService: workspace => createSerialService({
    mergeReceive: workspace === 'rs232',
    listPorts: () => fake.listPorts(),
    createPort: config => Object.assign(new EventEmitter(), {
      open(callback) { operations.push(['open', config.path]); callback(); },
      close(callback) { operations.push(['close', config.path]); callback(fake.closeError); },
      write() { assert.fail('Connecting from a task must not write any bytes'); },
    }),
  }) });
  const sender = { mainFrame: {} };
  const owner = { webContents: sender, isDestroyed: () => false };
  const main = { sender, senderFrame: sender.mainFrame };
  const controller = createSerialController({ workspaces, getOwner: () => owner });
  const handlers = new Map();
  controller.register({ handle: (name, handler) => handlers.set(name, handler) });
  const invoke = (method, args, event = main) => handlers.get(`serial:${method}`)(event, { workspace: 'rs232', taskTarget: true, ...args });
  t.after(() => workspaces.dispose());
  return { operations, fake, ports, workspaces, invoke, main };
}

test('a task uses RS232 from the main frame only; listing, rejected targets and stale disconnects never open or close ports', async t => {
  const h = fixture(t);
  assert.deepEqual((await h.invoke('list')).ports.map(port => port.path), ['COM4', 'COM5']);
  assert.equal((await h.invoke('connect', { workspace: 'terminal', path: 'COM4' })).code, 'SERIAL_TASK_WORKSPACE');
  const rejected = await h.invoke('connect', { path: 'COM4' }, { ...h.main, senderFrame: {} });
  assert.equal(rejected.success, false);
  assert.equal(rejected.snapshot, undefined);
  assert.equal((await h.invoke('disconnect', { expectedSessionId: '' })).code, 'SERIAL_TASK_SESSION');
  assert.deepEqual(h.operations, []);
});

test('task connect never replaces a live connection; task disconnect is pinned to an idle live session', async t => {
  const h = fixture(t);
  const first = await h.invoke('connect', { path: 'COM4' });
  assert.equal(first.success, true, first.error);
  const firstId = first.snapshot.sessionId;
  assert.equal((await h.invoke('connect', { path: 'COM5' })).code, 'SERIAL_TASK_CONNECTED');
  assert.equal((await h.invoke('disconnect', { expectedSessionId: '' })).code, 'SERIAL_TASK_SESSION');
  const lease = h.workspaces.get('rs232').reserveProtocolTask(firstId);
  assert.equal((await h.invoke('connect', { path: 'COM5' })).code, 'SERIAL_TASK_BUSY');
  assert.equal((await h.invoke('disconnect', { expectedSessionId: firstId })).code, 'SERIAL_TASK_BUSY');
  assert.deepEqual(h.operations, [['open', 'COM4']]);
  lease.release();
  assert.equal((await h.invoke('disconnect', { expectedSessionId: firstId })).success, true);
  const next = await h.invoke('connect', { path: 'COM5' });
  assert.equal(next.success, true, next.error);
  assert.notEqual(next.snapshot.sessionId, firstId);
  assert.equal((await h.invoke('disconnect', { expectedSessionId: firstId })).code, 'SERIAL_TASK_SESSION');
  assert.deepEqual(h.operations, [['open', 'COM4'], ['close', 'COM4'], ['open', 'COM5']]);
});

test('task requests cannot cancel an in-flight open or switch ports while enumeration is pending', async t => {
  const h = fixture(t);
  let finishList;
  h.fake.listPorts = () => new Promise(resolve => { finishList = resolve; });
  const opening = h.invoke('connect', { path: 'COM4' });
  assert.equal(h.workspaces.snapshot('rs232').status, 'connecting');
  assert.equal((await h.invoke('connect', { path: 'COM5' })).success, false);
  assert.equal((await h.invoke('disconnect', { expectedSessionId: '' })).code, 'SERIAL_TASK_SESSION');
  assert.deepEqual(h.operations, []);
  finishList(h.ports);
  assert.equal((await opening).success, true);
  assert.deepEqual(h.operations, [['open', 'COM4']]);
});

test('a failed native close leaves the old handle reserved instead of opening another port', async t => {
  const h = fixture(t);
  const connected = await h.invoke('connect', { path: 'COM4' });
  const expectedSessionId = connected.snapshot.sessionId;
  h.fake.closeError = new Error('mock native release failed');
  const failed = await h.invoke('disconnect', { expectedSessionId });
  assert.equal(failed.success, false);
  assert.equal(failed.snapshot.status, 'error');
  assert.equal(h.workspaces.get('rs232').hasActiveConnection(), true);
  assert.equal((await h.invoke('connect', { path: 'COM5' })).code, 'SERIAL_TASK_CONNECTED');
  assert.equal((await h.invoke('disconnect', { expectedSessionId })).code, 'SERIAL_TASK_SESSION');
  assert.deepEqual(h.operations, [['open', 'COM4'], ['close', 'COM4']]);
  h.fake.closeError = null;
  assert.equal((await h.invoke('disconnect', { taskTarget: undefined })).success, true);
  assert.equal((await h.invoke('connect', { path: 'COM5' })).success, true);
});

test('legacy manual routes without taskTarget retain their explicit disconnect behavior', async t => {
  const h = fixture(t);
  const connected = await h.invoke('connect', { taskTarget: undefined, path: 'COM4' }, { sender: h.main.sender });
  assert.equal(connected.success, true);
  const lease = h.workspaces.get('rs232').reserveProtocolTask(connected.snapshot.sessionId);
  assert.equal((await h.invoke('disconnect', { taskTarget: undefined }, { sender: h.main.sender })).success, true);
  assert.equal(lease.isCurrent(), false);
  lease.release();
  assert.deepEqual(h.operations, [['open', 'COM4'], ['close', 'COM4']]);
});
