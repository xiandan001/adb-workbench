import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { createElement, Fragment, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformSync } from 'rolldown/utils';
import { archiveFor, navigate, protocolDraft, roundEvidence } from '../electron/lib/task-round-actions.cjs';
import { captureRunSnapshot } from '../electron/lib/task-rerun.cjs';
import { createRunComparisonIdentity } from '../electron/lib/task-run-manifest.cjs';
import cp from '../electron/lib/task-stress-checkpoint.cjs';
import protocol from '../electron/lib/task-protocol-review.cjs';
import { buildTaskResultMatrix, findFirstTaskFailure, reviewMatrixTask, reviewSelection } from '../src/shared/taskResultMatrix.js';

async function fixture(t, count = 30) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'awb-round-actions-'));
  t.after(() => {
    assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('awb-round-actions-'));
    fs.rmSync(root,{recursive:true,force:true});
  });
  const rows = ['10','20','30'].map(expected => ({ action:{ id:'volume', hex:'AA' + expected }, expected }));
  const script = { id:'demo', name:'demo', mode:'stress', continueOnError:true, loop:{ count }, steps:[
    { id:'power', type:'rs232Query', label:'Power', rs232CommandId:'power' },
    { id:'vol', type:'rs232Query', label:'Volume', rs232CommandId:'volume', rs232Command:rows[0].action,
      rs232Readback:{ rows, queryId:'readvol', format:'byte' } },
    { id:'ip', type:'ipControlQuery', label:'Network', ipCommandId:'status' },
    { id:'end', type:'rs232Query', label:'End', rs232CommandId:'end' },
  ] };
  const run = { deviceId:'RS232 TEST', status:'failed', completedRounds:0, failedRounds:0, steps:[], stressRounds:[] };
  const record = { id:'task-888-1a', mode:'stress', scriptName:'demo', status:'failed', deviceRuns:[run],script,
    serialTarget:{ path:'COM5', baudRate:115200, serialOnly:true },ipTarget:{protocolOnly:true},
    ...createRunComparisonIdentity(script), rerunSnapshot:await captureRunSnapshot(script) };
  cp.save(root,record);
  for (let index = 1; index <= count; index++) {
    const steps = script.steps.map(({id,type,label},i) => ({ id,type,label,index:i,roundIndex:index,status:'success' }));
    if (index === 3) {
      const step = steps[1];
      step.status = 'failed';
      step.error = 'READBACK_MISMATCH';
      step.rs232Cases = rows.map(({expected},j) => ({ index:j+1, format:'byte', status:j === 1 ? 'fail':'pass',
        expected, actual:j === 1 ? '17' : expected }));
      protocol.retain(record,run,step,{transactions:[
        { commandId:'volume', tx:'AA22', ack:'AB32', status:'acknowledged', role:'action', caseIndex:2, caseStatus:'fail' },
        { commandId:'readvol', tx:'AA23', rx:'AB17', status:'pass', role:'readback', caseIndex:2, caseStatus:'fail', expected:'20', actual:'17' },
      ]});
    }
    if (index === 9) {
      const step = steps[2];
      step.status = 'failed';
      step.error = 'IP_TIMEOUT';
      protocol.retain(record,run,step,{transactions:[{commandId:'status',status:'timeout',tx:'FE02'}]});
    }
    const status = steps.some(s => s.status === 'failed') ? 'failed' : 'success';
    run[status === 'failed' ? 'failedRounds' : 'completedRounds']++;
    const row = { index,status,steps,warnings:[] };
    cp.recordRound(root,record,run,row);
    run.steps.push(...steps);
    run.stressRounds.push(row);
  }
  cp.save(root,record);
  record.stressSummary = cp.summary(record);
  run.steps = run.steps.slice(-600);
  run.stressRounds = run.stressRounds.slice(-20);
  return { root,record,archive:archiveFor(root,record,cp) };
}

