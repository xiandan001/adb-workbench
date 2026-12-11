const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');

function harness(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'awb-task-ipc-'));
  const filename = path.join(__dirname, '../electron/lib/task-center.cjs'), actualRequire = createRequire(filename);
  const sender = new EventEmitter(); sender.id = 17; sender.mainFrame = {};
  const window = { isDestroyed: () => false, webContents: sender };
  const module = { exports: {} }, handlers = new Map(), spawned = [], activity = [], handoffs = [], leases = [], prompts = [], answers = [];
  const connection = { status: 'connected', path: 'COM_QA', sessionId: 'session-1', baudRate: 115200 };
  const ipConnection = { status:'connected',mode:'tcp-server',sessionId:'ip-1',host:'127.0.0.1',port:8192,localPort:8192,peerId:'peer-1',peerHost:'192.0.2.4',peerPort:6001 };
  const context = { module, console, process, Buffer, JSON, setTimeout, clearTimeout, setInterval, clearInterval, AbortController,
    require(name) {
      if (name === 'electron') return { app: { getPath: () => directory, isPackaged: false },
        dialog: { showSaveDialog: async () => answers.shift() } };
      if (name === './app-context.cjs') return { getMainWindow: () => window, broadcastToAllWindows() {} };
      if (name === './workbench-activity.cjs') return { begin: item => activity.push(item), update() {}, finish() {} };
      if (name === './ai-analysis-handoff.cjs') return { createInternal: async input => { handoffs.push(input); return { handoffId: 'fixture-target-handoff' }; } };
      if (name === './app-message-dialog.cjs') return { ask: async options => {
        prompts.push(options);
        const answer = answers.shift();
        return { response: typeof answer === 'function' ? answer() : (answer ?? 0) };
      } };
      if (name === './serial.cjs') return { protocolTaskConnection: () => ({ ...connection }), reserveProtocolTask(sessionId, commands) {
        assert.equal(sessionId, connection.sessionId); leases.push(commands);
        return { isCurrent: () => sessionId === connection.sessionId, release() {} };
      } };
      if (name === 'child_process') return { execFile() { throw new Error('No real ADB'); } };
      if (name === './ip-control-ipc.cjs') return {protocolTaskTarget:() => ({...ipConnection}), reserveProtocolTask(target) {
        assert.equal(target.peerId,ipConnection.peerId); return {isCurrent:() => target.peerId === ipConnection.peerId, release(){}};
      }};
      if (name === 'worker_threads') return { Worker: class { constructor() { throw new Error('No real worker execution'); } } };
      if (name === './adb-runtime.cjs') return { getAdbCommand: () => 'forbidden-adb', runAdb: async () => { throw new Error('No real ADB'); } };
      if (['./vip.cjs', './inspection.cjs', './performance-monitor.cjs', './ai-analyze.cjs'].includes(name)) return {};
      return actualRequire(name);
    } };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  context.captureUiSnapshot = async () => ({ nodes: [{ index: 0, label: 'Settings', resourceId: 'fixture:id/settings', text: 'Settings', className: 'Button' }] });
  context.recordStressAction = async () => { throw new Error('Selection must never record or execute a step'); };
  context.startWorkerTask = task => { spawned.push(task); return { ok: true }; };
  module.exports.register({ handle: (name, handler) => handlers.set(name, handler) });
  t.after(() => {
    module.exports.cleanup();
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir())); assert.ok(path.basename(directory).startsWith('awb-task-ipc-'));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const event = { sender, senderFrame: sender.mainFrame };
  return { api: module.exports, context, handlers, sender, event, directory, spawned, activity, handoffs, connection, ipConnection, leases, prompts, answers };
}

