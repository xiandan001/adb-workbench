const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createRunComparisonIdentity } = require('../electron/lib/task-run-manifest.cjs');
const { recommendTaskComparison, baselineSelection, stressDifferences } = require('../electron/lib/task-run-comparison.mjs');
const comparison = () => require('../electron/lib/comparable-baseline.mjs');
const digest = value => createHash('sha256').update(value).digest('hex');
const serial = {baudRate:9600,dataBits:8,stopBits:1,parity:'none',flowControl:'none'};
const template = {schemaVersion:1,role:'dut',platform:'android',protocol:'tcl',ruleVersion:1,timeoutMs:5000,readback:true,serial,ipMode:''};
const script = {mode:'stress',id:'test-a',loop:{count:2},steps:[{type:'rs232Query',id:'a',rs232CommandId:'tcl-power'}]};
const run = (n,patch={})=>({
  id:String(n),mode:'stress',status:'success',startedAt:new Date(n*60000).toISOString(),endedAt:new Date(n*60000+5000).toISOString(),
  ...createRunComparisonIdentity(script,{rerunSnapshot:{inputs:[]}}),
  deviceRuns:[{deviceId:'RS232 COM4',completedRounds:2,failedRounds:0}],
  stressSummary:{scope:'all-rounds',totalRounds:2,successRounds:2,failedRounds:0,cancelledRounds:0,
    evidence:{version:1,rows:2,issues:[],byTarget:[2]}},
  comparisonContext:{version:1,protocolOnly:true,stationId:'station',revision:1,serial,protocol:'tcl',ruleVersion:1,
    asset:digest('board-A'),source:'board-label',verifiedAt:'2026-12-15T00:00:00Z',firmware:'A1',
    policy:digest('policy'),parameters:digest('rows'),rules:digest('rules'),planned:2},...patch
});

test('B05 / AC09-1: 3,2,1 inspecting 2 selects earlier 1, not 3; no fallback to interrupted/newer',()=>{
  const rows = [run(3),run(2),run(1)];
  assert.equal(recommendTaskComparison(rows,'2').beforeId,'1');
  rows[2].interrupted=true;
  assert.equal(recommendTaskComparison(rows,'2').beforeId,'');
  assert.equal(recommendTaskComparison([run(1),run(3),run(2)],'3').beforeId,'2');
  assert.equal(recommendTaskComparison([run(2),run(3,{parentTaskId:'1'}),run(1)],'3').beforeId,'1');
  assert.equal(recommendTaskComparison([run(3,{parentTaskId:'1'}),run(2),run(1,{inputHash:'x'})],'3').beforeId,'2');
  assert.ok(baselineSelection(rows,'2').issues.length);
});

test('AC09-2: verified board and equivalent serial policy permit remapping, not same COM or modified conditions',()=>{
  const a = run(1), b = run(2);
  const change = patch=>({...b,comparisonContext:{...b.comparisonContext,...patch}});
  const remapped=change({stationId:'other',revision:2});
  remapped.deviceRuns=[{...b.deviceRuns[0],deviceId:'RS232 COM20'}];
  assert.deepEqual(stressDifferences(a,remapped),[]);
  for(const patch of [{asset:digest('board-B')},{source:''},{ruleVersion:2},{policy:digest('diff')},{serial:{...serial,baudRate:4800}},{firmware:'A2'}]) {
    assert.ok(stressDifferences(a,change(patch)).length);
  }
  const altered={...change({parameters:'changed',rules:'changed'}),inputHash:'changed'};
  const issues=stressDifferences(a,altered).join(' ');
  for(const reason of ['参数表','规则','输入文件']) assert.match(issues,new RegExp(reason));
  assert.deepEqual(stressDifferences(a,change({firmware:'A2'}),{firmwareOnly:true}),[]);
  assert.ok(stressDifferences(a,altered,{firmwareOnly:true}).length);
  assert.equal(recommendTaskComparison([a,{...b,comparisonContext:undefined}],'2').beforeId,'');
});

test('AC09-3: ACK only, missing, repeated or cancelled rows cannot be a baseline',()=>{
  const { observeRound, newEvidence }=comparison();
  for(const variant of ['ack','missing','duplicate','cancelled','ok']) {
    const a=run(1),evidence=newEvidence();
    a.stressSummary.evidence=evidence;
    for(const index of [1,2]){
      if(variant==='missing' && index===2) break;
      observeRound(evidence,{index:variant==='duplicate'?1:index,targetIndex:0,status:variant==='cancelled'?'cancelled':'success',
        steps:[{id:'a',type:'rs232Query',status:'success'}],transactions:[{stepId:'a',role:'command',ack:'06',rx:variant==='ack'?null:'11'}]},script.steps);
    }
    assert.equal(recommendTaskComparison([run(2),a]).beforeId,variant==='ok'?'1':'',variant);
  }
});

