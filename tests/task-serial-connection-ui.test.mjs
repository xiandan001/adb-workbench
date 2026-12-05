import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskSerialConnection, taskSerialCanConnect, taskSerialCanDisconnect } from '../src/shared/taskSerialConnection.js';

const serialConfig = { baudRate: 57600, dataBits: 7, parity: 'even', stopBits: 2, flowControl: 'rtscts' };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; };

function fixture(overrides = {}) {
  const calls = [], changes = [], busyChanges = [];
  let connection = { status: 'disconnected', active: false, sessionId: '', path: '', baudRate: 9600, busy: false };
  let state;
  const api = {
    taskRs232Connection: async () => ({ ok: true, connection }),
    serialListPorts: async () => ({ success: true, ports: [{ path: 'COM3' }, { path: 'COM5', manufacturer: 'Fixture' }] }),
    serialConnect: async request => {
      calls.push(['connect', request]);
      connection = { ...connection, active: true, status: 'connected', sessionId: 'session-1', path: request.path, baudRate: request.config.baudRate };
      return { success: true };
    },
    serialDisconnect: async request => {
      calls.push(['disconnect', request]);
      connection = { ...connection, active: false, status: 'disconnected' };
      return { success: true };
    },
    serialSend: () => assert.fail('Connection UI cannot send a command'),
    taskRun: () => assert.fail('Connection UI cannot start a run'),
    ...overrides,
  };
  const controller = createTaskSerialConnection({ api, onState: snapshot => { state = snapshot; },
    onConnectionChange: next => changes.push(next), onBusyChange: busy => busyChanges.push(busy) });
  return { controller, calls, changes, busyChanges, get state() { return state; }, setConnection: next => { connection = { ...connection, ...next }; } };
}

test('discovery is read-only; connect keeps framing then disconnect pins its session', async () => {
  const { controller, calls, changes, busyChanges } = fixture();
  await controller.refresh();
  assert.deepEqual(calls, []);
  assert.deepEqual(changes, []);
  assert.equal(await controller.connect('missing', serialConfig), false);
  assert.equal(await controller.connect('COM5', serialConfig), true);
  assert.equal(await controller.connect('COM3', serialConfig), false, 'explicit disconnect required before choosing another port');
  assert.equal(await controller.disconnect(), true);
  assert.deepEqual(calls, [
    ['connect', { workspace: 'rs232', taskTarget: true, path: 'COM5', config: serialConfig }],
    ['disconnect', { workspace: 'rs232', taskTarget: true, expectedSessionId: 'session-1' }],
  ]);
  assert.deepEqual(changes.map(row => [row.status, row.sessionId, row.baudRate]), [['connected', 'session-1', 57600], ['disconnected', 'session-1', 57600]]);
  assert.deepEqual(busyChanges, [true, false, true, false]);
});

test('double click coalesces, and a delayed pre-connect poll cannot replace the new session', async () => {
  const older = deferred(), open = deferred();
  const disconnected = { status: 'disconnected', active: false, sessionId: '', path: '', baudRate: 9600, busy: false };
  const connected = { status: 'connected', active: true, sessionId: 'new', path: 'COM3', baudRate: 57600, busy: false };
  let reads = 0, opens = 0;
  const f = fixture({ taskRs232Connection: async () => {
    const index = ++reads;
    return { ok: true, connection: index === 1 ? disconnected : index === 2 ? await older.promise : connected };
  }, serialConnect: async () => { opens++; return open.promise; } });
  await f.controller.refresh();
  const stale = f.controller.readStatus();
  await Promise.resolve();
  const first = f.controller.connect('COM3', serialConfig);
  assert.equal(await f.controller.connect('COM3', serialConfig), false);
  assert.equal(await f.controller.disconnect(), false);
  open.resolve({ success: true });
  assert.equal(await first, true);
  older.resolve(disconnected);
  await stale;
  assert.equal(opens, 1);
  assert.equal(f.state.connection.sessionId, 'new');
  assert.deepEqual(f.changes.map(row => row.sessionId), ['new']);
});

test('running work and unreleased native sessions are guarded; a historical session alone does not block connection', async () => {
  assert.equal(taskSerialCanConnect({ status: 'disconnected', active: false, sessionId: 'history', busy: false }), true);
  assert.equal(taskSerialCanConnect({ status: 'error', active: true, sessionId: 'leased', busy: false }), false);
  const f = fixture();
  f.setConnection({ status: 'connected', active: true, sessionId: 'running', path: 'COM3', busy: true });
  await f.controller.refresh();
  assert.equal(taskSerialCanDisconnect(f.state.connection), false);
  assert.equal(await f.controller.disconnect(), false);
  f.setConnection({ busy: false });
  await f.controller.readStatus();
  assert.equal(taskSerialCanDisconnect(f.state.connection), true);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.changes, [], 'idle/busy transitions and initial hydration do not change the run target');
});

test('unmount ignores late results without automatically closing the transport', async () => {
  const opening = deferred();
  const f = fixture({ serialConnect: async () => opening.promise });
  await f.controller.refresh();
  const attempt = f.controller.connect('COM3', serialConfig);
  f.controller.dispose();
  const snapshot = f.state;
  opening.resolve({ success: true });
  await attempt;
  assert.equal(f.state, snapshot);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.changes, []);
  assert.deepEqual(f.busyChanges, [true, false]);
});