test('stress tools read only saved IDs, respect native cancellation and never execute devices or send materials', async t => {
  const h=harness(t), root=path.join(h.directory,'task-center-recovery');
  const {fixture}=require('../scripts/bench-stress-review.cjs');
  const a=fixture(root,0,3),b=fixture(root,1,3);
  h.context.writeHistory([b,a]);
  const excel=h.handlers.get('task-center:stress:xlsx'), compare=h.handlers.get('task-center:stress:compare');
  const args={beforeId:a.id,afterId:b.id}, outsider={...h.event,senderFrame:{}};
  assert.equal((await compare(outsider,args)).ok,false);
  assert.equal((await compare(h.event,{...args,beforeId:'../x'})).ok,false);
  assert.equal((await compare(h.event,args)).result.before.rows,3);
  const handoff=await h.api.getStressComparison(args);
  assert.equal(handoff.origin,'task-run');
  assert.equal(JSON.parse(handoff.text).before.failed,3);
  assert.doesNotMatch(handoff.text,/AA14|AB11/);
  const output=path.join(h.directory,'report.xlsx'), input={taskId:a.id,filePath:output};
  h.answers.push({canceled:true},{filePath:output});
  assert.equal((await excel(outsider,input)).ok,false);
  assert.equal((await excel(h.event,input)).cancelled,true);
  assert.equal(fs.existsSync(output),false);
  assert.equal((await excel(h.event,input)).rows,3);
  assert.ok(fs.statSync(output).size>1000);
  assert.equal(h.spawned.length+h.leases.length+h.handoffs.length,0);
});

test('history list stays compact; only the owning frame can load a single full run without private protocol records', async t => {
  const h = harness(t);
  const task = { id: 'task-2000-ab', scriptName: 'Read-only', mode: 'stress', status: 'success',
    deviceRuns: [{ deviceId: 'fixture-A', steps: [{ id: 's', output: 'retained step' }] }], logs: [{ message: 'full log' }],
    protocolReview: { version: 1, transactions: [{ tx: 'AA00' }] } };
  h.context.writeHistory([task]);
  const state = await h.handlers.get('task-center:state')();
  assert.equal(state.history[0].historySummary, true);
  assert.equal(state.history[0].deviceRuns[0].steps, undefined);
  const get = h.handlers.get('task-center:history:detail');
  assert.equal((await get({ ...h.event, senderFrame: {} }, task.id)).ok, false);
  assert.equal((await get(h.event, { taskId: task.id, file: 'arbitrary' })).ok, false);
  assert.equal((await get(h.event, 'missing')).ok, false);
  const result = await get(h.event, task.id);
  assert.ok(result.ok);
  assert.equal(result.task.deviceRuns[0].steps[0].output, 'retained step');
  assert.equal(result.task.logs[0].message, 'full log');
  assert.equal(result.task.protocolReview, undefined);
  assert.equal(result.task.historySummary, undefined);
  await h.handlers.get('task-center:history:clear')();
  assert.equal((await get(h.event, task.id)).ok, false);
});