test('station evidence derives from a verified masked binding and actual session, not a caller-supplied script',async()=>{
  const { boardLabel }=await import('../src/shared/stationBoard.js');
  const { verifiedStation }=require('../electron/lib/task-run-manifest.cjs');
  const board=await boardLabel('PRO-948257');
  assert.ok(!JSON.stringify(board).includes('PRO-948257'));
  assert.equal(await boardLabel('0123456789abcdef'),null);
  const station={id:'rig',revision:7,template,board,targets:{serial:{actualConfig:serial}}};
  assert.throws(()=>verifiedStation(station,{digest:digest('other'),firmware:'v1'}));
  const context=verifiedStation(station,{digest:board.digest,firmware:'v1'});
  assert.equal(context.asset,board.digest);
  assert.equal(context.source,'board-label');
  assert.equal(context.revision,7);
  const identity=createRunComparisonIdentity(script,{verifiedStation:context});
  assert.equal(identity.comparisonContext.asset,board.digest);
  assert.ok(!JSON.stringify(identity).includes('PRO-948257'));
  assert.ok(!createRunComparisonIdentity({...script,verifiedStation:context}).comparisonContext.asset);
});

function temp(t) {
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const base=fs.realpathSync(os.tmpdir()),folder=fs.mkdtempSync(path.join(base,'awb-comparable-'));
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync(folder)),base);
    assert.ok(path.basename(folder).startsWith('awb-comparable-'));
    fs.rmSync(folder,{recursive:true,force:true});
  });
  return folder;
}

test('local board binding survives the station store but never the portable template',async t=>{
  const directory=temp(t);
  const { boardLabel }=await import('../src/shared/stationBoard.js');
  const { stationTemplate }=await import('../electron/station-template.js');
  const { createStationStore }=require('../electron/lib/test-stations.cjs');
  const store=createStationStore({directory,listPorts:async()=>[{path:'COM4'}]});
  const board=await boardLabel('UNIT-0019A');
  const fixture={name:'fixture',deviceId:'',ip:null,serial:{path:'COM4',config:serial}};
  await store.save({...fixture,template:stationTemplate(fixture),board});
  const [loaded]=await store.list();
  assert.deepEqual(loaded.board,board);
  assert.ok(!JSON.stringify(loaded).includes('UNIT-0019A'));
  assert.ok(!Object.hasOwn(stationTemplate(loaded),'board'));
  await assert.rejects(store.save({...fixture,template:stationTemplate(fixture),board:{...board,plaintext:'oops'}}));
});

test('ACK-only journal: UI, exported Excel and MCP state the same reason, never leaking board evidence',async t=>{
  const root=temp(t),file=require('node:path').join(root,'summary.xlsx');
  const cp=require('../electron/lib/task-stress-checkpoint.cjs');
  const protocol=require('../electron/lib/task-protocol-review.cjs');
  const { baselineAudit }=require('../electron/lib/task-run-comparison.mjs');
  const record={...run(1),id:'task-123-aaa',scriptName:'fixture',script};
  cp.save(root,record);
  for(const index of [1,2]){
    const step={...script.steps[0],status:'success',index:0,roundIndex:index};
    protocol.retain(record,record.deviceRuns[0],step,{transactions:[{status:'acknowledged',tx:'AA',ack:'06'}]});
    cp.recordRound(root,record,record.deviceRuns[0],{index,steps:[step],status:'success',warnings:[]});
  }
  record.stressSummary=cp.summary(record);
  cp.acknowledge(root,record.id,false);
  const audit=baselineAudit(record);
  assert.equal(audit.eligible,false);
  assert.match(audit.issues[0],/ACK/);
  const reader=require('../electron/lib/mcp-task-review.cjs').createRunReader(()=>({...protocol.reviewRecord(record),isCurrent:()=>true}));
  const mcp=reader.call('test_run_review');
  assert.deepEqual(mcp.summary.baseline,audit);
  assert.ok(!JSON.stringify(mcp).includes(record.comparisonContext.asset));
  await require('../electron/lib/task-stress-export.cjs').exportStress(root,record,file);
  const zip=await require('../electron/lib/evidence-zip.cjs').openEvidenceZip(file);
  try {
    const bytes=[];
    await zip.stream('xl/worksheets/sheet1.xml',chunk=>bytes.push(chunk));
    assert.ok(Buffer.concat(bytes).toString('utf8').includes(audit.issues[0]));
  } finally {await zip.close();}
});
