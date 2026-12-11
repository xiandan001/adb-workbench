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

test('read-only IP query compiler rejects write/custom opcodes and accepts ordinary long stress settings', () => {
  assert.equal(cmds[0].hex,'FE08584248434D440208CF');
  for (const id of ['lango-002', '__proto__', 'aaaa', 'custom-sample']) assert.throws(() => validateIpPlan({steps:[{...step,ipCommandId:id}]}));
  assert.throws(() => validateIpPlan({steps:[step,step]}));
  assert.equal(validateIpPlan({...script, mode:'stress',loop:{count:101,intervalMs:0}})[0].attempts,101);
  assert.equal(validateIpPlan({...script, mode:'stress',loop:{count:0,durationMs:60000,intervalMs:65000}})[0].attempts,null);
  assert.throws(() => validateIpPlan({...script,mode:'stress',loop:{count:2.5}}),{code:'TASK_IP_LIMIT'});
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
  assert.deepEqual([result.transactions[0].commandId,result.transactions[0].protocol,result.transactions[0].rule.kind,
    result.transactions[0].tx,result.transactions[0].rx],['lango-005','xbhcmd','range','FE08584248434D440208CF','FE09584248434D44020801CF']);
  assert.equal(result.transactions[0].actualValue,1);
  await assert.rejects(lease.send('q','lango-005'));
  assert.deepEqual(f.sent.map(b=>b.toString('hex')),['fe08584248434d440208cf']);
  lease.release();
});
test('TCP fixed-round lease sends 101 checked queries and rejects a further send', async t => {
  const f = await fixture(t,'tcp-client',socket=>socket.emit('data',valid));
  const [command] = validateIpPlan({...script,mode:'stress',loop:{count:101,intervalMs:0}});
  const target = f.svc.taskTarget(), lease = f.svc.reserveTask(target,[command]);
  for (let i = 0; i < 101; i++) assert.equal((await runIpQuery(lease,step)).status,'pass');
  await assert.rejects(lease.send(step.id,step.ipCommandId),{code:'TASK_IP_QUERY'});
  assert.equal(f.sent.length,101);
  lease.release();
});
test('TCP duration-only lease is pinned, validates tickets and never sends after abort or release', async t => {
  const f = await fixture(t,'tcp-client',socket=>socket.emit('data',valid));
  const target = f.svc.taskTarget();
  const command = {...cmds[0],attempts:null};
  for (const attempts of [undefined,0,-1,Infinity,2.5]) assert.throws(() => f.svc.reserveTask(target,[{...command,attempts}]),{code:'TASK_IP_QUERY'});
  assert.throws(() => f.svc.reserveTask(target,[command,command]),{code:'TASK_IP_QUERY'});
  assert.throws(() => f.svc.reserveTask(target,[{...command,hex:'00'}]),{code:'TASK_IP_QUERY'});
  const lease = f.svc.reserveTask(target,[command]);
  assert.throws(() => f.svc.reserveTask(target,[command]),{code:'TASK_IP_BUSY'});
  await assert.rejects(lease.send('other',step.ipCommandId),{code:'TASK_IP_QUERY'});
  await assert.rejects(lease.send(step.id,'lango-002'),{code:'TASK_IP_QUERY'});
  for (let i = 0; i < 3; i++) assert.equal((await runIpQuery(lease,step)).status,'pass');
  const controller = new AbortController(); controller.abort();
  await assert.rejects(lease.send(step.id,step.ipCommandId,controller.signal),{code:'TASK_IP_CHANGED'});
  lease.release();
  await assert.rejects(lease.send(step.id,step.ipCommandId),{code:'TASK_IP_CHANGED'});
  assert.deepEqual(f.sent.map(bytes=>bytes.toString('hex')),Array(3).fill(command.hex.toLowerCase()));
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
  assert.equal(result.transactions[0].ack,'AB050ADF4E'); assert.equal(result.transactions[0].rx,response.subarray(5).toString('hex').toUpperCase());
  assert.equal(result.transactions[0].protocol,'tcl');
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
  assert.throws(() => f.svc.reserveTask(target,[{...cmds[0],attempts:null}]),{code:'TASK_IP_UDP_AMBIGUOUS'});
  const lease = f.svc.reserveTask(target,cmds);
  assert.equal((await runIpQuery(lease,step)).status,'pass');
  assert.equal(f.svc.read().transactions[0].rxRecordId,3);
  lease.release();
  assert.throws(() => f.svc.reserveTask(f.svc.taskTarget(),cmds),{code:'TASK_IP_UDP_AMBIGUOUS'});
  f.svc.disconnect({sessionId:target.sessionId}); await f.open();
  assert.throws(() => f.svc.reserveTask(f.svc.taskTarget(),cmds),{code:'TASK_IP_UDP_AMBIGUOUS'});
  assert.equal(f.sent.length,1);
});

