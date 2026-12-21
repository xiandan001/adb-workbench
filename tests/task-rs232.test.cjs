const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { compileQuery, runSerialQuery, validateSerialPlan } = require('../electron/lib/task-rs232.cjs');
const { createSerialService } = require('../electron/lib/serial-service.cjs');

class MockPort extends EventEmitter {
  writes = [];
  reply = null;
  isOpen = false;
  open(done) { this.isOpen = true; done(); }
  close(done) { this.isOpen = false; this.emit('close'); done(); }
  write(bytes, done) { this.writes.push(bytes.toString('hex')); this.reply?.(this); done(); }
  drain(done) { done(); }
}

const step = (rs232CommandId = 'lango-005') => ({ id: 'query', label: 'Read power', type: 'rs232Query', rs232CommandId });
function tclResponse(body) {
  let crc = 0xffff;
  for (const value of Buffer.from(body, 'hex')) {
    crc ^= value << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return Buffer.from(body + crc.toString(16).padStart(4, '0'), 'hex');
}

test('allowlisted RS232 stress uses standard count/duration schedules without a combined send cap', () => {
  const ids = require('../electron/lib/task-rs232-queries.json');
  assert.ok(ids.every(id => compileQuery(id)));
  assert.equal(compileQuery('tcl-015').hex, 'AA0657002395');
  assert.equal(compileQuery('lango-099').hex, 'FE08584248434D440237CF');
  for (const id of ['lango-001', 'lango-045', 'tcl-001', 'tcl-044', 'custom-b', '']) assert.equal(compileQuery(id), null);
  const script = { mode: 'stress', loop: { count: 2, intervalMs: 1000 }, steps: [step()] };
  assert.equal(validateSerialPlan(script).serialOnly, true);
  for (const [loop, attempts] of [[{ count: 1, durationMs: 1000 }, 1], [{ count: 101, intervalMs: 0 }, 101],
    [{ count: 250, intervalMs: 61000 }, 250], [{ count: 0, durationMs: 1000, intervalMs: 10 }, null], [{ count: 0 }, 1]]) {
    assert.equal(validateSerialPlan({ ...script, loop }).commands[0].attempts, attempts);
  }
  for (const loop of [{ count: -1 }, { count: 100.5 }, { intervalMs: -1 }, { intervalMs: 600001 }, { durationMs: 86400001 }]) {
    assert.throws(() => validateSerialPlan({ ...script, loop }), error => error.code === 'TASK_RS232_LIMIT');
  }
  assert.throws(() => validateSerialPlan({ ...script, steps: [step('tcl-001')] }), error => error.code === 'TASK_RS232_QUERY');
});

test('exclusive existing COM lease sends exact allowed bytes; ACK is not pass and final result keeps raw records', async t => {
  const port = new MockPort();
  const service = createSerialService({ listPorts: async () => [], createPort: () => port });
  t.after(() => service.dispose());
  const { sessionId } = await service.connect({ path: 'COM7' });
  assert.throws(() => service.reserveProtocolTask('stale'));
  const lease = service.reserveProtocolTask(sessionId);
  assert.equal(service.protocolTaskConnection().busy, true);
  await assert.rejects(service.send({ sessionId, mode: 'hex', content: '00', lineEnding: 'none' }));
  assert.throws(() => service.clear());
  await assert.rejects(lease.send({ commandId: 'lango-005', hex: '0000' }));
  assert.deepEqual(port.writes, []);
  port.reply = device => { device.emit('data', tclResponse('AB050A')); };
  let finished = false;
  const pending = runSerialQuery(lease, 'tcl-007').then(result => { finished = true; return result; });
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(finished, false);
  port.emit('data', tclResponse('AB077B0201'));
  const result = await pending;
  assert.equal(result.status, 'pass');
  assert.match(result.output, /TX: AA067A00532F/);
  assert.match(result.output, /ACK: AB050ADF4E/);
  assert.match(result.output, /RX: AB077B0201/);
  assert.equal(port.writes.length, 1);
  lease.release();
  assert.equal(service.protocolTaskConnection().busy, false);
});

test('cancel, disconnect and unverified results are never promoted to PASS', async t => {
  const port = new MockPort();
  const service = createSerialService({ listPorts: async () => [], createPort: () => port });
  t.after(() => service.dispose());
  const { sessionId } = await service.connect({ path: 'COM7' });
  const lease = service.reserveProtocolTask(sessionId);
  const abort = new AbortController(); abort.abort();
  assert.equal((await runSerialQuery(lease, 'lango-005', abort.signal)).status, 'cancelled');
  assert.equal(port.writes.length, 0);
  const pending = runSerialQuery(lease, 'lango-005');
  await service.disconnect();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.stopRun, true);
  assert.equal(port.writes.length, 1);
  lease.release();
});