test('protocol retest restores frozen inputs into a separate script, rechecks both peers and requires a new review before dispatch', async t => {
  const h = harness(t);
  const { captureRunSnapshot } = require('../electron/lib/task-rerun.cjs');
  const { createRunComparisonIdentity, writeRunManifest } = require('../electron/lib/task-run-manifest.cjs');
  const { getTaskReadiness } = await import('../src/shared/taskLibrary.js');
  const { prepareSavedTaskRun } = await import('../src/shared/taskQuickRun.js');
  const call = (channel,args) => h.handlers.get('task-center:' + channel)(h.event,args);
  const action = n => ({id:'lango-042',hex:'FE09584248434D440303' + n.toString(16).padStart(2,'0').toUpperCase() + 'CF'});
  const script = {id:'source-id',name:'Original',mode:'replay',steps:[
    {id:'set',type:'rs232Query',rs232CommandId:'lango-042',rs232Command:action(1),
      rs232Readback:{queryId:'lango-043',format:'byte',rows:[1,50].map(n=>({action:action(n),expected:String(n)}))}},
    {id:'net',type:'ipControlQuery',ipCommandId:'lango-005'},
  ]};
  const saved = await call('scripts:save',{script});
  assert.ok(saved.ok,saved.error);
  const source = h.context.normalizeScript(saved.script);
  const record = {id:'task-12-aa',mode:'replay',status:'failed',scriptName:'Original',artifactDir:path.join(h.directory,'original'),
    serialTarget:{path:'COM_ORIGINAL',baudRate:115200,serialOnly:true},ipTarget:{protocolOnly:true},...createRunComparisonIdentity(source),
    protocolReview:{version:1,transactions:[{round:1,targetIndex:0,stepId:'set',role:'readback',medium:'rs232',status:'pass',
      caseStatus:'fail',commandId:'lango-043',expected:'50',actual:'51',tx:'AA32',ack:'AB25',rx:'AA33'}]},
    deviceRuns:[{deviceId:'RS232 COM_ORIGINAL',status:'failed',steps:[
      {id:'set',status:'failed',rs232Cases:[{index:1,status:'pass',format:'byte',expected:'1'},{index:2,status:'fail',format:'byte',expected:'50',actual:'51'}]},
      {id:'net',status:'failed',error:'timeout'},
    ]}]};
  writeRunManifest(record,{rerunSnapshot:await captureRunSnapshot(source)});
  h.context.writeHistory([record]);
  for (const name of ['round:review','rerun:protocol-draft']) {
    assert.equal((await h.handlers.get('task-center:' + name)({...h.event,senderFrame:{}},{ taskId:record.id })).code,'TASK_OWNER');
  }
  const review = await call('round:review',{taskId:record.id,direction:'jump',round:1});
  assert.equal(review.review.rows[0].transactions[0].rx,'AA33');
  const { createHandoffBroker } = require('../electron/lib/ai-analysis-handoff.cjs');
  const published = [];
  h.sender.isDestroyed = () => false;
  const broker = createHandoffBroker({getOwner:()=>h.sender,publish:(_,payload)=>published.push(payload),
    readReference:ref=>h.api.getRoundEvidence(ref),
    freeze:async ({sources}) => ({bytes:512,entries:sources.map(s => ({...s,id:'E1',lineCount:1}))})});
  t.after(()=>broker.cleanup());
  const reference = {kind:'task-round',taskId:record.id,round:'1',targetIndex:'0'};
  await assert.rejects(broker.createFromRenderer({reference:{...reference,tx:'forged'}}));
  const {handoffId} = await broker.createFromRenderer({reference});
  const material = await broker.resolveForWorkspace(handoffId);
  assert.equal(material.provenance.trust,'server-snapshot');
  assert.equal(material.deviceId,'');
  assert.match(material.entries[0].text,/AA32.*AB25.*AA33/);
  assert.equal(published.length,1);
  assert.deepEqual(Object.keys(published[0]),['handoffId']);
  await call('scripts:save',{script:{...script,name:'Edited original',steps:[script.steps[1]]}});
  const preview = await call('rerun:protocol-draft',{taskId:record.id,scope:'failed'});
  assert.ok(preview.ok,preview.error);
  const copy = JSON.parse(JSON.stringify(preview.script));
  assert.notEqual(copy.id,script.id);
  assert.equal(copy.steps[0].rs232Readback.rows.length,1);
  assert.equal(copy.steps[0].rs232Command.hex,action(50).hex);
  assert.ok(getTaskReadiness(copy,[],[]).ready);
  const resaved = await call('scripts:save',{script:copy});
  assert.ok(resaved.ok,resaved.error);
  assert.equal(resaved.scripts.find(s => s.id === script.id).name,'Edited original');
  const args = prepareSavedTaskRun({script:copy,deviceIds:['irrelevant-android'],devices:[]});
  assert.deepEqual(args.deviceIds,[]);
  const check = async () => (await call('preflight',{...args,serialSessionId:h.connection.sessionId})).preflight;
  const initial = await check();
  assert.ok(initial.ok,JSON.stringify(initial.issues));
  assert.equal(initial.rs232Commands.filter(cmd=>cmd.requiresConfirmation).length,1);
  assert.equal(initial.rs232Commands[0].expected,'50');
  assert.equal(initial.ipCommands.length,1);
  const run = preflight => call('run',{...args,serialSessionId:h.connection.sessionId,preflightFingerprint:preflight.fingerprint});
  h.connection.sessionId = 'replacement';
  assert.equal((await run(initial)).code,'TASK_PREFLIGHT_CHANGED');
  const serialChecked = await check();
  h.ipConnection.peerId = 'new-peer';
  assert.equal((await run(serialChecked)).code,'TASK_PREFLIGHT_CHANGED');
  const current = await check();
  assert.equal((await run(current)).code,'TASK_RS232_CONFIRM_REQUIRED');
  assert.equal(h.spawned.length,0);
  assert.equal(h.leases.length,0);
  const confirm = await check();
  const result = await call('run',{...args,serialSessionId:h.connection.sessionId,preflightFingerprint:confirm.fingerprint,
    rs232ReviewId:confirm.rs232ReviewId,confirmedRs232StepIds:confirm.rs232Commands.filter(cmd=>cmd.requiresConfirmation).map(cmd=>cmd.stepId)});
  assert.ok(result.ok,result.error);
  assert.equal(h.spawned.length,1);
  assert.equal(h.spawned[0].serialTarget.path,h.connection.path);
  assert.equal(h.spawned[0].ipTarget.peerHost,h.ipConnection.peerHost);
  assert.equal(h.spawned[0].adbPath,'');
});

