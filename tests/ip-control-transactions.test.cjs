const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const dgram = require('node:dgram');
const { EventEmitter, once } = require('node:events');
const { createIpControlService } = require('../electron/lib/ip-control-service.cjs');

function frame(content) {
  let crc = 0xffff;
  for (const byte of content) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xffff;
  }
  return Buffer.from([...content, crc >>> 8, crc & 0xff]);
}
const hex = bytes => bytes.toString('hex').toUpperCase();
const QUERY = frame([0xaa, 6, 0x7a, 0]);
const CHANGE = frame([0xaa, 6, 0x10, 1]);
const ACK = frame([0xab, 5, 0x0a]);
const DONE = frame([0xab, 5, 0x0b]);
const RESULT = frame([0xab, 7, 0x7b, 23, 1]);

async function tcpClient(t, transactionTiming) {
  const writes = [];
  const socket = Object.assign(new EventEmitter(), {
    connect() {}, destroy() {}, write(data, writeCallback) { writes.push({ data, writeCallback }); }
  });
  const service = createIpControlService({ createSocket: () => socket, transactionTiming });
  t.after(service.dispose);
  const opened = service.connect({ host: '127.0.0.1', port: 8192 });
  socket.emit('connect');
  const { sessionId } = await opened;
  const start = (data = QUERY) => service.send({ sessionId, hex: hex(data) });
  const ackWrite = () => writes.at(-1).writeCallback();
  const send = async (data = QUERY) => { const pending = start(data); ackWrite(); assert.equal((await pending).ok, true); };
  return { service, sessionId, socket, writes, start, ackWrite, send,
    ingress: data => socket.emit('data', data), row: () => service.read().transactions.at(-1) };
}

function clock() {
  let now = 0, sequence = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimer: (callback, delay) => { timers.set(++sequence, { callback, deadline: now + delay }); return sequence; },
    clearTimer: id => timers.delete(id),
    advance(delay) {
      now += delay;
      for (const [id, timer] of timers) if (timer.deadline <= now) { timers.delete(id); timer.callback(); }
    },
    pending: () => timers.size
  };
}

test('TCP stream reassembly anchors fragmented and coalesced TCL frames to raw records without rewriting any bytes', async t => {
  const f = await tcpClient(t);
  const write = f.start();
  const parts = [ACK.subarray(0, 2), Buffer.concat([ACK.subarray(2), DONE, RESULT])];
  f.ingress(parts[0]);
  assert.equal(f.row().status, 'writing');
  f.ingress(parts[1]);
  assert.equal(f.row().status, 'reply-before-write');
  f.ackWrite();
  assert.equal((await write).ok, true);
  const { entries, transactions, recordEpoch } = f.service.read();
  assert.deepEqual(entries.map(row => [row.direction, row.hex]), [['RX', hex(parts[0])], ['RX', hex(parts[1])], ['TX', hex(QUERY)]]);
  assert.ok(entries.every(row => !row.protocol), 'TCL response detection does not alter raw record classification');
  assert.equal(transactions.length, 1);
  assert.deepEqual({ ...f.row(), elapsedMs: undefined, requestAt: undefined }, {
    id: 1, sessionId: f.sessionId, commandId: 'tcl-007', valueKind: undefined, opcode: 0x7a,
    protocol: 'tcl', status: 'result', writeState: 'written', requestAt: undefined, elapsedMs: undefined,
    ackRecordId: 1, completionRecordId: 2, rxRecordId: 2, txRecordId: 3, resultBytes: 2, resultPreview: '1701'
  });
  const exported = f.service.snapshotForExport({ sessionId: f.sessionId, recordEpoch }).snapshot;
  assert.deepEqual(exported.entries.map(row => hex(row.data)), [hex(parts[0]), hex(parts[1]), hex(QUERY)]);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.writes[0].data, QUERY);
});

