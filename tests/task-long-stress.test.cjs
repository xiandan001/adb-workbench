const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { Worker } = require('node:worker_threads');
const { setTimeout: wait } = require('node:timers/promises');
const cp = require('../electron/lib/task-stress-checkpoint.cjs');
const { collectArtifactFiles } = require('../electron/lib/artifact-export.cjs');

function directory(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'awb-long-stress-'));
  t.after(() => { assert.equal(path.dirname(root), os.tmpdir()); fs.rmSync(root, { recursive: true, force: true }); });
  return root;
}

test('full-round rate and earliest failure survive the 1000 round UI window; thresholds use unrounded rate', () => {
  const run = { deviceId: 'fixture', completedRounds: 0, failedRounds: 0, stressRounds: [] };
  const task = { script: { acceptance: { minSuccessRate: 99 } }, deviceRuns: [run] };
  for (let index = 1; index <= 1101; index++) {
    const bad = index === 1, round = { index, status: bad ? 'failed' : 'success', warnings: [],
      steps: [{ label: 'Fixture', status: bad ? 'failed' : 'success', error: bad ? 'wrong value' : '' }] };
    run[bad ? 'failedRounds' : 'completedRounds']++;
    cp.recordRound(null, task, run, round);
    run.stressRounds.push(round); if (run.stressRounds.length > 1000) run.stressRounds.shift();
  }
  const result = cp.summary(task);
  assert.equal(result.totalRounds, 1101); assert.equal(result.failedRounds, 1); assert.equal(result.passed, false);
  assert.equal(result.failures[0].round, 1); assert.equal(run.stressRounds[0].index, 102);
  task.script.acceptance.failurePolicy = 'min-rate'; assert.equal(cp.summary(task).passed, true);
  task.script.acceptance.minSuccessRate = 99.91; assert.equal(cp.summary(task).passed, false);
  task.script.acceptance.minSuccessRate = 50; run.stressStoppedEarly = true; assert.equal(cp.summary(task).passed, false);
  run.stressStoppedEarly = false; task.cancelled = true; assert.equal(cp.summary(task).passed, false);
});

function restartHistory(userData, inspectApi) {
  const filename = require.resolve('../electron/lib/task-center.cjs'), actualRequire = createRequire(filename), handlers = new Map();
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, console, process, Buffer, JSON, AbortController, setTimeout, clearTimeout,
    require(name) {
      if (name === 'electron') return { app: { getPath: () => userData } };
      if (name === './app-context.cjs') return { broadcastToAllWindows() {} };
      if (['./vip.cjs', './inspection.cjs', './performance-monitor.cjs', './ai-analyze.cjs'].includes(name)) return {};
      if (name === 'child_process' || name === 'worker_threads') return {}; // Recovery cannot launch any process.
      return actualRequire(name);
    } }, { filename });
  module.exports.register({ handle: (name, fn) => handlers.set(name, fn) });
  inspectApi?.(module.exports);
  return handlers;
}

test('recovers a fully flushed last round once, ignores an unfinished tail, and stores only reviewed readback fields', t => {
  const root = directory(t), id = 'task-42424-abcd', run = { deviceId: 'dev', completedRounds: 0, failedRounds: 0 };
  const task = { id, scriptName: 'fixture', deviceRuns: [run] }, dir = path.join(root, id);
  cp.save(root, task);
  const row = { index: 1, status: 'success', steps: [], warnings: [] };
  run.completedRounds++; cp.recordRound(root, task, run, row);
  const current = path.join(dir, 'checkpoint.json'), committedOne = fs.readFileSync(current);
  const observation = { index: 1, actionHex: 'PRIVATE-TX', status: 'fail', actionStatus: 'acknowledged', readStatus: 'pass', format: 'byte', expected: '20', actual: '15' };
  run.failedRounds++;
  cp.recordRound(root, task, run, { ...row, index: 2, endedAt: '2026-12-04T00:30:00Z', status: 'failed', steps: [
    { label: 'Readback', status: 'failed', rs232Outcome: 'fail', error: 'wrong value', rs232Cases: [observation] }] });
  const journal = path.join(dir, cp.JOURNAL), line = fs.readFileSync(journal, 'utf8').trim().split('\n')[1];
  assert.doesNotMatch(line, /PRIVATE-TX|actionHex/); assert.equal(JSON.parse(line).steps[0].rs232Cases[0].actual, '15');
  const completed = fs.readFileSync(current);
  fs.writeFileSync(current, committedOne); // Terminated after round 2 journal fsync but before checkpoint rename.
  const check = () => { const [record] = cp.recover(root); assert.equal(record.stressSummary.totalRounds, 2); assert.equal(record.stressSummary.failedRounds, 1);
    assert.equal(record.stressSummary.failures.length, 1); assert.equal(record.failedSteps, 1); };
  check(); check();
  fs.writeFileSync(current, completed); fs.appendFileSync(journal, '{"index":3'); // Third round never fully written.
  check();
});