test('task IP query requires a fresh reviewed peer, survives step normalization and needs no Android or COM target', async t => {
  const h = harness(t);
  const script = {id:'test-ip',steps:[{id:'power',type:'ipControlQuery',ipCommandId:'lango-005'}]};
  const inspect = () => h.handlers.get('task-center:preflight')(h.event,{script,deviceIds:[]});
  const run = fingerprint => h.handlers.get('task-center:run')(h.event,{script,deviceIds:[],preflightFingerprint:fingerprint});
  assert.equal((await run()).ok,false);
  const old = (await inspect()).preflight;
  assert.ok(old.ok);
  h.ipConnection.peerId = 'replacement';
  assert.equal((await run(old.fingerprint)).code,'TASK_PREFLIGHT_CHANGED');
  assert.equal(h.spawned.length,0);
  const current = (await inspect()).preflight;
  const result = await run(current.fingerprint);
  assert.ok(result.ok,result.error);
  assert.equal(h.spawned.length,1); assert.equal(h.leases.length,0);
  assert.equal(h.spawned[0].ipTarget.protocolOnly,true);
  assert.equal(h.spawned[0].script.steps[0].ipCommandId,'lango-005'); assert.equal(h.spawned[0].adbPath,'');
});

test('new task capabilities reject foreign main frames; select never calls recordAction or starts a worker', async t => {
  const h = harness(t);
  for (const channel of ['ai-target:select', 'ai-target:handoff', 'rerun:preview', 'rerun:failed']) {
    assert.equal((await h.handlers.get(`task-center:${channel}`)({ sender: h.sender, senderFrame: {} }, {})).code, 'TASK_OWNER');
  }
  const snapshot = await h.handlers.get('task-center:stress:uiSnapshot')(h.event, { deviceId: 'fixture-A' });
  assert.equal(snapshot.ok, true); assert.ok(snapshot.snapshotId); assert.ok(snapshot.nodes[0].targetNodeId);
  const selected = await h.handlers.get('task-center:ai-target:select')(h.event, { snapshotId: snapshot.snapshotId, nodeId: snapshot.nodes[0].targetNodeId });
  assert.equal(selected.ok, true); assert.equal(h.spawned.length, 0);
  assert.equal(h.api.resolveAiTaskTargets([selected.target.token], 17).targets[0].id, 'T1');
  h.sender.emit('did-start-navigation', {}, 'fixture', false, true);
  assert.throws(() => h.api.resolveAiTaskTargets([selected.target.token], 17), { code: 'TASK_TARGET_INVALID' });
});

