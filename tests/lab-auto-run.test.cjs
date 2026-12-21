'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { createStationLeases, binding } = require('../electron/lib/station-leases.cjs');
const filename = require.resolve('../electron/lib/task-center.cjs');
const actual = createRequire(filename);
const sample = { id: 'one', name: 'Saved', steps: [{ id: 'd', type: 'delay', durationMs: 100 }] };

function setup(t, script = sample) {
  const station = { id: crypto.randomUUID(), revision: 1, deviceId: 'test-only' };
  const device = { id: station.deviceId, status: 'device', generation: 7, transport: 'adb' };
  const auth = { role: 'executor', organization: 'lab', project: 'local', owner: 'qa', stations: [station.id], autoRun: true };
  const state = { script: structuredClone(script), workers: [], grants: 0 };
  const config = { baudRate: 9600, parity: 'none', dataBits: 8, stopBits: 1, flowControl: 'none' };
  const serial = { status: 'connected', path: 'COM-TEST', config, sessionId: 'test-session' };
  const ip = { status: 'connected', sessionId: 'test-net', mode: 'tcp-client', host: '192.0.2.42', port: 1234, localPort: 1234 };
  station.serial = { path: serial.path, config, identity: '0403:6001:test-adapter' };
  station.ip = { mode: ip.mode, host: ip.host, port: ip.port };
  const leases = () => { state.grants++; return { isCurrent: () => true, release() {} }; };
  const ctx = { module: { exports: {} }, console, JSON, process, AbortController, Buffer, setTimeout, clearTimeout, setInterval, clearInterval,
    require(name) {
      if (name === 'electron') return {app:{getPath:()=>'.'}};
      if (name === './adb-runtime.cjs') return {getAdbCommand:()=>'',runAdb:()=>assert.fail('no adb')};
      if (name === './test-stations.cjs') return {getStationStore:()=>({list:async()=>[station]})};
      if (name === './device-discovery.cjs') return {listDevices:async()=>{state.probe?.();return [device];}};
      if (name === './device-registry.cjs') return {resolveDeviceRef:()=>device};
      if (name === './workbench-activity.cjs') return {begin(){},finish(){},update(){}};
      if (name === './lab-network.cjs') return {currentGrant:()=>auth,onResult:r=>{state.result=r;}};
      if (name === './serial.cjs') return {
        snapshot:()=>({config}),protocolTaskConnection:()=>({...serial}),reserveProtocolTask:leases,
        listProtocolPorts:async()=>[{path:serial.path,vendorId:'0403',productId:'6001',serialNumber:'test-adapter'}]};
      if (name === './ip-control-ipc.cjs') return {protocolTaskTarget:()=>({...ip}),reserveProtocolTask:leases};
      if (name === './task-rerun.cjs') return {...actual(name),captureRunSnapshot:async()=>{state.capture?.();return {inputs:[]};}};
      if (name === 'worker_threads') return {Worker:class{constructor(){assert.fail('no real worker');}}};
      if (['./app-context.cjs','./vip.cjs','./inspection.cjs','./performance-monitor.cjs','./ai-analyze.cjs'].includes(name)) return {};
      return actual(name);
    } };
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),ctx,{filename});
  ctx.readScripts=()=>[state.script];ctx.readHistory=()=>[];ctx.writeHistory=()=>{};
  ctx.resolveTaskArtifactBaseDir=()=>'';
  ctx.broadcastTask=ctx.broadcastState=ctx.ensureRunManifest=()=>{};
  ctx.startWorkerTask=task=>{state.workers.push(ctx.toWorkerTask(task));return {ok:true};};
  const api=ctx.module.exports;
  const queue=createStationLeases({inspectDraft:req=>api.inspectQueueDraft(req,req.autoRun===true)});
  api.attachStationQueue(queue);
  const digest=api.listLabScripts()[0]?.digest;
  auth.autoKey='c'.repeat(64);
  auth.approvedScripts=[{scriptId:script.id,digest}];
  queue.setOnline(true,auth);
  const req={stationId:station.id,revision:station.revision,scriptId:script.id,scriptDigest:digest,autoRun:true};
  const inspect=()=>api.inspectQueueDraft(req,true);
  const enqueue=async()=>{
    const plan=await inspect();
    const job=queue.enqueue({...plan,...auth,reason:'authorized LAN',shared:true});
    assert.equal(job.status,'reserved');
    const permit={...job,scriptDigest:digest,autoKey:auth.autoKey,binding:binding(plan)};
    const current=()=>queue.snapshot().jobs.some(j=>j.taskId===permit.taskId&&j.status==='reserved'&&j.fence===permit.fence);
    return {permit,current,run:()=>api.runLabReservation(permit,current)};
  };
  t.after(async()=>{
    for(const task of state.workers) await ctx.finishWorkerTask({...task.comparison,deviceRuns:task.deviceRuns,id:task.id,status:'success'});
  });
  return {api,state,station,ip,serial,auth,device,enqueue,queue,inspect,ctx,req};
}