test('a terminated actual stress worker recovers into fresh read-only history with an exportable per-round journal', { timeout: 12000 }, async t => {
  const root = directory(t), checkpointRoot = path.join(root, cp.ROOT), id = 'task-12345-abc';
  const worker = new Worker(require.resolve('../electron/lib/task-center-worker.cjs'), {
    workerData: { checkpointRoot, defaultArtifactBaseDir: path.join(root, 'task-center-artifacts'), adbPath: path.join(root, 'nonexistent-adb') }
  });
  t.after(() => worker.terminate());
  let failure;
  worker.on('error', error => { failure = error; });
  worker.on('message', m => { if (m.type === 'workerError' || m.type === 'done') failure = new Error(m.error || 'Unexpected completion'); });
  worker.postMessage({ action: 'run', task: { id, scriptName: 'Long run fixture', script: { id: 's', name: 'Long run fixture', mode: 'stress',
    acceptance: { minSuccessRate: 100, failOnCrash: false, failOnAnr: false }, steps: [{ id: 'wait', type: 'delay', durationMs: 50, label: 'Wait' }],
    loop: { count: 100, intervalMs: 5000 } }, createdAt: new Date().toISOString(), completedSteps: 0, failedSteps: 0, totalSteps: 100,
    deviceRuns: [{ deviceId: 'fixture', status: 'queued', steps: [], stressRounds: [] }] } });
  let stored;
  for (let i = 0; i < 160; i++) {
    if (failure) throw failure;
    try { stored = JSON.parse(fs.readFileSync(path.join(checkpointRoot, id, 'checkpoint.json'), 'utf8')); } catch { }
    if (stored?.devices?.[0]?.completed === 1) break;
    await wait(25);
  }
  assert.equal(stored?.devices[0].completed, 1);
  await worker.terminate();
  const original = path.join(root, 'task-center-artifacts', `_running-${id}`);
  fs.writeFileSync(path.join(original, 'existing-log.txt'), 'captured evidence');
  const broken = path.join(checkpointRoot, 'task-54321-bad'); fs.mkdirSync(broken); fs.writeFileSync(path.join(broken, 'checkpoint.json'), '{');
  const fresh = restartHistory(root), { history } = await fresh.get('task-center:history')();
  assert.equal(history.length, 1); const [record] = history;
  assert.equal(record.interrupted, true); assert.equal(record.stressSummary.totalRounds, 1); assert.equal(record.stressSummary.passed, false);
  assert.equal(record.deviceRuns[0].completedRounds, 1); assert.equal(record.rerunSnapshot, undefined);
  const state = await fresh.get('task-center:state')(); assert.equal(state.activeTasks.length, 0);
  const exported = await collectArtifactFiles({ deletePath: record.artifactDir });
  assert.equal(record.artifactDir, original);
  assert.deepEqual(exported.files.map(file => file.name).sort(), ['existing-log.txt', 'run-result.json', 'stress-run-id.json', cp.JOURNAL].sort());
  assert.equal(JSON.parse(fs.readFileSync(path.join(record.artifactDir, cp.JOURNAL), 'utf8').trim()).index, 1);
  assert.equal(JSON.parse(fs.readFileSync(record.runResultPath)).interrupted, true);
  assert.equal((await restartHistory(root).get('task-center:history')()).history.length, 1);
  await fresh.get('task-center:history:clear')(); assert.equal((await restartHistory(root).get('task-center:history')()).history.length, 0);
  assert.equal(fs.readFileSync(path.join(original, 'existing-log.txt'), 'utf8'), 'captured evidence');
});

