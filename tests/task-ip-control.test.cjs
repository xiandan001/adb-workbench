const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createIpControlService } = require('../electron/lib/ip-control-service.cjs');
const { validateIpPlan, runIpQuery, checkIpTarget, protocolOnly } = require('../electron/lib/task-ip-control.cjs');
const { inspectTaskRun } = require('../electron/lib/task-preflight.cjs');

const step = { type:'ipControlQuery', id:'q', ipCommandId:'lango-005' };
const script = {steps:[step]}, cmds = validateIpPlan(script);
const valid = Buffer.from('fe09584248434d44020801cf', 'hex');
async function fixture(t, mode, onWrite) {
  let socket; const sent = [];
  const create = () => {
    socket = Object.assign(new EventEmitter(), {connect(){},destroy(){},write(data, callback) {
      sent.push(Buffer.from(data)); onWrite?.(socket, data); callback();
    }});
    return socket;
  };
  const svc = createIpControlService({createSocket:create,createServer:create,createUdp:create});
  t.after(svc.dispose);
  const args = {mode, host:'192.0.2.41',port:8192};
  async function open() {
    const p = svc.connect(args);
    socket.emit({'udp':'ready','tcp-server':'listening','tcp-client':'connect'}[mode], 41000);
    assert.ok((await p).ok);
  }
  await open();
  return {svc, sent, open, get socket() { return socket; }};
}

test('read-only IP query compiler never accepts write/custom opcodes and enforces count budget', () => {
  assert.equal(cmds[0].hex,'FE08584248434D440208CF');
  for (const id of ['lango-002', '__proto__', 'aaaa', 'custom-sample']) assert.throws(() => validateIpPlan({steps:[{...step,ipCommandId:id}]}));
  assert.throws(() => validateIpPlan({steps:[step,step]}));
  assert.throws(() => validateIpPlan({...script, mode:'stress',loop:{count:101}}));
  assert.equal(protocolOnly([step,{type:'delay'},{type:'rs232Query'}]), true);
});
test('TCP task pins target, accepts early fragmented RX, shows original bytes; no retries or arbitrary payloads', async t => {
  const f = await fixture(t, 'tcp-client', socket => { socket.emit('data',valid.subarray(0,4)); socket.emit('data',valid.subarray(4)); });
  const target = f.svc.taskTarget(), lease = f.svc.reserveTask(target,cmds);
  assert.equal(f.sent.length,0);
  assert.equal((await f.svc.send({sessionId:target.sessionId,hex:'00'})).code,'SEND_BUSY');
  await assert.rejects(lease.send('q','lango-002'));
  const result = await runIpQuery(lease,step);
  assert.equal(result.status,'pass'); assert.match(result.output,/RX: FE09584248434D44020801CF/);
  await assert.rejects(lease.send('q','lango-005'));
  assert.deepEqual(f.sent.map(b=>b.toString('hex')),['fe08584248434d440208cf']);
  lease.release();
});
test('TCP server preflight and lease require the same peer, not just the same listener', async t => {
  const f = await fixture(t,'tcp-server');
  const getIpTarget = () => f.svc.taskTarget();
  assert.equal((await inspectTaskRun({script},{getIpTarget})).ok,false);
  f.socket.emit('peer',{peerId:'one',peerHost:'192.0.2.2',peerPort:5000});
  const first = await inspectTaskRun({script},{getIpTarget});
  assert.equal(first.ok,true);
  const lease = f.svc.reserveTask(first.ipTarget,cmds);
  f.socket.emit('leave','one'); f.socket.emit('peer',{peerId:'two',peerHost:'192.0.2.2',peerPort:5000});
  assert.equal(lease.isCurrent(),false);
  assert.equal((await runIpQuery(lease, step)).ok,false);
  assert.equal(f.sent.length,0);
  lease.release(); assert.notEqual((await inspectTaskRun({script},{getIpTarget})).fingerprint,first.fingerprint);
});
test('TCL coalesced ACK and final reply in one TCP chunk are validated independently', async t => {
  const packet = Buffer.from('AB050ADF4EAB077B1701', 'hex');
  let crc = 65535;
  for (const value of packet.subarray(5)) {
    crc ^= value << 8;
    for (let i=0; i<8; i++) crc=((crc<<1) ^ (crc&0x8000 ? 0x1021 : 0)) & 65535;
  }
  const response = Buffer.concat([packet,Buffer.from([crc >>> 8,crc & 255])]);
  const s = {...step,ipCommandId:'tcl-007'}, plan = validateIpPlan({steps:[s]});
  const f = await fixture(t, 'tcp-client', socket => socket.emit('data',response));
  const lease = f.svc.reserveTask(f.svc.taskTarget(),plan), result = await runIpQuery(lease,s);
  assert.equal(result.status,'pass'); assert.match(result.output,/ACK: /); assert.match(result.output,/RX: /);
  lease.release();
});
test('UDP success requires one full datagram, duplicate-risk round or tuple reuse is rejected', async t => {
  const f = await fixture(t,'udp', socket => {
    const peer = { address:'192.0.2.41', port:8192 };
    socket.emit('datagram',valid,{ ...peer, address:'192.0.2.42' });
    socket.emit('datagram',valid,{ ...peer, port:8193 });
    socket.emit('datagram', valid.subarray(0,4), peer); socket.emit('datagram', valid.subarray(4), peer); socket.emit('datagram',valid,peer);
  });
  const target = f.svc.taskTarget();
  assert.throws(() => checkIpTarget(target,[{...cmds[0],attempts:2}]),{code:'TASK_IP_UDP_AMBIGUOUS'});
  const lease = f.svc.reserveTask(target,cmds);
  assert.equal((await runIpQuery(lease,step)).status,'pass');
  assert.equal(f.svc.read().transactions[0].rxRecordId,3);
  lease.release();
  assert.throws(() => f.svc.reserveTask(f.svc.taskTarget(),cmds),{code:'TASK_IP_UDP_AMBIGUOUS'});
  f.svc.disconnect({sessionId:target.sessionId}); await f.open();
  assert.throws(() => f.svc.reserveTask(f.svc.taskTarget(),cmds),{code:'TASK_IP_UDP_AMBIGUOUS'});
  assert.equal(f.sent.length,1);
});