test('actual main-process UI DTO also blocks plaintext password values before target registration', t => {
  const h = harness(t);
  const node = h.context.toPublicUiNode({ attrs: { text: 'private-input', 'content-desc': 'private-description', password: 'true', 'resource-id': 'fixture:id/password', class: 'EditText' }, bounds: { left: 0, top: 0, right: 100, bottom: 40 } }, 0);
  assert.equal(node.password, true); assert.equal(node.text, ''); assert.equal(node.label, 'fixture:id/password'); assert.doesNotMatch(JSON.stringify(node), /private-input|private-description/);
});

test('registered target handoff resolves real selected tokens without executing a device action', async t => {
  const h = harness(t);
  const snapshot = await h.handlers.get('task-center:stress:uiSnapshot')(h.event, { deviceId: 'fixture-A' });
  const selected = await h.handlers.get('task-center:ai-target:select')(h.event, { snapshotId: snapshot.snapshotId, nodeId: snapshot.nodes[0].targetNodeId });
  const result = await h.handlers.get('task-center:ai-target:handoff')(h.event, { tokens: [selected.target.token] });
  assert.equal(result.ok, true, result.error); assert.equal(result.handoffId, 'fixture-target-handoff');
  assert.equal(h.handoffs.length, 1); assert.equal(h.spawned.length, 0);
  const handoff = h.handoffs[0];
  assert.equal(handoff.origin, 'task-targets'); assert.equal(handoff.deviceId, 'fixture-A');
  assert.equal(handoff.text, 'T1: Settings'); assert.equal(handoff.taskTargets[0].token, selected.target.token);
  assert.equal(handoff.taskTargets[0].deviceId, 'fixture-A'); assert.equal(handoff.taskTargets[0].selector, undefined);
  assert.equal(handoff.taskTargets[0].id, undefined);
});

test('internally saved analysis origin survives editing and dispatch; renderer-forged origins are not trusted', async t => {
  const h = harness(t);
  const script = h.api.saveAiDraft({ name: 'fixture', description: 'safe', steps: [{ type: 'screenshot', label: 'capture' }] },
    { origin: { question: 'Original question', summary: 'Original hypothesis', finding: { title: 'Original finding', detail: 'fixture detail' } } });
  const stored = JSON.parse(fs.readFileSync(path.join(h.directory, 'task-center-scripts.json'), 'utf8')).scripts[0];
  assert.equal(stored.analysisOrigin.question, 'Original question');
  const edited = await h.handlers.get('task-center:scripts:save')(h.event, { script: { ...script, name: 'edited', analysisOrigin: { question: 'renderer forged' } } });
  assert.equal(edited.ok, true); assert.equal(edited.script.analysisOrigin.question, 'Original question');
  const run = await h.api.runInlineScript({ ...edited.script, analysisOrigin: { question: 'forged again' } }, ['fixture-A'], h.sender, {});
  assert.equal(run.ok, true); assert.equal(h.spawned.length, 1); assert.equal(h.spawned[0].analysisOrigin.question, 'Original question');
  assert.equal(h.spawned[0].rerunSnapshot.script.name, 'edited'); assert.equal(run.task.rerunSnapshot, undefined);
  assert.equal(h.activity[0].target.id, run.task.id);
  const evidence = await h.api.getRunEvidence(run.task.id);
  assert.match(evidence.text, /Original question/); assert.doesNotMatch(evidence.text, /renderer forged|forged again/);
});