test('read-only preflight sees only requested command keys already quarantined by the pinned session', async t => {
  const port = new MockPort();
  const service = createSerialService({ listPorts: async () => [], createPort: () => port });
  t.after(() => service.dispose());
  const { sessionId } = await service.connect({ path: 'COM7' });
  const command = { sessionId, mode: 'hex', content: compileQuery('lango-005').hex, lineEnding: 'none', protocolCommandId: 'lango-005' };
  await service.send(command);
  assert.equal(service.protocolTaskConnection(['lango-005']).busy, true);
  await service.send(command); // Same-key overlap quarantines both unconfirmed exchanges.
  assert.deepEqual(service.protocolTaskConnection(['lango-043', 'lango-005', 'lango-005']).blockedCommandIds, ['lango-005']);
  assert.deepEqual(service.protocolTaskConnection(['lango-043']).blockedCommandIds, []);
  assert.equal(port.writes.length, 2);
  const lease = service.reserveProtocolTask(sessionId);
  assert.equal((await runSerialQuery(lease, 'lango-005')).status, 'ambiguous');
  assert.equal(port.writes.length, 2);
  lease.release();
  await service.disconnect();
  await service.connect({ path: 'COM7' });
  assert.deepEqual(service.protocolTaskConnection(['lango-005']).blockedCommandIds, []);
  assert.equal(port.writes.length, 2);
});

test('real stress worker archives raw attempts and stops remaining rounds on protocol timeout', { timeout: 12000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'task-rs232-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const worker = new Worker(require.resolve('../electron/lib/task-center-worker.cjs'), { workerData: { defaultArtifactBaseDir: dir } });
  t.after(() => worker.terminate());
  let calls = 0;
  const final = new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('message', message => {
      if (message.type === 'workerError') reject(new Error(message.error));
      if (message.type === 'bridge:request') {
        calls++;
        const ok = message.action === 'rs232Query' && message.payload.stepId === 'query' && calls === 1;
        const result = ok ? { ok: true, status: 'pass', output: 'PASS\nTX: FE08\nRX: FE09' }
          : { ok: false, status: 'timeout', stopRun: true, error: 'timeout', output: 'timeout\nTX: FE08' };
        worker.postMessage({ type: 'bridge:response', id: message.id, ok: true, result });
      }
      if (message.type === 'done') resolve(message.task);
    });
  });
  worker.postMessage({ action: 'run', task: { id: 'rs232-worker-test', scriptName: 'RS232', status: 'queued', artifactBaseDir: dir,
    continueOnError: true, concurrency: 1, completedSteps: 0, failedSteps: 0, totalSteps: 3, serialTarget: { path: 'COM7', serialOnly: true },
    script: { mode: 'stress', name: 'RS232', steps: [step()], loop: { count: 3, intervalMs: 1000 }, acceptance: { minSuccessRate: 100 } },
    deviceRuns: [{ deviceId: 'RS232 COM7', steps: [] }] } });
  const result = await final;
  assert.equal(calls, 2);
  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'timeout');
  const report = JSON.parse(await fs.readFile(result.stressResultPath, 'utf8'));
  assert.deepEqual(report.devices[0].rounds.map(round => round.steps[0].rs232Outcome), ['pass', 'timeout']);
  const firstEvidence = await fs.readFile(result.deviceRuns[0].steps[0].artifact, 'utf8');
  assert.match(firstEvidence, /TX: FE08\nRX: FE09/);
});