test('partial TCP frame beginning before manual write and damaged CRC cannot acknowledge a new command', async t => {
  const f = await tcpClient(t);
  f.ingress(ACK.subarray(0, 1));
  await f.send();
  f.ingress(ACK.subarray(1));
  const damaged = Buffer.from(ACK); damaged[4] ^= 1; f.ingress(damaged);
  assert.equal(f.row().ackRecordId, 0);
  assert.equal(f.row().status, 'waiting');
  f.ingress(Buffer.concat([ACK, RESULT]));
  assert.equal(f.row().status, 'result');
  assert.equal(f.row().ackRecordId, 5);
  assert.equal(f.row().rxRecordId, 5);
});

test('timeout, overlap, clear and explicit disconnect never relabel uncertain bytes as a successful response', async t => {
  const timing = clock();
  const f = await tcpClient(t, timing);
  await f.send(); timing.advance(5001);
  assert.equal(f.row().status, 'timeout');
  await f.send(); f.ingress(Buffer.concat([ACK, RESULT]));
  assert.deepEqual(f.service.read().transactions.map(row => row.status), ['timeout', 'ambiguous']);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.service.clearRecords({ sessionId: f.sessionId, recordEpoch: 0 }), { ok: true, recordEpoch: 1 });
  assert.deepEqual(f.service.read().transactions, []);
  await f.send(); f.ingress(Buffer.concat([ACK, RESULT]));
  assert.equal(f.row().status, 'ambiguous', 'Clear does not clear the live scope quarantine');
  assert.equal(f.row().txRecordId, 1);
  assert.equal(f.row().rxRecordId, 0);

  const g = await tcpClient(t, timing);
  await g.send(); await g.send();
  g.ingress(Buffer.concat([ACK, RESULT]));
  assert.deepEqual(g.service.read().transactions.map(row => row.status), ['ambiguous', 'ambiguous']);
  assert.equal(g.writes.length, 2);
  const h = await tcpClient(t, timing);
  const pending = h.start();
  assert.equal(h.service.disconnect({ sessionId: h.sessionId }).ok, true);
  assert.equal((await pending).code, 'CANCELLED');
  h.ackWrite(); h.ingress(Buffer.concat([ACK, RESULT]));
  assert.equal(h.row().status, 'session-ended');
  assert.equal(timing.pending(), 0);
  assert.deepEqual(h.service.read().entries, []);
});

async function until(check) {
  const deadline = Date.now() + 3000;
  while (!check()) { assert.ok(Date.now() < deadline, 'operation timed out'); await new Promise(resolve => setTimeout(resolve, 5)); }
}

async function reserveTcpPort() {
  const temporary = net.createServer(); temporary.listen(0, '127.0.0.1'); await once(temporary, 'listening');
  const port = temporary.address().port;
  await new Promise(resolve => temporary.close(resolve));
  return port;
}

test('TCP Server ends old peer waits while a replacement peer gets independent framing and transaction matching', { timeout: 10000 }, async t => {
  const service = createIpControlService(); t.after(service.dispose);
  const port = await reserveTcpPort();
  const { sessionId } = await service.connect({ mode: 'tcp-server', host: '127.0.0.1', port });
  const peer = async () => {
    const socket = net.createConnection(port, '127.0.0.1'); t.after(() => socket.destroy());
    await once(socket, 'connect'); await until(() => service.read().status === 'connected');
    return { socket, id: service.read().peerId };
  };
  const old = await peer();
  assert.equal((await service.send({ sessionId, peerId: old.id, hex: hex(QUERY) })).ok, true);
  old.socket.write(ACK.subarray(0, 1));
  await until(() => service.read().entries.some(row => row.direction === 'RX'));
  old.socket.end(); await until(() => service.read().status === 'listening');
  assert.equal(service.read().transactions[0].status, 'session-ended');
  const current = await peer();
  assert.equal((await service.send({ sessionId, peerId: old.id, hex: hex(QUERY) })).code, 'STALE_PEER');
  assert.equal((await service.send({ sessionId, peerId: current.id, hex: hex(QUERY) })).ok, true);
  current.socket.write(ACK.subarray(1));
  await until(() => service.read().entries.some(row => row.direction === 'RX' && row.peerId === current.id));
  assert.equal(service.read().transactions[1].ackRecordId, 0);
  current.socket.write(Buffer.concat([ACK, RESULT]));
  await until(() => service.read().transactions[1].status === 'result');
  const currentRow = service.read().transactions[1];
  assert.equal(currentRow.sessionId, sessionId);
  assert.equal(service.read().entries.find(row => row.id === currentRow.rxRecordId).peerId, current.id);
});

