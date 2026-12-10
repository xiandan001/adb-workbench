const test = require('node:test');
const assert = require('node:assert/strict');
const { capture, retain, plan, reviewRecord } = require('../electron/lib/task-protocol-review.cjs');

test('the installed task worker can load its frozen protocol evidence dependency outside ASAR', () => {
  assert.ok(require('../electron-builder.json').asarUnpack.includes('electron/lib/task-protocol-review.cjs'));
});

test('only observed bytes and frozen rule describe a final protocol verdict', () => {
  const cmd = { commandId:'old', title:'query', hex:'AAAB' };
  const e = { tx:{hex:'aaab'}, ack:{hex:'ab00'}, rx:{hex:'ab01'},
    transaction:{ writeState:'written', status:'result', replyCheck:{kind:'exact', expectedHex:'AB02', status:'fail'} } };
  const entry = capture(cmd, e, 'fail');
  assert.equal(entry.tx,'AAAB'); assert.equal(entry.rx,'AB01'); assert.equal(entry.expected,'AB02');
  assert.equal(entry.rule.kind,'exact'); assert.equal(entry.actual,'AB01');
  const ack = capture(cmd,{tx:e.tx,ack:e.ack,transaction:{status:'timeout'}},'final-timeout');
  assert.equal(ack.ack,'AB00'); assert.equal(ack.rx,null); assert.equal(ack.status,'final-timeout');
  assert.equal(capture(cmd,null,'unverified').tx,null);
  assert.equal(capture(cmd,{ ack:e.ack, rx:e.ack, completion:e.ack, transaction:{protocol:'tcl',status:'completed'} },'acknowledged').rx,null);
  const raw = capture({...cmd,rawOnly:true},e,'unverified');
  assert.equal(raw.rx,null); assert.equal(raw.observedRx,'AB01');
});

test('linked failures survive eviction of the UI round window without mixing devices or cases', () => {
  const script = { mode:'stress', loop:{count:30}, acceptance:{failurePolicy:'strict',minSuccessRate:100} };
  const run = {deviceId:'A',steps:[],stressRounds:[]};
  const task = { script, deviceRuns:[run], protocolReview:plan(script,1) };
  const step = {id:'table',type:'rs232Query',roundIndex:2};
  const tx = capture({commandId:'get',hex:'AA01'}, {tx:{hex:'AA01'},rx:{hex:'BB02'}},'pass');
  retain(task,run,step,{transactions:[{...tx,role:'readback',caseIndex:1,expected:'3',actual:'2',format:'byte',caseStatus:'fail'}]});
  const record = { id:'task-1-01', mode:'stress', status:'failed', protocolReview:task.protocolReview, deviceRuns:[run],
    stressSummary:{scope:'all-rounds',passed:false,totalRounds:30,successRounds:29,failedRounds:1,cancelledRounds:0,
      failures:[{targetIndex:0,deviceId:'A',round:2,stepId:'table',step:'check'}]} };
  const review = reviewRecord(record);
  assert.equal(review.plannedRounds,30); assert.equal(review.summary.failedRounds,1);
  const fail = review.failures[0], [e] = review.transactions;
  assert.deepEqual([fail.targetIndex,fail.round,fail.stepId],[0,2,'table']);
  assert.deepEqual([e.targetIndex,e.round,e.stepId,e.role,e.caseIndex,e.status,e.caseStatus,e.expected,e.actual,e.rx],
    [0,2,'table','readback',1,'pass','fail','3','2','BB02']);
  assert.equal(reviewRecord({...record,protocolReview:undefined}).transactions.length,0);
});

test('stored evidence has a byte budget, preserves failures ahead of successes, and does not leak original record fields', () => {
  const run = { deviceId:'A',steps:[] }, script = {mode:'stress',loop:{count:100}};
  const task = {script,deviceRuns:[run]};
  const reply = capture({commandId:'test',hex:'AA'.repeat(800)}, {tx:{hex:'AA'.repeat(800)},rx:{hex:'BB'.repeat(800)}},'fail');
  assert.equal(reply.tx.length,1024); assert.equal(reply.truncated,true);
  retain(task,run,{id:'first',type:'rs232Query',roundIndex:1},{transactions:[reply]});
  for (let i=2; i<=100; i++) retain(task,run,{id:'other',type:'rs232Query',roundIndex:i},{transactions:[{...reply,status:'pass'}]});
  const original = task.protocolReview; original.transactions[0].ignoredRaw = 'not part of the protocol evidence contract';
  const review = reviewRecord({id:'test',mode:'stress',status:'failed',deviceRuns:[run],protocolReview:original});
  assert.ok(review.transactions.length<100); assert.ok(Buffer.byteLength(JSON.stringify(review.transactions)) < 129*1024);
  assert.ok(review.truncated); assert.equal(review.transactions[0].stepId,'first'); assert.equal(review.transactions[0].ignoredRaw,undefined);
});

test('historical text traces read only exact wire fields without inventing a rule, frame or case association', () => {
  const base = {id:'s',type:'rs232Query',status:'failed',roundIndex:12,label:'example'};
  const irrelevant = { ...base,id:'shell',type:'shell',output:'TX: AA03\nRX: FFFF' };
  const review = reviewRecord({id:'legacy',status:'failed',mode:'stress',deviceRuns:[{deviceId:'A',steps:[irrelevant,
    {...base,rs232Outcome:'acknowledged',output:'tcl-007\nACK: AB050ADF4E\nTX: AA03\nCOMPLETION: AB050B0044\nRX: AB050B0044'},
    {...base,id:'unknown',rs232Outcome:'final-timeout',output:'tcl-007\nACK: AB050ADF4E\nTX: AA03\nRX: ABCD'},
    {...base,id:'table',rs232Outcome:'fail',rs232Cases:[{index:1,status:'fail',format:'byte',expected:'4',actual:'3',readStatus:'pass'}],
      output:'TX: FFFF\nRX: 4455'}]}]});
  const [direct, unknown, read] = review.transactions;
  assert.equal(review.transactions.length,3); assert.equal(review.truncated,true);
  assert.equal(direct.ack,'AB050ADF4E'); assert.equal(direct.rx,null); assert.equal(direct.rule,null);
  assert.equal(direct.completion,'AB050B0044'); assert.equal(direct.observedRx,null);
  assert.equal(unknown.rx,null); assert.equal(unknown.observedRx,'ABCD');
  assert.equal(read.rx,null); assert.equal(read.expected,'4'); assert.equal(read.actual,'3');
});