test('recovery never follows an unapproved artifact root or a substituted directory at the expected path', t => {
  const base = directory(t), root = path.join(base, 'cp'), allowed = path.join(base, 'approved'), other = path.join(base, 'outside');
  for (const [id, artifactBaseDir, substitute] of [['task-991-aaaa', other, false], ['task-992-bbbb', allowed, true]]) {
    const work = path.join(artifactBaseDir, `_running-${id}`); fs.mkdirSync(work, { recursive: true });
    const run = { deviceId: 'fixture', completedRounds: 0, failedRounds: 0 }, task = { id, deviceRuns: [run], artifactBaseDir, artifactWorkDir: work };
    cp.save(root, task); if (substitute) fs.writeFileSync(path.join(work, 'stress-run-id.json'), JSON.stringify({ id, nonce: 'other' }));
    const [record] = cp.recover(root, new Set(), id, [allowed]);
    assert.equal(record.artifactDir, path.join(root, id)); assert.equal(fs.existsSync(path.join(work, 'run-result.json')), false);
  }
});

test('offline Agent review reads no path or device, restores fsynced protocol evidence once, and revokes after history clear', async t => {
  const base = directory(t), root = path.join(base,cp.ROOT), id = 'task-9314-abc';
  const run = {deviceId:'offline-fixture',completedRounds:0,failedRounds:0};
  const task = { id, deviceRuns:[run], script:{mode:'stress',loop:{count:5},acceptance:{minSuccessRate:95}} };
  const capture = require('../electron/lib/task-protocol-review.cjs');
  cp.save(root,task); const stateFile = path.join(root,id,'checkpoint.json'), initial = fs.readFileSync(stateFile);
  const step = { id:'ask',type:'ipControlQuery',roundIndex:1,label:'ask',status:'failed',error:'mismatch' };
  const frame = capture.capture({commandId:'fixture',hex:'AA03'}, {tx:{hex:'AA03'},rx:{hex:'AB02'},
    transaction:{writeState:'written',status:'result',replyCheck:{kind:'exact',expectedHex:'AB01'}}}, 'fail');
  capture.retain(task,run,step,{transactions:[frame]}); run.failedRounds++;
  cp.recordRound(root,task,run,{index:1,status:'failed',steps:[step],warnings:[]});
  fs.writeFileSync(stateFile,initial); // Crash between journal fsync and checkpoint rename.
  let api;
  const h = restartHistory(base,value=>{api=value;});
  assert.equal(api.loadAgentRunReview(id),null, 'Agent cannot trigger recovery or prime history by guessing a task ID');
  assert.equal(fs.existsSync(path.join(base,'task-center-history.json')),false);
  assert.equal((await h.get('task-center:history')()).history[0].protocolReview,undefined);
  assert.equal((await h.get('task-center:state')()).history[0].protocolReview,undefined);
  assert.equal(api.loadAgentRunReview(path.join(root,id)),null);
  const snap = api.loadAgentRunReview(id);
  assert.equal(snap.isCurrent(),true); assert.equal(snap.interrupted,true);
  assert.equal(snap.plannedRounds,5); assert.equal(snap.summary.totalRounds,1); assert.equal(snap.summary.failedRounds,1);
  assert.deepEqual(snap.transactions.map(e=>[e.stepId,e.targetIndex,e.round,e.medium,e.tx,e.expected,e.rx]),[['ask',0,1,'ip-control','AA03','AB01','AB02']]);
  assert.equal(snap.failures[0].stepId,'ask');
  snap.transactions[0].rx='mutated test projection';
  assert.equal(api.loadAgentRunReview(id).transactions[0].rx,'AB02');
  await h.get('task-center:history:clear')();
  assert.equal(snap.isCurrent(),false); assert.equal(api.loadAgentRunReview(id),null);
});

