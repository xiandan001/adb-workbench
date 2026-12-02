const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { createSerialTransactions } = require('../electron/lib/serial-transactions.cjs');
const { createSerialService } = require('../electron/lib/serial-service.cjs');
const { DEFAULT_CONFIG } = require('../electron/lib/serial-policy.cjs');

const REQUEST = 'FE09584248434D440377A0CF';
const REPLY = 'FE09584248434D44037701CF';
const INVALID_VALUE = 'FE09584248434D44037700CF';
const ID = 'custom-11111111-2222-4333-8444-555555555555';
const NAME = '模拟自定义指令';
const assignment = { commandId: ID, commandName: NAME, rule: { kind: 'exact', expectedHex: REPLY } };
const bytes = hex => Buffer.from(hex, 'hex');
const rx = (hex = REPLY, props) => ({ id: 8, _order: 13, sessionId: 'main', protocol: 'xbh', kind: 'frame', direction: 'RX', hex, ...props });

function tclShort(header, opcode, ...payload) {
  const body = [header, 5 + payload.length, opcode, ...payload];
  let checksum = 0xffff;
  for (const byte of body) {
    checksum ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) checksum = ((checksum << 1) ^ (checksum & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return Buffer.from([...body, checksum >>> 8, checksum & 0xff]).toString('hex').toUpperCase();
}
const TCL_REQUEST = tclShort(0xaa, 0x70), TCL_ACK = tclShort(0xab, 0x0a), TCL_COMPLETION = tclShort(0xab, 0x0b);
const TCL_FINAL = tclShort(0xab, 0x7b, 0x10, 0x20, 0x30), TCL_OTHER_VALUE = tclShort(0xab, 0x7b, 0x10, 0x20, 0x31);
const tclAssignment = { ...assignment, rule: { kind: 'exact', expectedHex: TCL_FINAL } };
const tclRx = (hex, order, extra) => rx(hex, { protocol: 'ab', _order: order, id: order, ...extra });

function fixture(t, options = {}) {
  let now = 500;
  const timers = new Set();
  const engine = createSerialTransactions({ allowCustomReplyChecks: true, now: () => now,
    setTimer: (fire, delay) => { const timer = { fire, at: now + delay }; timers.add(timer); return timer; }, clearTimer: timer => timers.delete(timer), ...options });
  t.after(() => engine.dispose());
  return { engine, last: () => engine.snapshot().at(-1),
    begin: (overrides = {}) => engine.begin({ bytes: bytes(REQUEST), sessionId: 'main', cursor: 12, time: 1000, customReplyCheck: assignment, ...overrides }),
    advance: ms => { now += ms; for (const timer of timers) if (timer.at <= now) { timers.delete(timer); timer.fire(); } },
  };
}

test('configured custom reply waits for a unique, non-echo RX and successful write', t => {
  const h = fixture(t), id = h.begin();
  assert.equal(h.last()?.commandName, NAME);
  assert.deepEqual(h.last().replyCheck, { ...assignment.rule, status: 'pending' });
  for (const packet of [rx(REQUEST), rx(REPLY, { sessionId: 'other' }), rx(REPLY, { _order: 11 }), rx(REPLY.replace('440377', '440277')),
    rx(REPLY.replace(/^FE09/, 'FE08')), rx(REPLY, { direction: 'TX' }), rx(REPLY, { kind: 'raw' }), rx(REPLY, { id: 0 })]) h.engine.receive(packet);
  assert.equal(h.last().status, 'writing');
  h.engine.receive(rx());
  assert.equal(h.last().status, 'reply-before-write');
  assert.equal(h.last().replyCheck.status, 'pending');
  assert.equal(h.last().rxRecordId, 8);
  h.engine.written(id, { id: 7 });
  assert.equal(h.last().status, 'matched');
  assert.equal(h.last().txRecordId, 7);
  assert.equal(h.last().replyCheck.status, 'pass');
  assert.equal(h.last().replyCheck.actualHex, REPLY);
});

test('a same-command mismatch fails, but write failure, timeout and disconnect do not produce a verdict', t => {
  const h = fixture(t);
  h.engine.written(h.begin(), { id: 7 }); h.engine.receive(rx(INVALID_VALUE));
  assert.equal(h.last().replyCheck.status, 'fail'); assert.equal(h.last().replyCheck.actualHex, INVALID_VALUE);
  const written = h.begin(); h.engine.receive(rx()); h.engine.written(written, null, true);
  assert.equal(h.last().status, 'write-failed'); assert.equal(h.last().replyCheck.status, 'unverified');
  h.engine.endSession('main');
  h.engine.written(h.begin({ sessionId: 'fresh' }), { id: 9 }); h.advance(5001);
  h.engine.receive(rx(REPLY, { sessionId: 'fresh' }));
  assert.equal(h.last().status, 'timeout'); assert.equal(h.last().replyCheck.status, 'unverified');
  h.begin({ sessionId: 'fresh2' }); h.engine.endSession('fresh2');
  assert.equal(h.last().status, 'session-ended'); assert.equal(h.last().replyCheck.status, 'unverified');
});

test('configured range and ASCII checks use the actual returned payload', t => {
  for (const [rule, pass, fail] of [[{ kind: 'range', min: 1, max: 20 }, REPLY, INVALID_VALUE],
    [{ kind: 'payload', minBytes: 2, maxBytes: 3, encoding: 'ascii' }, 'FE0A584248434D4403774142CF', 'FE0A584248434D440377410ACF']]) {
    const h = fixture(t), customReplyCheck = { ...assignment, rule };
    h.engine.written(h.begin({ customReplyCheck }), { id: 7 }); h.engine.receive(rx(pass));
    assert.equal(h.last().replyCheck.status, 'pass'); assert.equal(h.last().replyCheck.actualHex, pass);
    h.engine.written(h.begin({ customReplyCheck }), { id: 9 }); h.engine.receive(rx(fail, { id: 10 }));
    assert.equal(h.last().replyCheck.status, 'fail'); assert.equal(h.last().replyCheck.actualHex, fail);
    assert.equal(h.last().rxRecordId, 10);
  }
});

test('same-code pending and earlier raw or composite sends never generate a false custom verdict', t => {
  for (const [sessionId, wire] of [['earlier', bytes(REQUEST)], ['composite', Buffer.concat([bytes(REQUEST.replace('440377', '440378')), bytes(REQUEST)])]]) {
    const h = fixture(t);
    assert.equal(h.begin({ sessionId, bytes: wire, customReplyCheck: undefined }), null);
    h.engine.clear(); h.engine.written(h.begin({ sessionId }), { id: 7 }); h.engine.receive(rx(REPLY, { sessionId }));
    assert.equal(h.last().status, 'ambiguous'); assert.equal(h.last().replyCheck.status, 'unverified');
    assert.equal(h.last().rxRecordId, 0);
  }
  const h = fixture(t);
  h.engine.written(h.begin(), { id: 6 }); h.engine.written(h.begin({ cursor: 13 }), { id: 7 }); h.engine.receive(rx());
  assert.deepEqual(h.engine.snapshot().map(row => row.replyCheck.status), ['unverified', 'unverified']);
  assert.ok(h.engine.snapshot().every(row => row.status === 'ambiguous'));
});

test('header-like data in another complete frame does not create a false same-code conflict', t => {
  const h = fixture(t), other = bytes('FE14584248434D440378' + REQUEST + 'CF');
  assert.equal(h.begin({ bytes: other, customReplyCheck: undefined }), null);
  h.engine.written(h.begin(), { id: 7 }); h.engine.receive(rx());
  assert.equal(h.last().replyCheck.status, 'pass');
});

test('invalid or inactive metadata cannot opt into rules; built-in raw query behavior stays intact', t => {
  const h = fixture(t, { allowCustomReplyChecks: false });
  assert.equal(h.begin(), null);
  for (const customReplyCheck of [{ ...assignment, commandId: 'lango-076' }, { ...assignment, commandName: 'bad\0name' },
    { ...assignment, commandName: ' '.repeat(80) + 'x' }, { ...assignment, extra: 1 }, { ...assignment, rule: { kind: 'exact', expectedHex: REQUEST } },
    { ...assignment, rule: { kind: 'exact', expectedHex: REPLY.replace('440377', '440378') } }]) {
    assert.equal(fixture(t).begin({ customReplyCheck }), null);
  }
  assert.equal(fixture(t).begin({ bytes: Buffer.concat([bytes(REQUEST), bytes(REQUEST)]) }), null);
  const active = fixture(t), query = active.begin({ bytes: bytes('FE08584248434D440208CF'), customReplyCheck: undefined });
  active.engine.written(query, { id: 7 }); active.engine.receive(rx('FE09584248434D44020801CF'));
  assert.equal(active.last().commandId, 'lango-005'); assert.equal(active.last().value, 1);
  assert.equal(active.last().status, 'matched'); assert.equal(active.last().replyCheck, undefined);
  const origin = active.begin({ protocolCommandId: 'lango-005', bytes: bytes('FE08584248434D440208CF'), customReplyCheck: assignment });
  active.engine.written(origin, { id: 9 }); active.engine.receive(rx('FE09584248434D44020801CF', { id: 10 }));
  assert.equal(active.last().commandId, 'lango-005'); assert.equal(active.last().replyCheck.status, 'pass');
  assert.equal(active.last().commandName, undefined);
});

test('serial service validates editor metadata and writes only the manual command bytes', async t => {
  const writes = [];
  class MockPort extends EventEmitter {
    open(callback) { this.isOpen = true; callback(); }
    write(payload, callback) { writes.push(Buffer.from(payload)); this.emit('data', bytes(REPLY)); callback(); }
    drain(callback) { callback(); }
    close(callback) { this.isOpen = false; this.emit('close'); callback(); }
  }
  const service = createSerialService({ listPorts: async () => [], createPort: () => new MockPort() });
  t.after(() => service.dispose());
  await service.connect({ path: 'COM_TEST_ONLY', config: DEFAULT_CONFIG });
  const { sessionId } = service.snapshot();
  const snapshot = await service.send({ sessionId, mode: 'hex', content: REQUEST, lineEnding: 'none', customReplyCheck: assignment });
  assert.deepEqual(writes, [bytes(REQUEST)]);
  const tx = snapshot.transactions[0];
  assert.equal(tx?.replyCheck?.status, 'pass'); assert.equal(tx.commandName, NAME);
  assert.equal(snapshot.entries.find(row => row.id === tx.rxRecordId).hex.toUpperCase(), REPLY);
  const text = await service.send({ sessionId, mode: 'ascii', content: 'test only', lineEnding: 'none', customReplyCheck: assignment });
  assert.deepEqual(writes.at(-1), Buffer.from('test only'));
  assert.equal(text.transactions.length, 1, 'Only explicit HEX sends can carry verdict metadata');
});

test('custom TCL keeps ACK and common completion as evidence only and judges the configured final reply', t => {
  const h = fixture(t);
  const begin = (cursor, rule = tclAssignment.rule) => h.begin({ bytes: bytes(TCL_REQUEST), cursor, customReplyCheck: { ...tclAssignment, rule } });
  const id = begin(12);
  assert.equal(h.last()?.protocol, 'tcl');
  h.engine.receive(tclRx(TCL_FINAL, 13));
  assert.equal(h.last().status, 'writing');
  assert.equal(h.last().rxRecordId, 0);
  h.engine.receive(tclRx(TCL_ACK, 14));
  assert.equal(h.last().status, 'accepted');
  assert.equal(h.last().ackRecordId, 14);
  assert.equal(h.last().replyCheck.status, 'pending');
  h.engine.receive(tclRx(TCL_COMPLETION, 15));
  assert.equal(h.last().status, 'accepted');
  assert.equal(h.last().completionRecordId, 15);
  assert.equal(h.last().rxRecordId, 0);
  for (const entry of [tclRx(TCL_FINAL, 14), tclRx(TCL_FINAL, 13), tclRx(TCL_REQUEST, 16),
    tclRx(tclShort(0xab, 0x7c, 0x10, 0x20, 0x30), 17),
    tclRx(TCL_FINAL.slice(0, -2) + (TCL_FINAL.endsWith('00') ? '01' : '00'), 18),
    tclRx(TCL_FINAL, 19, { sessionId: 'foreign' }), tclRx(TCL_FINAL, 20, { id: 0 })]) h.engine.receive(entry);
  assert.equal(h.last().status, 'accepted');
  assert.equal(h.last().replyCheck.status, 'pending');
  h.engine.receive(tclRx(TCL_FINAL, 21));
  assert.equal(h.last().status, 'reply-before-write');
  assert.equal(h.last().replyCheck.status, 'pending');
  h.engine.written(id, { id: 22 });
  assert.equal(h.last().status, 'result');
  assert.equal(h.last().replyCheck.status, 'pass');
  assert.equal(h.last().rxRecordId, 21);
  assert.equal(h.last().replyCheck.actualHex, TCL_FINAL);

  h.engine.written(begin(23), { id: 23 });
  h.engine.receive(tclRx(TCL_ACK, 24));
  h.advance(550);
  h.engine.receive(tclRx(TCL_OTHER_VALUE, 25));
  assert.equal(h.last().status, 'result');
  assert.equal(h.last().replyCheck.status, 'fail');
  assert.equal(h.last().rxRecordId, 25);
  assert.equal(h.last().replyCheck.actualHex, TCL_OTHER_VALUE);

  const rule = { kind: 'payload', minBytes: 2, maxBytes: 2, encoding: 'bytes', responseOpcode: 0x7b };
  h.engine.written(begin(26, rule), { id: 26 });
  h.engine.receive(tclRx(TCL_ACK, 27));
  h.engine.receive(tclRx(TCL_FINAL, 28));
  assert.equal(h.last().replyCheck.status, 'fail');
  assert.equal(h.last().replyCheck.actualBytes, 3);
});

test('custom TCL failure, timeout and overlapping commands do not become final verdicts', t => {
  for (const [end, status] of [[h => h.engine.receive(tclRx(tclShort(0xab, 0x0e), 15)), 'rejected'],
    [h => h.engine.receive(tclRx(tclShort(0xab, 0x0f), 15)), 'transport-error'],
    [h => h.advance(5001), 'timeout'], [h => h.engine.endSession('main'), 'session-ended'],
    [h => h.engine.receive(tclRx(TCL_ACK, 15)), 'ambiguous']]) {
    const h = fixture(t), id = h.begin({ bytes: bytes(TCL_REQUEST), customReplyCheck: tclAssignment });
    h.engine.written(id, { id: 12 }); h.engine.receive(tclRx(TCL_ACK, 13));
    end(h); h.engine.receive(tclRx(TCL_FINAL, 16));
    assert.equal(h.last().status, status);
    assert.equal(h.last().replyCheck.status, 'unverified');
  }
  const failed = fixture(t), fail = failed.begin({ bytes: bytes(TCL_REQUEST), customReplyCheck: tclAssignment });
  failed.engine.receive(tclRx(TCL_ACK, 13)); failed.engine.receive(tclRx(TCL_FINAL, 14));
  failed.engine.written(fail, null, true);
  assert.equal(failed.last().status, 'write-failed'); assert.equal(failed.last().replyCheck.status, 'unverified');

  const h = fixture(t), options = { bytes: bytes(TCL_REQUEST), customReplyCheck: tclAssignment };
  h.engine.written(h.begin(options), { id: 12 }); h.engine.receive(tclRx(TCL_ACK, 13));
  h.engine.written(h.begin({ ...options, cursor: 14, bytes: bytes(tclShort(0xaa, 0x71)) }), { id: 14 });
  h.engine.receive(tclRx(TCL_ACK, 15)); h.engine.receive(tclRx(TCL_FINAL, 16));
  assert.ok(h.engine.snapshot().every(row => row.status === 'ambiguous' && row.replyCheck.status === 'unverified'));
});

test('a previously written raw TCL request fences later custom rules, but one inside XBH data does not', t => {
  const h = fixture(t);
  const rawTcl = tclShort(0xaa, 0x72);
  const unrelatedXbh = bytes('FE0D584248434D440378' + rawTcl + 'CF');
  assert.equal(h.begin({ sessionId: 'tcl-data', bytes: unrelatedXbh, customReplyCheck: undefined }), null);
  const embedded = h.begin({ sessionId: 'tcl-data', bytes: bytes(TCL_REQUEST), customReplyCheck: tclAssignment });
  h.engine.written(embedded, { id: 12 });
  h.engine.receive(tclRx(TCL_ACK, 13, { sessionId: 'tcl-data' }));
  h.engine.receive(tclRx(TCL_FINAL, 14, { sessionId: 'tcl-data' }));
  assert.equal(h.last().replyCheck.status, 'pass');

  for (const [sessionId, earlier] of [['head', bytes(rawTcl)], ['composite', Buffer.concat([unrelatedXbh, bytes(rawTcl)])]]) {
    assert.equal(h.begin({ sessionId, bytes: earlier, customReplyCheck: undefined }), null);
    const later = h.begin({ sessionId, bytes: bytes(TCL_REQUEST), cursor: 15, customReplyCheck: tclAssignment });
    h.engine.written(later, { id: 15 });
    h.engine.receive(tclRx(TCL_ACK, 16, { sessionId }));
    h.engine.receive(tclRx(TCL_FINAL, 17, { sessionId }));
    assert.equal(h.last().status, 'ambiguous');
    assert.equal(h.last().replyCheck.status, 'unverified');
  }
});

test('the mock serial service writes only the selected TCL bytes and links just the final RX to its verdict', async t => {
  const writes = [];
  class MockPort extends EventEmitter {
    open(callback) { this.isOpen = true; callback(); }
    write(payload, callback) { writes.push(Buffer.from(payload)); this.emit('data', bytes(TCL_ACK)); callback(); }
    drain(callback) { callback(); }
    close(callback) { this.isOpen = false; this.emit('close'); callback(); }
  }
  const port = new MockPort(), service = createSerialService({ listPorts: async () => [], createPort: () => port });
  t.after(() => service.dispose());
  await service.connect({ path: 'COM_TEST_ONLY', config: DEFAULT_CONFIG });
  const { sessionId } = service.snapshot();
  const snapshot = await service.send({ sessionId, mode: 'hex', content: TCL_REQUEST, lineEnding: 'none', customReplyCheck: tclAssignment });
  assert.equal(snapshot.transactions[0]?.status, 'accepted');
  assert.equal(snapshot.transactions[0]?.replyCheck?.status, 'pending');
  port.emit('data', Buffer.concat([bytes(TCL_COMPLETION), bytes(TCL_FINAL)]));
  const finished = service.snapshot();
  const txn = finished.transactions[0];
  assert.equal(txn?.replyCheck?.status, 'pass');
  assert.equal(finished.entries.find(row => row.id === txn.ackRecordId).hex.toUpperCase(), TCL_ACK);
  assert.equal(finished.entries.find(row => row.id === txn.rxRecordId).hex.toUpperCase(), TCL_FINAL);
  assert.deepEqual(writes, [bytes(TCL_REQUEST)]);
});

test('AB frames embedded inside a reflected AA request cannot acknowledge or settle a custom TCL check', async t => {
  const request = tclShort(0xaa, 0x70, ...bytes(TCL_ACK), ...bytes(TCL_FINAL));
  class EchoPort extends EventEmitter {
    open(callback) { this.isOpen = true; callback(); }
    write(payload, callback) { this.emit('data', Buffer.from(payload)); callback(); }
    drain(callback) { callback(); }
    close(callback) { this.isOpen = false; this.emit('close'); callback(); }
  }
  const service = createSerialService({ listPorts: async () => [], createPort: () => new EchoPort() });
  t.after(() => service.dispose());
  await service.connect({ path: 'COM_TEST_ONLY', config: DEFAULT_CONFIG });
  const snapshot = await service.send({ sessionId: service.snapshot().sessionId, mode: 'hex', content: request, lineEnding: 'none', customReplyCheck: tclAssignment });
  assert.equal(snapshot.transactions[0].status, 'waiting');
  assert.equal(snapshot.transactions[0].ackRecordId, 0);
  assert.equal(snapshot.transactions[0].rxRecordId, 0);
  assert.equal(snapshot.transactions[0].replyCheck.status, 'pending');
});