test('a duration-only RS232 run completes without waiting out an interval longer than the deadline', { timeout: 10000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'task-rs232-duration-'));
  const worker = new Worker(require.resolve('../electron/lib/task-center-worker.cjs'), { workerData: { defaultArtifactBaseDir: dir } });
  t.after(async () => { await worker.terminate(); await fs.rm(dir, { recursive: true, force: true }); });
  let calls = 0;
  const final = new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('message', message => {
      if (message.type === 'workerError') reject(new Error(message.error));
      if (message.type === 'bridge:request') {
        if (message.action !== 'rs232Query') return reject(new Error(`Unexpected bridge action ${message.action}`));
        calls++;
        worker.postMessage({ type: 'bridge:response', id: message.id, ok: true, result: { ok: true, status: 'pass', output: 'PASS' } });
      }
      if (message.type === 'done') resolve(message.task);
    });
  });
  worker.postMessage({ action: 'run', task: { id: 'rs232-duration', scriptName: 'RS232', status: 'queued', artifactBaseDir: dir,
    continueOnError: false, concurrency: 1, completedSteps: 0, failedSteps: 0, totalSteps: 1, serialTarget: { path: 'TEST', serialOnly: true },
    script: { mode: 'stress', name: 'RS232', steps: [step()], loop: { count: 0, durationMs: 300, intervalMs: 61000 }, acceptance: { minSuccessRate: 100 } },
    deviceRuns: [{ deviceId: 'RS232 TEST', steps: [] }] } });
  const result = await final;
  assert.equal(result.status, 'success');
  assert.equal(calls, 1);
  assert.equal(result.deviceRuns[0].completedRounds, 1);
});

test('ACK alone is unverified, never PASS or an execution failure, in worker, matrix, lab and export', async t=>{
  const {outcomeCounts}=require('../electron/lib/rs232-task-outcomes.mjs');
  const {taskMatrixStepStatus}=await import('../src/shared/taskResultMatrix.js');
  const {project}=require('../electron/lib/lab-dashboard.cjs');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'task-ack-summary-'));
  const worker=new Worker(require.resolve('../electron/lib/task-center-worker.cjs'),{workerData:{defaultArtifactBaseDir:dir}});
  t.after(async()=>{await worker.terminate();await fs.rm(dir,{recursive:true,force:true});});
  for(const mode of ['replay','stress']){
    const final=new Promise((resolve,reject)=>{
      const response=message=>{
        if(message.type==='workerError')reject(Error(message.error));
        if(message.type==='bridge:request')worker.postMessage({type:'bridge:response',id:message.id,ok:true,
          result:{ok:false,status:'acknowledged',stopRun:false,error:'ACK',output:'ACK'}});
        if(message.type==='done'){worker.off('message',response);resolve(message.task);}
      };
      worker.once('error',reject);
      worker.on('message',response);
    });
    const steps=mode==='stress'?[step()]:[step(),{...step(),id:'not-reached'}];
    worker.postMessage({action:'run',task:{id:'task-40-'+(mode==='stress'?'abc':'def'),scriptName:'ACK',status:'queued',
      artifactBaseDir:dir,continueOnError:false,concurrency:1,completedSteps:0,failedSteps:0,totalSteps:2,
      serialTarget:{path:'MOCK',serialOnly:true},deviceRuns:[{deviceId:'RS232 MOCK',steps:[]}],
      script:{mode,name:'ACK',steps,loop:{count:2,continueOnError:false},acceptance:{failurePolicy:'min-rate',minSuccessRate:0}}}});
    const task=await final;
    assert.notEqual(task.status,'success');
    assert.equal(task.failedSteps,0);
    assert.equal(task.unverifiedSteps,1);
    assert.equal(taskMatrixStepStatus(task.deviceRuns[0].steps[0]),'unverified');
    const counts=outcomeCounts(task);
    assert.deepEqual(counts,{unit:mode==='stress'?'rounds':'steps',passed:0,failed:0,unknown:1,cancelled:0,notRun:1});
    assert.deepEqual(project({station:'qa',id:task.id,status:task.status,counts}).counts,counts);
    if(mode==='stress'){
      assert.equal(task.stressSummary.passed,false);
      const report=JSON.parse(await fs.readFile(task.stressResultPath,'utf8'));
      assert.equal(report.summary.unverifiedRounds,1);
      assert.equal(report.devices[0].rounds[0].status,'unverified');
      assert.equal(report.devices[0].rounds[0].steps[0].status,'unverified');
    }
  }
  assert.deepEqual(outcomeCounts({totalSteps:4,failedSteps:1,unverifiedSteps:1,cancelledSteps:1}),
    {unit:'steps',passed:0,failed:1,unknown:1,cancelled:1,notRun:1});
});