test('offline review of a real worker stress record keeps the exact IP transaction from an evicted failed round', {timeout:20000}, async t => {
  const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const { Worker } = require('node:worker_threads');
  const base = path.resolve(os.tmpdir()), dir = await fs.mkdtemp(path.join(base, 'awb-ip-review-'));
  t.after(async()=>{ assert.equal(path.dirname(dir),base); await fs.rm(dir,{recursive:true,force:true}); });
  const count = 23, bad = Buffer.from(valid); bad[bad.length - 2] = 255;
  let written = 0;
  const f = await fixture(t,'tcp-client', socket=>{ socket.emit('data',written++ ? valid : bad); });
  const lease = f.svc.reserveTask(f.svc.taskTarget(),cmds.map(command=>({...command,attempts:count})));
  const worker = new Worker(require.resolve('../electron/lib/task-center-worker.cjs'),{workerData:{defaultArtifactBaseDir:dir}});
  t.after(()=>worker.terminate());
  const done = new Promise((resolve,reject)=>{
    worker.once('error',reject);
    worker.on('message',async m=>{
      try {
        if (m.type === 'done') return resolve(m.task);
        if (m.type !== 'bridge:request') return;
        assert.equal(m.action,'ipControlQuery');
        worker.postMessage({type:'bridge:response',id:m.id,ok:true,result:await runIpQuery(lease,step)});
      } catch (err) { reject(err); }
    });
  });
  worker.postMessage({action:'run',task:{id:'task-597-a1',scriptName:'ip review',artifactBaseDir:dir,concurrency:1,
    createdAt:new Date().toISOString(),completedSteps:0,failedSteps:0,totalSteps:count,ipTarget:{protocolOnly:true},
    script:{mode:'stress',steps:[step],loop:{count,intervalMs:0,continueOnError:true},acceptance:{minSuccessRate:100}},
    deviceRuns:[{deviceId:'IP fixture',steps:[]}]}});
  const finished = await done;
  assert.equal(finished.deviceRuns[0].stressRounds.length,20);
  assert.equal(finished.deviceRuns[0].stressRounds[0].index,4);
  lease.release(); f.svc.dispose(); // No device or socket exists during review.
  const record = JSON.parse(await fs.readFile(finished.runResultPath,'utf8'));
  const reviewed = require('../electron/lib/task-protocol-review.cjs').reviewRecord(record);
  assert.equal(reviewed.summary.failedRounds,1); assert.equal(reviewed.summary.totalRounds,count);
  const [failure] = reviewed.failures;
  const e = reviewed.transactions.find(tx=>tx.round === failure.round && tx.targetIndex === failure.targetIndex && tx.stepId === failure.stepId);
  assert.equal(e.round,1); assert.equal(e.status,'fail'); assert.equal(e.commandId,'lango-005');
  assert.equal(e.rule.max,2); assert.equal(e.actualValue,255); assert.equal(e.tx,cmds[0].hex); assert.equal(e.rx,bad.toString('hex').toUpperCase());
  assert.equal(written,count,'review did not replay any command');
});