test('indexed failures select original cells and evidence; search, previous, next and absent round never silently substitute a different round', async t => {
  const { record,archive } = await fixture(t);
  assert.equal(archive.indexed,true);
  const first = await navigate(record,archive);
  assert.equal(first.round,3);
  assert.equal(first.hit.category,'mismatch');
  const ip = await navigate(record,archive,{direction:'next',cursor:first.hit});
  assert.deepEqual([ip.round,ip.hit.stepId,ip.hit.category],[9,'ip','timeout']);
  assert.equal((await navigate(record,archive,{direction:'previous',cursor:ip.hit})).round,3);
  assert.equal((await navigate(record,archive,{category:'timeout',query:'staTUS'})).round,9);
  assert.equal((await navigate(record,archive,{query:'readvol'})).round,3);
  assert.equal((await navigate(record,archive,{category:'timeout',query:'power'})).empty,true);
  await assert.rejects(navigate(record,archive,{direction:'jump',round:99}));
  const scoped = await roundEvidence(record,archive,{round:'3',targetIndex:'0'});
  for (const term of ['AA22','AB32','AA23','AB17','"expected":"20"','"actual":"17"']) assert.ok(scoped.text.includes(term),term);
  assert.doesNotMatch(scoped.text,/IP_TIMEOUT|FE02|COM5/);
  assert.equal(scoped.deviceId,'');
  await assert.rejects(roundEvidence(record,archive,{round:'3',targetIndex:'1'}));
  await assert.rejects(roundEvidence(record,archive,{round:'3e0',targetIndex:'0'}));
});

test('only confirmed failed rows and commands enter new one-pass drafts; full and from-step drafts preserve the original snapshot', async t => {
  const { record,archive } = await fixture(t);
  const original = JSON.stringify(record);
  const failed = await protocolDraft(record,archive,{scope:'failed'});
  assert.deepEqual(failed.steps.map(s => s.id),['vol','ip']);
  assert.deepEqual(failed.steps[0].rs232Readback.rows.map(r => r.expected),['20']);
  assert.equal(failed.steps[0].rs232Command.hex,'AA20');
  assert.equal(failed.mode,'replay');
  assert.equal(failed.loop.count,1);
  const from = await protocolDraft(record,archive,{scope:'from',round:3,targetIndex:0,stepId:'vol'});
  assert.deepEqual(from.steps.map(s => s.id),['vol','ip','end']);
  assert.equal(from.mode,'replay');
  const full = await protocolDraft(record,archive,{scope:'full'});
  assert.deepEqual(full.steps,record.script.steps);
  assert.equal(full.mode,'stress');
  assert.equal(JSON.stringify(record),original);
  await assert.rejects(protocolDraft(record,archive,{scope:'from',round:1,targetIndex:0,stepId:'vol'}));
  await assert.rejects(protocolDraft({...record,scriptHash:'mismatch'},archive,{scope:'full'}));
  await assert.rejects(protocolDraft({...record,stressPolicyHash:'mismatch'},archive,{scope:'full'}));
  await assert.rejects(protocolDraft({...record,rerunSnapshot:null},archive,{scope:'full'}));
  assert.doesNotMatch(JSON.stringify(failed),/serialSessionId|confirmedRs232StepIds|stationSerialConfirmation|preflightFingerprint/);
});

test('replay without a journal resolves offline transactions by target, and malformed readback rows fail closed', async t => {
  const { record } = await fixture(t);
  const replay = { ...record,mode:'replay',deviceRuns:[{deviceId:'RS232 TEST',steps:[{id:'vol',status:'failed',rs232Cases:[
    { index:99,format:'byte',status:'fail',expected:'20' },
  ]}]}],protocolReview:{transactions:record.protocolReview.transactions.map(tx => ({...tx,round:1}))} };
  const archive = archiveFor(null,replay,cp);
  const review = await navigate(replay,archive);
  assert.equal(review.hit.stepId,'vol');
  assert.equal(review.rows[0].transactions.length,3);
  await assert.rejects(protocolDraft(replay,archive,{scope:'failed'}));
});

