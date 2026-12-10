const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateSerialPlan } = require('../electron/lib/task-rs232.cjs');
const { normalizeReadback, runReadbackCase } = require('../electron/lib/task-rs232-readback.cjs');
const { inspectTaskRun } = require('../electron/lib/task-preflight.cjs');
const action = n => ({ id: 'lango-042', hex: `FE09584248434D440303${n.toString(16).padStart(2, '0').toUpperCase()}CF` });
const tableStep = () => ({ type: 'rs232Query', id: 'step', rs232CommandId: 'lango-042', rs232Command: action(0),
  rs232Readback: { queryId: 'lango-043', format: 'byte', rows: [0, 1, 50, 99, 100].map(n => ({ action: action(n), expected: String(n) })) } });
const stress = count => ({ mode: 'stress', steps: [tableStep()], loop: { count, intervalMs: 1000, durationMs: 0 } });
function fakeLease(makeRead, makeWrite) {
  const calls = []; let current = true;
  return { calls, isCurrent: () => current, disconnect: () => { current = false; }, send(query) { calls.push(query); return calls.length; },
    read(index) {
      const isRead = index === 2;
      return (isRead ? makeRead?.() : makeWrite?.()) || { transaction: { writeState: 'written', txRecordId: 1, replyCheck: { status: 'pass' }, status: 'matched' },
        tx: { hex: calls[index - 1].hex }, rx: { hex: isRead ? 'FE09584248434D44020332CF' : 'FE09584248434D44030301CF' } };
    } };
}

test('each parameter row consumes a distinct reviewed write and read ticket against the existing send cap', async () => {
  const plan = validateSerialPlan(stress(10));
  assert.equal(plan.commands.length, 10);
  assert.equal(new Set(plan.commands.map(c => c.stepId)).size, 10);
  assert.equal(plan.commands.filter(c => c.requiresConfirmation).length, 5);
  assert.ok(plan.commands.every(c => c.attempts === 10));
  assert.throws(() => validateSerialPlan(stress(11)), { code: 'TASK_RS232_LIMIT' });
  const script = stress(1); script.steps.push({ type: 'rs232Query', id: 'step:case:1:read', rs232CommandId: 'lango-043' });
  assert.throws(() => validateSerialPlan(script), { code: 'TASK_RS232_STEP_IDS' });
  const result = await inspectTaskRun({ script: stress(1), deviceIds: [], serialSessionId: 's' }, {
    getSerialConnection: async () => ({ status: 'connected', sessionId: 's', path: 'TEST' }), listDevices: () => [] });
  assert.ok(result.ok); assert.equal(result.rs232Commands.length, 10);
  assert.ok(result.rs232Commands.every(c => c.stepIndex === 0)); assert.equal(result.rs232Commands[9].caseNumber, 5);
});

test('reject non-read queries, unsafe actions, malformed expected values, and arbitrary fields throughout readback plan', () => {
  const invalid = edit => { const step = tableStep(); edit(step); assert.throws(() => normalizeReadback(step), { code: 'TASK_RS232_READBACK' }); };
  invalid(step => { step.rs232Readback.queryId = 'lango-042'; });
  invalid(step => { step.rs232Readback.rows[0].action = { id: 'lango-007', hex: 'FE08584248434D440105CF' }; });
  invalid(step => { step.rs232Readback.rows[0].action = action(255); });
  invalid(step => { step.rs232Readback.rows[0].expected = '-1'; });
  invalid(step => { step.rs232Readback.rows[0].confirmed = true; });
  invalid(step => { step.rs232Readback.rows = Array(51).fill(step.rs232Readback.rows[0]); });
});

test('compare only final correlated readback evidence, include both frames and never retry the action', async () => {
  const step = tableStep(); const pass = fakeLease();
  const result = await runReadbackCase(pass, step, 2);
  assert.equal(result.status, 'pass'); assert.equal(result.observation.actual, '50');
  assert.deepEqual(pass.calls.map(c => c.stepId), ['step:case:3:write', 'step:case:3:read']);
  assert.match(result.output, /RX: FE09584248434D44020332CF/);
  const mismatch = await runReadbackCase(fakeLease(), step, 1);
  assert.equal(mismatch.status, 'fail'); assert.equal(mismatch.observation.expected, '1'); assert.equal(mismatch.observation.actual, '50');
  const [write, read] = mismatch.transactions;
  assert.equal(write.role,'action'); assert.equal(read.role,'readback'); assert.equal(read.commandId,'lango-043');
  assert.equal(read.status,'pass','the wire frame is valid'); assert.equal(read.caseStatus,'fail','readback value differs');
  assert.equal(read.expected,'1'); assert.equal(read.actual,'50'); assert.equal(read.rx,'FE09584248434D44020332CF');
  const timeout = () => ({ transaction: { writeState: 'written', txRecordId: 2, status: 'timeout' }, tx: { hex: '00' } });
  const unknown = fakeLease(timeout); const missing = await runReadbackCase(unknown, step, 2);
  assert.equal(missing.status, 'unverified'); assert.equal(missing.stopRun, true); assert.equal(unknown.calls.length, 2);
  const noWriteAck = fakeLease(undefined, timeout); const noRead = await runReadbackCase(noWriteAck, step, 2);
  assert.equal(noWriteAck.calls.length, 2); assert.equal(noRead.status, 'pass'); assert.equal(noRead.observation.actionStatus, 'timeout');
  assert.equal(noWriteAck.calls.filter(command => command.requiresConfirmation).length, 1);
  const disconnected = fakeLease(undefined, () => ({ transaction: { status: 'session-ended', writeState: 'written', txRecordId: 1 }, tx: { hex: '00' } }));
  assert.equal((await runReadbackCase(disconnected, step, 2)).observation.readStatus, 'not-run'); assert.equal(disconnected.calls.length, 1);
});