test('AI control tasks retain source-device binding despite editor metadata removal, while manual multi-device tasks remain usable', async t => {
  const h = harness(t);
  const snapshot = await h.handlers.get('task-center:stress:uiSnapshot')(h.event, { deviceId: 'fixture-A' });
  const selected = await h.handlers.get('task-center:ai-target:select')(h.event, { snapshotId: snapshot.snapshotId, nodeId: snapshot.nodes[0].targetNodeId });
  const { targets } = h.api.resolveAiTaskTargets([selected.target.token], 17);
  const script = h.api.saveAiDraft({ name: 'chosen control', description: '', steps: [{ type: 'tap', label: 'tap', targetId: 'T1' }] }, { targets });
  assert.equal(script.aiTargetDeviceId, 'fixture-A'); assert.equal(script.steps[0].requireUnique, true);
  assert.equal(script.steps[0].resourceId, 'fixture:id/settings');
  const edited = await h.handlers.get('task-center:scripts:save')(h.event, { script: { ...script, aiTargetDeviceId: '', analysisOrigin: null } });
  assert.equal(edited.script.aiTargetDeviceId, 'fixture-A');
  assert.equal((await h.api.runInlineScript({ ...edited.script, aiTargetDeviceId: 'fixture-B' }, ['fixture-B'], h.sender)).code, 'TASK_TARGET_DEVICE');
  assert.equal(h.spawned.length, 0);
  assert.equal((await h.api.runInlineScript(edited.script, ['fixture-A'], h.sender)).ok, true);
  const manual = { id: 'separate-manual', name: 'manual', steps: [{ type: 'screenshot' }] };
  assert.equal((await h.api.runInlineScript(manual, ['fixture-A', 'fixture-B'], h.sender)).ok, true); assert.equal(h.spawned.length, 2);
});

const setVolume = (stepId, parameter) => ({ id: stepId, type: 'rs232Query', rs232CommandId: 'lango-042',
  rs232Command: { id: 'lango-042', hex: `FE09584248434D440303${parameter}CF` } });

test('only a fresh per-step RS232 review can dispatch a write stress run', async t => {
  const h = harness(t), script = { id: 'volume-test', mode: 'stress', loop: { count: 2, intervalMs: 1000 },
    steps: [setVolume('quiet', '20'), setVolume('loud', '2A')] };
  const preflight = () => h.handlers.get('task-center:preflight')(h.event, { script, deviceIds: [], serialSessionId: h.connection.sessionId });
  const run = args => h.handlers.get('task-center:run')(h.event, { script, deviceIds: [], serialSessionId: h.connection.sessionId, ...args });
  const { preflight: before } = await preflight();
  assert.equal(before.ok, true);
  assert.ok(before.rs232ReviewId);
  assert.deepEqual(before.rs232Commands.map(item => [item.stepId, item.hex, item.attempts]), [['quiet', script.steps[0].rs232Command.hex, 2], ['loud', script.steps[1].rs232Command.hex, 2]]);
  const args = { preflightFingerprint: before.fingerprint, rs232ReviewId: before.rs232ReviewId, confirmedRs232StepIds: ['quiet', 'loud'] };
  for (const override of [{ rs232ReviewId: 'from-import' }, { confirmedRs232StepIds: ['quiet'] }, { confirmedRs232StepIds: ['quiet', 'quiet'] }]) {
    assert.equal((await run({ ...args, ...override })).code, 'TASK_RS232_CONFIRM_REQUIRED');
  }
  h.connection.sessionId = 'session-2';
  assert.equal((await run(args)).code, 'TASK_PREFLIGHT_CHANGED');
  assert.equal(h.spawned.length, 0); assert.equal(h.leases.length, 0);
  const { preflight: current } = await preflight();
  const confirmed = { ...args, preflightFingerprint: current.fingerprint, rs232ReviewId: current.rs232ReviewId };
  const result = await run(confirmed);
  assert.equal(result.ok, true, result.error);
  assert.equal(h.spawned.length, 1); assert.equal(h.leases.length, 1);
  assert.equal(h.leases[0][1].hex, script.steps[1].rs232Command.hex);
  assert.equal(h.spawned[0].script.steps[0].rs232Command.hex, script.steps[0].rs232Command.hex);
  assert.equal((await run(confirmed)).code, 'TASK_RS232_CONFIRM_REQUIRED');
  assert.equal(h.spawned.length, 1);
});