test('actual result explorer drills into the first failure; its AI and retest buttons hand off only the selected scope', async t => {
  const { record,archive } = await fixture(t);
  const source = fs.readFileSync(new URL('../src/components/TaskFailureExplorer.jsx',import.meta.url),'utf8')
    .replace(/^import .+;\r?\n/gm,'').replace(/^export (?:default )?function /gm,'function ');
  const {code} = transformSync('TaskFailureExplorer.jsx',source,{jsx:{runtime:'classic',pragma:'jsx'}});
  const states = [], analyzed = [], drafts = [], calls = [];
  let cursor=0, initial;
  const component = runInNewContext(code + '\nTaskFailureExplorer',{
    jsx:createElement, React:{Fragment}, useLocale:()=>{}, tr:(s,args) => s.replace('{0}',args?.[0]),
    TaskResultMatrix:'matrix',SelectMenu:'select-menu',RoundPlayback:'round-playback',reviewMatrixTask,reviewSelection,
    useState(value) { const i=cursor++; if (!(i in states)) states[i]=value; return [states[i],next=>{ states[i]=next; }]; },
    useRef(value) { return states[cursor++] ??= {current:value}; },
    useEffectEvent:fn=>fn,useMemo:fn=>fn(), useEffect:fn=>{ initial ??= fn; },
    window:{electronAPI:{
      async taskRoundReview(args) { calls.push(args); return {ok:true,review:await navigate(record,archive,args)}; },
      async taskProtocolDraft(args) { calls.push(args); return {ok:true,script:await protocolDraft(record,archive,args)}; },
    }},
  });
  const find = (node,key) => {
    if (Array.isArray(node)) return node.map(child => find(child,key)).find(Boolean);
    if (isValidElement(node)) return node.type === key || node.props.children === key ? node : find(node.props.children,key);
  };
  const render = () => {
    cursor=0;
    return component({task:record,theme:{button:{secondary:''},input:''},protocol:true,
      onAnalyze:ref=>analyzed.push(ref),onDraft:script=>drafts.push(script)});
  };
  render(); const cleanup=initial();
  await new Promise(resolve=>setImmediate(resolve));
  const props = find(render(),'matrix').props;
  assert.equal(props.firstFailure.roundIndex,3);
  const model = buildTaskResultMatrix(props.task,{requestedRound:3});
  const controls = props.renderEvidence(model.rows[0],model.rows[0].cells[1]);
  const html = renderToStaticMarkup(controls);
  for (const value of ['AA22','AB32','AA23','AB17','20','17']) assert.ok(html.includes(value),value);
  find(controls,'分析本轮').props.onClick();
  assert.deepEqual({...analyzed[0]},{kind:'task-round',taskId:record.id,round:'3',targetIndex:'0'});
  await find(controls,'从失败步骤开始').props.onClick();
  assert.equal(drafts[0].steps[0].id,'vol');
  assert.deepEqual({...calls.at(-1)},{taskId:record.id,scope:'from',round:3,targetIndex:0,stepId:'vol'});
  await find(render(),'下一个失败').props.onClick();
  assert.equal(find(render(),'matrix').props.review.round,9);
  cleanup();
});

test('1000-round identical-input benchmark: early failure drill-down and protocol rerun coverage', async t => {
  const { root,record,archive } = await fixture(t,1000);
  const digest = createHash('sha256').update(fs.readFileSync(path.join(root,record.id,cp.JOURNAL))).digest('hex');
  let before;
  if (process.env.AWB_ROUND_BASELINE) {
    const baseline = path.resolve(process.env.AWB_ROUND_BASELINE);
    const old = await import(pathToFileURL(path.join(baseline,'src/shared/taskResultMatrix.js')));
    const oldRerun = await import(pathToFileURL(path.join(baseline,'electron/lib/task-rerun.cjs')));
    const window = old.buildTaskResultMatrix(record,{onlyAbnormal:true,requestedRound:3});
    const previous = await oldRerun.createTaskRerunService({getRun:async () => record}).preview({taskId:record.id},1);
    assert.equal(old.findFirstTaskFailure(record),null);
    before = {round:window.roundIndex,visibleAbnormalRows:window.rows.length,rerun:previous.available};
    assert.deepEqual(before,{round:1000,visibleAbnormalRows:0,rerun:false});
  }
  assert.equal(findFirstTaskFailure(record).roundIndex,3);
  assert.equal(buildTaskResultMatrix(record,{requestedRound:3}).rows[0].cells[1].status,'unavailable');
  const start = performance.now();
  const hit = await navigate(record,archive);
  const enriched = reviewMatrixTask(record,hit);
  const after = buildTaskResultMatrix(enriched,{onlyAbnormal:true,requestedRound:hit.round});
  const drillMs = performance.now() - start;
  const result = await protocolDraft(record,archive,{scope:'failed'});
  const next = await navigate(record,archive,{direction:'next',cursor:hit.hit});
  const selection = reviewSelection(enriched,hit);
  assert.equal(selection.roundIndex,3);
  assert.deepEqual([after.roundIndex,after.rows.length,after.rows[0].cells[0].step.transactions.length],[3,1,2]);
  assert.equal(next.round,9);
  assert.deepEqual(result.steps.map(step => step.id),['vol','ip']);
  assert.equal(result.steps[0].rs232Readback.rows.length,1);
  t.diagnostic(JSON.stringify({source:process.env.AWB_ROUND_BASELINE,digest,rounds:1000,before,
    after:{round:after.roundIndex,visibleAbnormalRows:after.rows.length,next:next.round,matchedTransactions:2,failedCommands:result.steps.length,
      failedReadbackRows:result.steps[0].rs232Readback.rows.length,drillMs}}));
});