test('recovered history and the AI handoff can still locate the last failed response after cold restart', async t => {
  const base = directory(t), root = path.join(base, cp.ROOT), id = 'task-555555-abc';
  const run = { deviceId:'RS232 TEST', completedRounds:0, failedRounds:0 };
  const task = { id, scriptName:'Review fixture', deviceRuns:[run],
    script:{ mode:'stress', loop:{count:200}, steps:[{type:'rs232Query'}] } };
  const protocol = require('../electron/lib/task-protocol-review.cjs');
  cp.save(root, task);
  for (let index=1;index<=200;index++) {
    const step={type:'rs232Query',id:'read',label:'Read',status:'failed',roundIndex:index,error:'READBACK_MISMATCH'};
    protocol.retain(task,run,step,{transactions:[{commandId:'lango-005',status:'fail',tx:'FE01',ack:'AA00',
      rx:'CC'+index.toString(16).padStart(4,'0'),expected:'05',actual:'03'}]});
    run.failedRounds++;
    cp.recordRound(root,task,run,{index,status:'failed',steps:[step],warnings:[]});
  }
  const first=restartHistory(base);
  const list=await first.get('task-center:history')();
  assert.equal(list.history[0].stressSummary.failedRounds,200);
  assert.equal(list.history[0].protocolReview,undefined);
  let api;
  const second=restartHistory(base,value=>{api=value;});
  const cold = api.loadAgentRunReview(id);
  assert.equal(cold.archive.page({round:200}).transactions[0].rx,'CC00C8');
  const evidence=await api.getRunEvidence(id);
  assert.equal(evidence.deviceId,'');
  assert.match(evidence.text,/"occurrences":200/);
  assert.match(evidence.text,/"RX":"CC00C8"/);
  await second.get('task-center:history:clear')();
  assert.equal(cold.isCurrent(),false);
  assert.equal(api.loadAgentRunReview(id),null);
  assert.equal(fs.existsSync(path.join(root,id,cp.JOURNAL)),true,'a recovery artifact must survive clearing history');
});

test('a cold Agent read selects only terminal saved history without starting recovery or opening artifacts',async t=>{
  const root=directory(t),file=path.join(root,'task-center-history.json');
  const records=['running','cancelled','failed'].map((status,i)=>({id:'task-321-'+i,mode:'stress',status,
    artifactDir:'never-read-this-path',deviceRuns:[],stressSummary:{totalRounds:i,failedRounds:i}}));
  cp.atomicJson(file,{version:1,history:records});
  const initial=fs.readFileSync(file);let api;
  const ipc=restartHistory(root,value=>{api=value;});
  const first=api.loadAgentRunReview(), older=api.loadAgentRunReview(records[2].id);
  assert.equal(first.id,records[1].id);assert.equal(older.summary.failedRounds,2);
  assert.equal(api.loadAgentRunReview(records[0].id),null);
  assert.equal(api.loadAgentRunReview(file),null);
  assert.deepEqual(fs.readFileSync(file),initial);
  assert.deepEqual(fs.readdirSync(root),['task-center-history.json']);
  await ipc.get('task-center:history')();
  assert.equal(first.isCurrent(),true);
  await ipc.get('task-center:history:clear')();
  assert.equal(first.isCurrent(),false);assert.equal(api.loadAgentRunReview(),null);
});

test('normal completion ships the full journal with the final report and keeps it after retiring the recovery copy', { timeout: 10000 }, async t => {
  const root = directory(t), checkpointRoot = path.join(root, cp.ROOT), id = 'task-54300-cafe';
  const worker = new Worker(require.resolve('../electron/lib/task-center-worker.cjs'), { workerData: { checkpointRoot,
    defaultArtifactBaseDir: path.join(root, 'artifacts'), adbPath: path.join(root, 'nonexistent-adb') } });
  t.after(() => worker.terminate());
  const done = new Promise((resolve, reject) => { worker.on('error', reject); worker.on('message', m => {
    if (m.type === 'workerError') reject(Error(m.error)); if (m.type === 'done') resolve(m.task);
  }); });
  worker.postMessage({ action: 'run', task: { id, scriptName: 'Complete fixture', script: { id: 's', name: 'Complete fixture', mode: 'stress',
    acceptance: { failOnCrash: false, failOnAnr: false, failurePolicy: 'min-rate', minSuccessRate: 95 },
    steps: [{ id: 'wait', type: 'delay', label: 'Wait', durationMs: 50 }], loop: { count: 3, intervalMs: 0 } },
    createdAt: new Date().toISOString(), completedSteps: 0, failedSteps: 0, totalSteps: 3, deviceRuns: [{ deviceId: 'fixture', status: 'queued', steps: [] }] } });
  const result = await done;
  assert.equal(result.status, 'success'); assert.equal(result.stressSummary.totalRounds, 3); assert.equal(result.stressSummary.passed, true);
  cp.acknowledge(checkpointRoot, id, false);
  assert.equal(cp.recover(checkpointRoot).length, 0);
  assert.deepEqual(fs.readFileSync(path.join(result.artifactDir, cp.JOURNAL), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line).index), [1, 2, 3]);
  assert.equal(JSON.parse(fs.readFileSync(result.runResultPath, 'utf8')).stressSummary.totalRounds, 3);
});