async function udpPeer(t) {
  const peer = dgram.createSocket('udp4');
  peer.bind(0, '127.0.0.1'); await once(peer, 'listening'); t.after(() => peer.close());
  return peer;
}
async function datagram(peer, bytes, port) {
  await new Promise((resolve, reject) => peer.send(bytes, port, '127.0.0.1', error => error ? reject(error) : resolve()));
}

test('UDP ignores other peers and matches complete frames only within each independent datagram', { timeout: 10000 }, async t => {
  const service = createIpControlService(); t.after(service.dispose);
  const selected = await udpPeer(t), other = await udpPeer(t);
  const { sessionId } = await service.connect({ mode: 'udp', host: '127.0.0.1', port: selected.address().port });
  const { localPort } = service.read();
  assert.equal((await service.send({ sessionId, hex: hex(QUERY) })).ok, true);
  await datagram(other, Buffer.concat([ACK, RESULT]), localPort);
  for (const bytes of [ACK.subarray(0, 2), ACK.subarray(2)]) await datagram(selected, bytes, localPort);
  await until(() => service.read().entries.length === 3);
  assert.equal(service.read().transactions[0].status, 'waiting');
  assert.deepEqual(service.read().entries.map(row => row.hex), [hex(QUERY), hex(ACK.subarray(0, 2)), hex(ACK.subarray(2))]);
  await datagram(selected, Buffer.concat([ACK, RESULT]), localPort);
  await until(() => service.read().transactions[0].status === 'result');
  assert.equal(service.read().transactions[0].ackRecordId, 4);
  assert.equal(service.read().transactions[0].rxRecordId, 4);
  assert.equal(service.read().status, 'ready');
});

test('UDP reusing a bound tuple cannot associate delayed responses, while the same port with a different remote is independent', { timeout: 10000 }, async t => {
  const service = createIpControlService(); t.after(service.dispose);
  const selected = await udpPeer(t), other = await udpPeer(t);
  const start = (remote, localPort = 0) => service.connect({ mode: 'udp', host: '127.0.0.1', port: remote.address().port, localPort });
  const first = await start(selected);
  const { localPort } = service.read();
  assert.equal((await service.send({ sessionId: first.sessionId, hex: hex(CHANGE) })).ok, true);
  assert.equal(service.disconnect(first).ok, true);
  await new Promise(resolve => setImmediate(resolve));
  const reused = await start(selected, localPort);
  assert.equal(reused.ok, true);
  assert.equal((await service.send({ sessionId: reused.sessionId, hex: hex(CHANGE) })).ok, true);
  await datagram(selected, Buffer.concat([ACK, DONE]), localPort);
  await until(() => service.read().entries.length === 2);
  assert.equal(service.read().transactions[0].status, 'ambiguous');
  assert.equal(service.read().transactions[0].ackRecordId, 0);
  assert.equal(service.disconnect(reused).ok, true);
  await new Promise(resolve => setImmediate(resolve));
  const fresh = await start(other, localPort);
  assert.equal(fresh.ok, true);
  assert.equal((await service.send({ sessionId: fresh.sessionId, hex: hex(CHANGE) })).ok, true);
  await datagram(other, Buffer.concat([ACK, DONE]), localPort);
  await until(() => service.read().transactions[0].status === 'completed');
});