test('export and re-import retain custom RS232 rules but never the run permission or session', async t => {
  const h = harness(t);
  const id = 'custom-00000000-0000-4000-8000-000000000001';
  const snapshot = { id, name: 'Local test', hex: 'FE08584248434D440270CF', replyCheck: { kind: 'exact', expectedHex: 'FE09584248434D44027001CF' } };
  const script = { id: 'custom-flow', name: 'custom fixture', mode: 'stress', rs232ReviewId: 'FORGED_PERMISSION', serialSessionId: 'FORGED_SESSION',
    steps: [{ id: 'query', type: 'rs232Query', rs232CommandId: id, rs232Command: snapshot, confirmedRs232StepIds: ['query'] }] };
  const filePath = path.join(h.directory, 'custom-export.json');
  assert.equal((await h.handlers.get('task-center:stress:export')(h.event, { filePath, script })).ok, true);
  const exported = fs.readFileSync(filePath, 'utf8');
  assert.doesNotMatch(exported, /FORGED|rs232ReviewId|confirmedRs232StepIds|serialSessionId/);
  const imported = await h.handlers.get('task-center:stress:import')(h.event, { filePath });
  assert.equal(imported.ok, true, imported.error);
  assert.equal(imported.script.steps[0].rs232CommandId, id);
  assert.deepEqual(JSON.parse(JSON.stringify(imported.script.steps[0].rs232Command)), snapshot);
  assert.equal(h.spawned.length, 0); assert.equal(h.leases.length, 0);
});

const singlePower = (stepId, id, hex) => ({ id: stepId, type: 'rs232Query', rs232CommandId: id, rs232Command: { id, hex } });

test('readback table round-trips via task file, and each expanded write requires confirmation before dispatch', async t => {
  const h = harness(t), command = n => ({ id: 'lango-042', hex: `FE09584248434D440303${n}CF` });
  const params = { format: 'byte', queryId: 'lango-043', rows: [{ action: command('14'), expected: '20' }, { action: command('23'), expected: '35' }] };
  const script = { name: 'Readback table', mode: 'stress', loop: { count: 2, intervalMs: 1000 }, steps: [{ ...singlePower('volume', 'lango-042', command('14').hex), rs232Readback: params }], rs232ReviewId: 'FOREIGN_APPROVAL' };
  const filePath = path.join(h.directory, 'readback.json');
  const exported = await h.handlers.get('task-center:stress:export')(h.event, { filePath, script });
  assert.ok(exported.ok, exported.error);
  assert.doesNotMatch(fs.readFileSync(filePath, 'utf8'), /FOREIGN_APPROVAL|rs232ReviewId|confirmedRs232StepIds|serialSessionId/);
  const imported = await h.handlers.get('task-center:stress:import')(h.event, { filePath });
  assert.ok(imported.ok, imported.error); assert.deepEqual(imported.script.steps[0].rs232Readback, params);
  const args = { script: imported.script, deviceIds: [], serialSessionId: h.connection.sessionId };
  const { preflight } = await h.handlers.get('task-center:preflight')(h.event, args);
  assert.ok(preflight.ok); assert.equal(preflight.rs232Commands.length, 4);
  const writes = preflight.rs232Commands.filter(item => item.requiresConfirmation).map(item => item.stepId);
  const start = confirmedRs232StepIds => h.handlers.get('task-center:run')(h.event, { ...args, preflightFingerprint: preflight.fingerprint, rs232ReviewId: preflight.rs232ReviewId, confirmedRs232StepIds });
  assert.equal((await start(writes.slice(0, 1))).code, 'TASK_RS232_CONFIRM_REQUIRED'); assert.equal(h.leases.length, 0);
  const allowed = await start(writes); assert.ok(allowed.ok, allowed.error); assert.equal(h.leases[0].length, 4);
});