test('automatic admission executes exact saved simple tests once without a renderer',async t=>{
  const h=setup(t);
  const {permit,run}=await h.enqueue();
  assert.equal((await run()).ok,true);
  assert.equal(h.state.workers[0].id,permit.taskId);
  assert.equal((await run()).ok,false);
  assert.equal(h.state.workers.length,1);
});

const serialStep={id:'serial',type:'rs232Query',rs232CommandId:'lango-005'};
const ipStep={id:'ip',type:'ipControlQuery',ipCommandId:'tcl-015'};
const scriptWith=(...steps)=>({...sample,mode:'stress',loop:{count:5},steps});
for(const [label,step,key] of [['RS232',serialStep,'serial'],['IP Control',ipStep,'ip']]){
  test(label+' read-only stress can queue while busy and starts once after strict preflight', async t=>{
    const h=setup(t,scriptWith(step));
    h[key].busy=true;
    assert.equal((await h.inspect()).autoEligible,true);
    const {run}=await h.enqueue();
    assert.equal((await run()).code,'RESOURCE_BUSY');
    assert.equal(h.state.workers.length,0);
    assert.equal(h.state.grants,0);
    h[key].busy=false;
    assert.equal((await run()).ok,true);
    assert.equal(h.state.grants,1);
    assert.equal(h.state.workers.length,1);
    assert.equal(h.state.workers[0].sender,null);
  });
  test(label+' replaced session invalidates an otherwise identical plan', async t=>{
    const h=setup(t,scriptWith(step));
    const {run}=await h.enqueue();
    h[key].sessionId='new';
    assert.equal((await run()).code,'STALE_BINDING');
    assert.equal(h.state.grants,0);
    assert.equal(h.state.workers.length,0);
  });
}

test('only explicit safe steps qualify; arbitrary shell, external processes, writes and unconfirmed reports remain manual',async t=>{
  const h=setup(t);
  const policy=require('../electron/lib/lab-task-policy.cjs');
  const check={ok:true,station:h.station};
  const allowed=steps=>policy.autoEligible(scriptWith(...steps),check);
  assert.equal(allowed([{type:'shell',command:'getprop ro.product.model'},{type:'screenshot'},{type:'perfSnapshot'}]),true);
  for(const step of [
    {type:'shell',command:'getprop ro.product.model && reboot'},
    {type:'shell',command:'reboot'},{type:'unknown'},{type:'installApk'},{type:'pushFile'},
    {type:'keyevent',keyCode:'KEYCODE_POWER'},{type:'keyevent',keyCode:'3; reboot'},
    {type:'inspection',includeAiSummary:true},{type:'externalScript'},{type:'screenshot',localPath:'file'},
  ])assert.equal(allowed([...sample.steps,step]),false);
  assert.equal(policy.autoEligible({...sample,report:{includeAiSummary:true}},check),false);
  h.station.board={digest:'b'.repeat(64)};
  assert.equal((await h.inspect()).autoEligible,false);
  assert.equal((await (await h.enqueue()).run()).code,'MANUAL_REQUIRED');
  assert.equal(h.state.workers.length,0);
});

test('verified serial read snapshots outside the legacy IP query list use canonical XBH and TCL bytes only', async t=>{
  const snapshot=(id,hex)=>({type:'rs232Query',id,rs232CommandId:id,rs232Command:{id,hex}});
  const h=setup(t,scriptWith(snapshot('lango-049','FE08584248434D440234CF'),snapshot('tcl-012','AA0676001642')));
  assert.equal((await h.inspect()).autoEligible,true);
  assert.equal((await (await h.enqueue()).run()).ok,true);
  assert.equal(h.state.grants,1);
  const {autoEligible}=require('../electron/lib/lab-task-policy.cjs');
  const facts={ok:true,station:h.station,rs232Commands:[{stepId:'tcl-012',commandId:'tcl-012',hex:'AA0676001642',finalCheck:true}]};
  const one=scriptWith(h.state.script.steps[1]);
  assert.equal(autoEligible(one,facts),true);
  for(const patch of [{hex:'FF'},{finalCheck:false},{singleOnly:true},{requiresConfirmation:true},{receiveOnly:true},{transition:true}]){
    assert.equal(autoEligible(one,{...facts,rs232Commands:[{...facts.rs232Commands[0],...patch}]}),false);
  }
});

