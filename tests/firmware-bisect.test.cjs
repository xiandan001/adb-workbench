const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const hash=n=>n.toString(16).padStart(64,'0');
const graph=()=>({product:'board-x',hardware:'hw3',platform:'rk',builds:Array.from({length:9},(_,i)=>({
  order:i+1,build:'v'+(i+1),parent:i,branch:'main',available:true,source:'CI '+(9-i),sha256:hash(i+1)
})).reverse()});
const mark=(order,verdict)=>({order,verdict,taskId:'task-'+order+'-a',runId:'accept-'+order});
const core=()=>require('../electron/lib/firmware-bisect.cjs');
const trial=(n,status)=>({order:n,taskId:'task-'+n+'-a',build:'v'+n,stationId:'one',revision:1,serial:hash(66),
  product:'board-x',hardware:'hw3',startedAt:n*100+50,endedAt:n*100+80,conditions:hash(44),verdict:status});
const receipt=n=>({schemaVersion:1,source:'real',runId:'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),jobId:'job-'+n,
  phase:'done',platform:'rk',stationId:'one',revision:1,sha256:hash(n),writtenAt:n*100,bootAt:n*100+25,
  product:'board-x',serialHash:hash(66),write:'written',boot:'pass',functional:'pass',proof:{source:'usb-station-product',hardware:'hw3'},
  checks:{build:{actual:'v'+n,status:'pass'}}});

test('a read-only recheck applies only to later trials, never replaces the original write',()=>{
  const first=receipt(1);
  const second={...first,runId:receipt(2).runId,startedAt:200,bootAt:225,endedAt:235,recheckOf:first.runId};
  const before=trial(1,'pass'),after={...before,startedAt:250,endedAt:280,taskId:'later'};
  const {eligible}=core().linkTrials(graph(),[before,after],[first,second]);
  assert.deepEqual(eligible.map(x=>x.runId),[first.runId,second.runId]);
  assert.equal(core().linkTrials(graph(),[after],[first,{...second,functional:'fail'}]).eligible.length,0);
});

test('AC19-1: verified build order, never reverse filename order, narrows 1–9 to 6–7',()=>{
  const {plan}=core(),items=graph(),history=[mark(1,'pass'),mark(9,'fail')];
  assert.equal(plan(items,history).next,5);
  history.push(mark(5,'pass')); assert.equal(plan(items,history).next,7);
  history.push(mark(7,'fail')); assert.equal(plan(items,history).next,6);
  history.push(mark(6,'pass')); const answer=plan(items,history);
  assert.equal(answer.next,null);
  assert.equal(answer.kind,'interval');
  assert.deepEqual([answer.lower,answer.upper],[6,7]);
});
test('AC19-2: gaps, branches, unstable observations and nonmonotone outcomes stop inference',()=>{
  const {plan}=core(),items=graph(),history=[mark(1,'pass'),mark(9,'fail'),mark(5,'pass'),mark(7,'fail')];
  items.builds=items.builds.filter(b=>b.order!==6);
  const result=plan(items,history);
  assert.deepEqual([result.lower,result.upper],[5,7]);
  assert.deepEqual(result.missing,[6]);
  assert.equal(result.next,null);
  const mixed=plan(items,[...history,mark(8,'pass')]);
  assert.equal(mixed.kind,'hold');
  assert.deepEqual(mixed.segments,[[5,7],[8,9]]);
  for(const verdict of ['intermittent','unknown']) assert.equal(plan(graph(),[...history,mark(6,verdict)]).kind,'hold');
  const branch=graph();branch.builds[0].branch='experiment';
  assert.equal(plan(branch,history).kind,'hold');
  assert.throws(()=>plan({...graph(),builds:[...graph().builds,graph().builds[0]]},history));
});

