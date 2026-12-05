const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSerialTransactions, RESPONSE_TIMEOUT_MS } = require('../electron/lib/serial-transactions.cjs');
const { createSerialService } = require('../electron/lib/serial-service.cjs');
const { createSerialController } = require('../electron/lib/serial.cjs');
const { DEFAULT_CONFIG } = require('../electron/lib/serial-policy.cjs');
const { runSerialQuery } = require('../electron/lib/task-rs232.cjs');

const query = Buffer.from('fe08584248434d440208cf', 'hex');
const response = Buffer.from('fe09584248434d44020801cf', 'hex');

test('record only raw bytes inside the active request window, not an earlier or different session', () => {
  let tick = 0, expire;
  const engine = createSerialTransactions({ now: () => tick, setTimer: callback => { expire = callback; return {}; }, clearTimer() {} });
  const withRaw = engine.begin({ sessionId: 's', bytes: query, cursor: 1, time: 0, rxStart: 30 });
  engine.rawReceived('other', 33);
  engine.rawReceived('s', 33);
  engine.written(withRaw, { id: 1 });
  tick = RESPONSE_TIMEOUT_MS + 1;
  engine.rawReceived('s', 100);
  expire();
  assert.equal(engine.evidence(withRaw).transaction.status, 'timeout');
  assert.equal(engine.evidence(withRaw).transaction.observedRxBytes, 3);

  const zero = engine.begin({ sessionId: 'new', bytes: query, cursor: 2, time: 1, rxStart: 0 });
  engine.written(zero, { id: 2 });
  tick += RESPONSE_TIMEOUT_MS;
  expire();
  assert.equal(engine.evidence(zero).transaction.observedRxBytes, 0);

  const legacy = engine.begin({ sessionId: 'legacy', bytes: query, cursor: 3, time: 2 });
  engine.written(legacy, { id: 3 });
  tick += RESPONSE_TIMEOUT_MS;
  expire();
  assert.equal(Object.hasOwn(engine.evidence(legacy).transaction, 'observedRxBytes'), false);
  engine.dispose();
});

test('the fixed self-check uses the existing connection; no implicit send or duplicate write', async t => {
  class MockPort extends EventEmitter {
    writes = [];
    open(callback) { this.isOpen = true; callback(); }
    close(callback) { this.isOpen = false; this.emit('close'); callback(); }
    write(bytes, callback) { this.writes.push(bytes); this.finishWrite = callback; }
    drain(callback) { callback(); }
  }
  const port = new MockPort();
  const service = createSerialService({ listPorts: async () => [], createPort: () => port });
  t.after(() => service.dispose());
  const { sessionId } = await service.connect({ path: 'COM_TEST_ONLY', config: DEFAULT_CONFIG });
  assert.equal(port.writes.length, 0);
  await assert.rejects(service.protocolSelfCheck('changed'));
  assert.equal(port.writes.length, 0);
  const probe = service.protocolSelfCheck(sessionId);
  await assert.rejects(service.protocolSelfCheck(sessionId));
  assert.deepEqual(port.writes, [query]);
  port.emit('data', response.subarray(0, 5));
  port.emit('data', response.subarray(5));
  port.finishWrite();
  const result = await probe;
  assert.equal(result.transaction.replyCheck.status, 'pass');
  assert.equal(result.transaction.observedRxBytes, response.length);
  assert.equal(service.protocolTaskConnection().busy, false);
  assert.equal(port.writes.length, 1);
});

test('self-check IPC only accepts a session from the main frame; no raw commands or cross-workspace probes', async () => {
  const sender = { mainFrame: {} }, calls = [], channels = {};
  const controller = createSerialController({ getOwner: () => ({ isDestroyed: () => false, webContents: sender }),
    workspaces: { get: workspace => { assert.equal(workspace, 'rs232'); return { protocolSelfCheck: sessionId => { calls.push(sessionId); return {}; } }; } } });
  controller.register({ handle: (channel, handler) => { channels[channel] = handler; } });
  const check = channels['serial:self-check'];
  assert.equal((await check({ sender, senderFrame: {} }, { sessionId: 's' })).success, false);
  const event = { sender, senderFrame: sender.mainFrame };
  assert.equal((await check(event, { sessionId: 's', workspace: 'terminal' })).success, false);
  assert.equal((await check(event, { sessionId: 's', hex: 'abcd' })).success, false);
  assert.equal((await check(event, { sessionId: 's' })).success, true);
  assert.deepEqual(calls, ['s']);
});

test('task timeout text reflects receive statistics without changing verdict or continuation', async () => {
  for (const [observedRxBytes, expected] of [[0, /未收到数据（0 B）/], [9, /收到数据，未匹配回包/], [undefined, /无接收统计/]]) {
    const evidence = { transaction: { status: 'timeout', txRecordId: 1, writeState: 'written', observedRxBytes }, tx: { hex: query.toString('hex') } };
    const result = await runSerialQuery({ isCurrent: () => true, send: async () => 1, read: () => evidence }, 'lango-005');
    assert.equal(result.status, 'timeout');
    assert.equal(result.stopRun, true);
    assert.match(result.error, expected);
    assert.doesNotMatch(result.output, /PASS|FAIL/);
  }
});