test('reviewed serial writes cannot consume a synthetic confirmation through the automatic route',async t=>{
  const h=setup(t,scriptWith({id:'write',type:'rs232Query',rs232CommandId:'lango-042',
    rs232Command:{id:'lango-042',hex:'FE09584248434D44030314CF'}}));
  assert.equal((await h.inspect()).autoEligible,false);
  assert.equal((await (await h.enqueue()).run()).code,'MANUAL_REQUIRED');
  assert.equal(h.state.workers.length+h.state.grants,0);
});

test('script edits and late target generations cannot redirect an automatic launch',async t=>{
  const h=setup(t);
  const {run}=await h.enqueue();
  const original=h.state.script;
  h.state.script={...sample,steps:[{id:'d',type:'shell',command:'reboot'}]};
  assert.equal((await run()).code,'STALE_BINDING');
  h.state.script=original;
  h.device.generation++;
  assert.equal((await run()).code,'STALE_BINDING');
  h.device.status='offline';
  assert.equal((await run()).code,'TASK_TARGET_OFFLINE');
  assert.equal(h.state.workers.length,0);
});

test('station, role and reservation controls are re-checked after asynchronous discovery',async t=>{
  const h=setup(t);
  const {run,permit}=await h.enqueue();
  h.auth.autoRun=false;
  assert.equal((await run()).code,'STATION_FORBIDDEN');
  h.auth.autoRun=true;
  assert.equal((await h.api.runLabReservation(permit,()=>false)).code,'STATION_FORBIDDEN');
  h.state.probe=()=>{h.auth.autoRun=false;};
  assert.equal((await run()).code,'STATION_FORBIDDEN');
  assert.equal(h.state.workers.length,0);
});

test('revocation after reservation consumption still prevents worker start',async t=>{
  const h=setup(t);
  const {run}=await h.enqueue();
  h.state.capture=()=>{h.auth.autoRun=false;};
  await run();
  assert.equal(h.state.workers.length,0);
  assert.equal(h.state.result.status,'failed');
});

test('renderer options can never opt a user into automatic IP Control',async t=>{
  const h=setup(t,scriptWith(ipStep));
  const {permit}=await h.enqueue();
  const result=await h.api.runInlineScript(h.state.script,[],null,{scriptId:sample.id,queueTaskId:permit.taskId,
    stationId:h.station.id,autoRun:true,labReservation:true,preflightFingerprint:'forged'});
  assert.equal(result.code,'TASK_PREFLIGHT_CHANGED');
  assert.equal(h.state.grants+h.state.workers.length,0);
});

test('the actual queue exposes busy and preflight rejection without leaking device metadata',async t=>{
  const h=setup(t);
  const request={...h.req,organization:h.auth.organization,project:h.auth.project,
    autoKey:h.auth.autoKey,approvedBy:h.auth.owner,runKey:'LAN-order'};
  h.device.status='offline';
  assert.equal((await h.queue.queueDraft(request)).code,'DEVICE_OFFLINE');
  assert.equal(h.queue.snapshot().jobs.length,0);
  h.device.status='device';
  h.ctx.taskTargetInUse=()=>true;
  const reservation=await h.queue.queueDraft(request);
  assert.equal(reservation.status,'reserved');
  const job=h.queue.snapshot().jobs[0];
  const current=()=>h.queue.autoCurrent(job.taskId,job.fence);
  assert.equal((await h.api.runLabReservation(job,current)).code,'RESOURCE_BUSY');
  assert.equal(h.state.workers.length,0);
  h.ctx.taskTargetInUse=()=>false;
  const results=await Promise.all([h.api.runLabReservation(job,current),h.api.runLabReservation(job,current)]);
  assert.equal(results.filter(r=>r.ok).length,1);
  assert.equal(h.state.workers.length,1);
});

test('only the exact delegated snapshot is executable, not other scripts, approval versions or same-ID mutations',async t=>{
  const h=setup(t);
  const {run,permit,current}=await h.enqueue();
  assert.equal((await h.api.runLabReservation({...permit,autoKey:'different'},current)).code,'STATION_FORBIDDEN');
  h.auth.approvedScripts=[];
  assert.equal((await run()).code,'STATION_FORBIDDEN');
  h.auth.approvedScripts=[{scriptId:permit.scriptId,digest:permit.scriptDigest}];
  h.state.script.steps[0].durationMs++;
  assert.equal((await run()).code,'STALE_BINDING');
  assert.equal(h.state.workers.length,0);
});

test('built-in smoke test can launch without prompting; new commands with the same name cannot',async t=>{
  const h=setup(t,{id:'default-smoke-test',name:'smoke',steps:[
    {id:'model',type:'shell',command:'getprop ro.product.model'},
    {id:'screen',type:'screenshot'},{id:'device',type:'perfSnapshot'}]});
  assert.equal((await h.inspect()).autoEligible,true);
  assert.equal((await (await h.enqueue()).run()).ok,true);
  assert.equal(h.state.workers.length,1);
});