test('R18 identity additions use the same checked target and retain no raw USB serial',async()=>{
  const {makeInspector,createAcceptance}=require('../electron/lib/post-flash-acceptance.cjs');
  const station={id:'one',revision:1,deviceId:'BOARD-9234F',board:{digest:hash(4)}};
  const target={ok:true,adb:[{serial:station.deviceId,location:'portA'}]};
  let shells=0;
  const inspect=makeInspector(async()=>target,async args=>{
    if(args[0]==='devices') return {ok:true,stdout:'List of devices attached\nBOARD-9234F device product:board-x transport_id:88\n'};
    assert.deepEqual(args.slice(0,3),['-t','88','shell']);
    assert.match(args[3],/getprop ro.boot.hardware.revision/);
    shells++;
    return {ok:true,stdout:['1','v1','0','0','hw3',''].join('__V6_LINE__')};
  });
  const events=[];
  const service=createAcceptance({stations:async()=>[station],inspect,publish:event=>events.push(event)});
  service.written({jobId:'write',platform:'rk',product:'board-x',firmwareId:'image',writtenAt:Date.now(),sha256:hash(1),location:'portA'});
  await service.start('write',{stationId:'one',revision:1,build:'v1'});
  await service.finished();
  assert.equal(shells,1);
  const row=events.at(-1);
  assert.equal(row.functional,'pass');
  assert.equal(row.boardHash,hash(4));
  assert.equal(row.proof.hardware,'hw3');
  assert.ok(!JSON.stringify(row).includes(station.deviceId));
});
test('AC19-3: every mark needs matching real USB write, acceptance, case, station revision, asset and build',()=>{
  const {linkTrials}=core(),a=trial(1,'pass'),b=trial(9,'fail'),receipts=[receipt(1),receipt(9)];
  assert.equal(linkTrials(graph(),[a,b],receipts).eligible.length,2);
  for(const patch of [{conditions:hash(45)},{serial:hash(67)},{stationId:'two'},{revision:2},{hardware:'hw4'},{build:'v8'}]) {
    assert.equal(linkTrials(graph(),[a,{...b,...patch}],receipts).eligible.length,1);
  }
  for(const patch of [{sha256:null},{source:'simulated'},{phase:'waiting'},{functional:'unknown'},{serialHash:hash(67)},{bootAt:990}]) {
    assert.equal(linkTrials(graph(),[a,b],[receipt(1),{...receipt(9),...patch}]).eligible.length,1);
  }
});
test('offline search continues with proof checks and undo, never starting device actions',async t=>{
  const {createBisectStore}=core(),base=await fs.realpath(os.tmpdir()),directory=await fs.mkdtemp(path.join(base,'awb-bisect-'));
  t.after(async()=>{assert.equal(path.dirname(await fs.realpath(directory)),base);assert.ok(path.basename(directory).startsWith('awb-bisect-'));await fs.rm(directory,{recursive:true,force:true});});
  const receipts=path.join(directory,'post-flash-acceptance');
  await fs.mkdir(receipts);
  const trials=[trial(1,'pass'),trial(9,'fail'),trial(5,'pass')];
  for(const n of [1,5,9]) await fs.writeFile(path.join(receipts,receipt(n).runId+'.json'),JSON.stringify(receipt(n)));
  const factory=()=>createBisectStore(directory);
  let state=await factory().apply({action:'create',manifest:JSON.stringify(graph())},trials);
  for(const row of trials) state=await factory().apply({action:'mark',taskId:row.taskId,revision:state.revision},trials);
  assert.equal(state.plan.next,7);
  const resumed=await factory().apply({action:'resume'},trials);
  assert.equal(resumed.plan.next,7);
  await assert.rejects(factory().apply({action:'mark',taskId:'fake',revision:state.revision},trials));
  await assert.rejects(factory().apply({action:'undo',revision:1},trials));
  const undone=await factory().apply({action:'undo',revision:state.revision},trials);
  assert.equal(undone.plan.next,5);
  assert.equal(undone.events.length,4);
  assert.equal(undone.events[0].taskId,trials[0].taskId);
  assert.equal((await fs.readdir(receipts)).length,3);
  assert.doesNotMatch(await fs.readFile(require.resolve('../electron/lib/firmware-bisect.cjs'),'utf8'),/firmware-direct|runAdb|child_process|\.spawn\(/);
});

test('R18 → R10 Worker report → verified association: no claimed PASS from renderer or unreviewed report',async t=>{
  const base=await fs.realpath(os.tmpdir()),directory=await fs.mkdtemp(path.join(base,'awb-bisect-'));
  t.after(async()=>{assert.equal(path.dirname(await fs.realpath(directory)),base);assert.ok(path.basename(directory).startsWith('awb-bisect-'));await fs.rm(directory,{recursive:true,force:true});});
  const {createQualityService}=require('../electron/lib/quality-trends-service.cjs');
  const {fixture}=require('../scripts/bench-stress-review.cjs');
  const cp=require('../electron/lib/task-stress-checkpoint.cjs');
  const root=path.join(directory,cp.ROOT),receipts=path.join(directory,'post-flash-acceptance');
  await fs.mkdir(receipts);
  const records=[];
  for(const n of [1,9]) {
    const record=fixture(root,n,10,n===1?0:10);
    record.comparisonContext={...record.comparisonContext,stationId:'one',firmware:'v'+n};
    records.push(record);
    const at=Date.parse(record.startedAt);
    const receiptRow={...receipt(n),serialHash:'a'.repeat(64),boardHash:'a'.repeat(64),writtenAt:at-60000,bootAt:at-30000};
    await fs.writeFile(path.join(receipts,receiptRow.runId+'.json'),JSON.stringify(receiptRow));
  }
  require('../electron/lib/task-history-store.cjs').createTaskHistoryStore(directory,cp.atomicJson).write(records);
  const service=createQualityService({directory,root}),owner={mainFrame:{},isDestroyed:()=>false};
  await service.save({revision:1,minRate:99,minSamples:10});
  const {reportRef,canBisect,report}=await service.report({taskId:records[1].id,axis:'firmware'},owner);
  assert.ok(canBisect);
  assert.ok(!JSON.stringify(report).includes('a'.repeat(64)));
  await assert.rejects(service.bisect({action:'resume',reportRef:'fake'},owner));
  const create={action:'create',reportRef,manifest:JSON.stringify(graph())};
  await assert.rejects(service.bisect(create,{}));
  let {state}=await service.bisect(create,owner);
  assert.equal(state.eligible.length,2);
  for(const row of records) {
    ({state}=await service.bisect({action:'mark',taskId:row.id,verdict:'pass',reportRef,revision:state.revision},owner));
  }
  assert.equal(state.plan.next,5);
  assert.equal(state.events[1].verdict,'fail');
  assert.equal(state.events[1].runId,receipt(9).runId);
  await service.save({revision:2,minRate:95,minSamples:10});
  await assert.rejects(service.bisect({action:'undo',revision:state.revision,reportRef},owner));
});