test('protected single actions each prompt once; declining the second leaves the entire task untouched', async t => {
  const h = harness(t), script = { id: 'single-protected-run', mode: 'replay', steps: [
    singlePower('upgrade', 'lango-008', 'FE08584248434D440145CF'), singlePower('reset', 'lango-007', 'FE08584248434D440144CF'),
  ] };
  const args = { script, deviceIds: [], serialSessionId: h.connection.sessionId };
  const preview = input => h.handlers.get('task-center:preflight')(h.event, input);
  const start = preflight => h.handlers.get('task-center:run')(h.event, { ...args, preflightFingerprint: preflight.fingerprint,
    rs232ReviewId: preflight.rs232ReviewId, confirmedRs232StepIds: ['upgrade', 'reset'] });
  const { preflight: stress } = await preview({ ...args, script: { ...script, mode: 'stress', loop: { count: 2, intervalMs: 1000 } } });
  assert.equal(stress.issues[0].code, 'TASK_RS232_SINGLE_ONLY');
  const { preflight: first } = await preview(args);
  assert.equal(first.ok, true);
  assert.ok(first.rs232Commands.every(command => command.singleOnly && command.attempts === 1));
  h.answers.push(1, 0);
  assert.equal((await start(first)).code, 'TASK_RS232_SINGLE_CANCELLED');
  assert.equal(h.prompts.length, 2);
  assert.match(h.prompts[0].detail, /COM_QA[\s\S]*45 CF/);
  assert.match(h.prompts[1].detail, /COM_QA[\s\S]*44 CF/);
  assert.equal(h.spawned.length, 0); assert.equal(h.leases.length, 0); assert.equal(h.activity.length, 0);
  const { preflight: second } = await preview(args);
  h.answers.push(1, 1);
  const result = await start(second);
  assert.equal(result.ok, true, result.error);
  assert.equal(h.spawned.length, 1); assert.equal(h.leases.length, 1);
  assert.ok(h.leases[0].every(command => command.attempts === 1));
});

test('reconnecting the same COM during the individual confirmation invalidates the run', async t => {
  const h = harness(t), script = { id: 'single-power-guard', mode: 'replay', steps: [
    singlePower('reset', 'lango-007', 'FE08584248434D440144CF'),
  ] };
  const args = { script, deviceIds: [], serialSessionId: h.connection.sessionId };
  const { preflight } = await h.handlers.get('task-center:preflight')(h.event, args);
  assert.equal(preflight.ok, true);
  h.answers.push(() => { h.connection.sessionId = 'session-2'; return 1; });
  const result = await h.handlers.get('task-center:run')(h.event, { ...args, preflightFingerprint: preflight.fingerprint,
    rs232ReviewId: preflight.rs232ReviewId, confirmedRs232StepIds: ['reset'] });
  assert.equal(result.code, 'TASK_PREFLIGHT_CHANGED');
  assert.equal(h.prompts.length, 1); assert.equal(h.leases.length, 0); assert.equal(h.spawned.length, 0);
});

test('sleep and wake run in a loop after per-step review without a single-only prompt', async t => {
  const h = harness(t), script = { id: 'power-stress', mode: 'stress', loop: { count: 3, intervalMs: 2000 }, steps: [
    singlePower('sleep', 'lango-003', 'FE08584248434D4401F2CF'), singlePower('wake', 'lango-004', 'FE08584248434D4401F3CF'),
  ] };
  const args = { script, deviceIds: [], serialSessionId: h.connection.sessionId };
  const { preflight } = await h.handlers.get('task-center:preflight')(h.event, args);
  assert.equal(preflight.ok, true);
  assert.ok(preflight.rs232Commands.every(command => command.transition && !command.singleOnly && command.requiresConfirmation && command.attempts === 3));
  const result = await h.handlers.get('task-center:run')(h.event, { ...args, preflightFingerprint: preflight.fingerprint,
    rs232ReviewId: preflight.rs232ReviewId, confirmedRs232StepIds: ['sleep', 'wake'] });
  assert.equal(result.ok, true, result.error);
  assert.equal(h.prompts.length, 0); assert.equal(h.spawned.length, 1);
  assert.ok(h.leases[0].every(command => command.attempts === 3));
});