test('frontend parameter table accepts typed catalog bounds, forms canonical wire values, supports pasted rows, and rejects partial drafts', async () => {
  const { taskProtocolRows } = await import('../src/shared/taskRs232Picker.js');
  const { parseCaseInput, suggestReadback, validReadbackDraft } = await import('../src/shared/taskRs232Readback.js');
  const rows = taskProtocolRows(undefined, 'zh-CN'); const volume = rows.find(row => row.id === 'lango-042');
  assert.equal(suggestReadback(volume, rows), 'lango-043');
  assert.deepEqual(parseCaseInput('0 | 0\n1\t1\n50 | 50\n99 | 99\n100 | 100', volume, 'byte', 'stress').rows, tableStep().rs232Readback.rows);
  assert.equal(parseCaseInput('0 | 0\n101 | 101', volume, 'byte').error, 2);
  const sample = tableStep(); assert.ok(validReadbackDraft(sample)); sample.rs232Readback.rows[0].expected = ''; assert.equal(validReadbackDraft(sample), false);
});

test('an actual serial lease sends the reviewed write and query once and compares the device-reported byte', async t => {
  const { EventEmitter } = require('node:events');
  const { createSerialService } = require('../electron/lib/serial-service.cjs');
  const frames = [];
  class FixturePort extends EventEmitter {
    open(done) { this.isOpen = true; done(); }
    close(done) { this.isOpen = false; this.emit('close'); done(); }
    write(bytes, done) {
      const hex = bytes.toString('hex').toUpperCase(); frames.push(hex);
      this.emit('data', Buffer.from(frames.length === 1 ? 'FE0A584248434D4403031401CF' : 'FE09584248434D4402030FCF', 'hex')); done();
    }
    drain(done) { done(); }
  }
  const svc = createSerialService({ listPorts: async () => [], createPort: () => new FixturePort() });
  t.after(() => svc.dispose());
  const step = tableStep(); step.rs232Readback.rows = [{ action: action(20), expected: '20' }];
  const { sessionId } = await svc.connect({ path: 'FAKE_ONLY' }); const plan = validateSerialPlan({ steps: [step] });
  const lease = svc.reserveProtocolTask(sessionId, plan.commands); t.after(() => lease.release());
  const result = await runReadbackCase(lease, step, 0);
  assert.deepEqual(frames, [action(20).hex, 'FE08584248434D440203CF']); assert.equal(result.status, 'fail');
  assert.equal(result.observation.actionStatus, 'pass'); assert.equal(result.observation.actual, '15');
  await runReadbackCase(lease, step, 0); assert.equal(frames.length, 2, 'exhausted tickets cannot send again');
});

test('worker records each case in the result matrix and archives all attempted row evidence, including a missing read', { timeout: 15000 }, async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const { Worker } = require('node:worker_threads');
  const root = path.resolve(os.tmpdir()), dir = await fs.mkdtemp(path.join(root, 'awb-case-table-'));
  const worker = new Worker(require.resolve('../electron/lib/task-center-worker.cjs'), { workerData: { defaultArtifactBaseDir: dir } });
  t.after(async () => { await worker.terminate(); assert.equal(path.dirname(dir), root); await fs.rm(dir, { recursive: true, force: true }); });
  const step = tableStep(), seen = [];
  const final = new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('message', async m => {
      if (m.type === 'done') resolve(m.task);
      if (m.type !== 'bridge:request') return;
      try {
        assert.equal(m.action, 'rs232Query'); assert.equal(m.payload.stepId, step.id); seen.push(m.payload.caseIndex);
        const n = m.payload.caseIndex;
        const lease = fakeLease(n === 2 ? () => ({ transaction: { writeState: 'written', txRecordId: 1, status: 'timeout' }, tx: { hex: '00' } }) : undefined);
        const result = await runReadbackCase(lease, step, n);
        worker.postMessage({ type: 'bridge:response', id: m.id, ok: true, result });
      } catch (error) { reject(error); }
    });
  });
  worker.postMessage({ action: 'run', task: { id: 'table-worker-test', scriptName: 'table', status: 'queued', artifactBaseDir: dir, continueOnError: true,
    concurrency: 1, completedSteps: 0, failedSteps: 0, totalSteps: 1, serialTarget: { path: 'MOCK', serialOnly: true },
    script: { mode: 'replay', name: 'table', steps: [step] }, deviceRuns: [{ deviceId: 'RS232 MOCK', steps: [] }] } });
  const done = await final;
  assert.deepEqual(seen, [0, 1, 2]); assert.equal(done.status, 'failed');
  const completed = done.deviceRuns[0].steps[0];
  assert.deepEqual(completed.rs232Cases.map(r => [r.index, r.status, r.actual]), [[1, 'fail', '50'], [2, 'fail', '50'], [3, 'unverified', null]]);
  const evidence = await fs.readFile(completed.artifact, 'utf8');
  assert.match(evidence, /FE09584248434D44020332CF/); assert.ok(evidence.includes('UNVERIFIED'));
  const record = JSON.parse(await fs.readFile(done.runResultPath,'utf8'));
  const frozen = require('../electron/lib/task-protocol-review.cjs').reviewRecord(record);
  assert.equal(frozen.failures[0].stepId,step.id);
  assert.deepEqual(frozen.transactions.filter(r=>r.role === 'readback').map(r=>[r.round,r.stepId,r.caseIndex,r.caseStatus,r.actual]),
    [[1,step.id,1,'fail','50'],[1,step.id,2,'fail','50'],[1,step.id,3,'unverified',null]]);
});
