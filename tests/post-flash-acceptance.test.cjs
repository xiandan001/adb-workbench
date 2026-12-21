const test=require('node:test');
const assert=require('node:assert/strict');
const {createAcceptance,verifyBootTarget,makeInspector}=require('../electron/lib/post-flash-acceptance.cjs');
const station={id:'one',revision:1,deviceId:'DEVICE12345'};
const receipt={jobId:'done',platform:'rk',firmwareId:'image',sha256:'a'.repeat(64),product:'test',writtenAt:200,location:'port1'};
const request={stationId:'one',revision:1,build:'v2',packageName:'com.test.app',version:'1.0'};
test('only an authenticated matching USB transport is inspected; swap invalidates samples',async()=>{
  const data={ok:true,adb:[{location:'port1',serial:station.deviceId}]};
  let reads=0,requests=0;
  const adb=async args=>{
    if(args[0]==='devices')return {ok:true,stdout:'List of devices attached\nDEVICE12345 device product:test transport_id:8\n'};
    requests++;
    assert.deepEqual(args.slice(0,3),['-t','8','shell']);
    assert.doesNotMatch(args[3],/\bam |settings put|reboot| start /);
    return {ok:true,stdout:['1','v2','1','Permission denied','versionName=1.0','66'].join('__V6_LINE__')};
  };
  const inspect=makeInspector(async()=>++reads===4?{ok:true,adb:[]}:data,adb);
  const signal=new AbortController().signal;
  const sample=await inspect(receipt,station,request,signal);
  assert.equal(sample.ready,'running');assert.equal(sample.app,'1.0');
  assert.equal(await inspect(receipt,station,request,signal),null);
  assert.equal(requests,2);
});
function fixture(options={}){
  const events=[];
  const manager=createAcceptance({stations:async()=>[station],now:()=>300,
    inspect:async()=>({boot:'1',build:'v1',wifi:'0',bluetooth:'1',app:null,ready:null}),
    publish:r=>events.push(r),...options});
  return {manager,events};
}
test('wireless observations are separate from switch requirements and proven connectivity',async()=>{
  async function check(suite,sample={}){
    const {manager,events}=fixture({inspect:async()=>({boot:'1',build:'v2',wifi:'0',bluetooth:'0',...sample})});
    manager.written(receipt);
    await manager.start('done',{...request,packageName:'',...suite});
    await manager.finished();
    return events.at(-1);
  }
  const read=await check({});
  assert.equal(read.checks.wifi.status,'observed');
  assert.equal(read.checks.bluetooth.connection,null);
  assert.equal((await check({wifi:'1'})).functional,'fail');
  assert.equal((await check({bluetooth:'0'})).checks.bluetooth.status,'pass');
  const suite={wifi:'connected',bluetooth:'connected'},on={wifi:'1',bluetooth:'1',wifiLink:'connected'};
  assert.equal((await check(suite,on)).functional,'unknown');
  assert.equal((await check(suite,{...on,bluetoothLink:'disconnected'})).functional,'fail');
  assert.equal((await check(suite,{...on,bluetoothLink:'connected'})).functional,'pass');
  await assert.rejects(check({wifi:'invalid'}),/invalid-wireless/);
});
test('a slow app can become ready after boot without another write or repeated power query',async()=>{
  let probes=0;
  const {manager,events}=fixture({pollMs:2,appWaitMs:500,inspect:async()=>{
    probes++;
    return {boot:'1',bootAt:300+probes,build:'v2',wifi:'1',bluetooth:'1',app:'1.0',ready:probes>1?'running':null};
  }});
  manager.written(receipt);
  await manager.start('done',request);
  await manager.finished();
  assert.equal(probes,2);
  assert.ok(events.some(row=>row.phase==='checking-app'&&row.boot==='pass'));
  assert.equal(events.at(-1).functional,'pass');
  assert.equal(events.at(-1).bootMs,101);
});

test('explicit recheck keeps original proof and suite, does not run twice, rejects stale runs',async()=>{
  let ready=false;
  const {manager,events}=fixture({pollMs:2,appWaitMs:10,inspect:async()=>({
    boot:'1',build:'v2',wifi:'1',bluetooth:'1',app:'1.0',ready:ready?'running':null})});
  manager.written(receipt);
  await manager.start('done',request);
  await manager.finished();
  const first=events.at(-1);
  assert.equal(first.phase,'app-timeout');
  assert.equal(first.functional,'unknown');
  ready=true;
  const repeat=()=>manager.recheck('done',first.runId,'rk','image');
  const both=await Promise.allSettled([repeat(),repeat()]);
  assert.equal(both.filter(row=>row.status==='fulfilled').length,1);
  await manager.finished();
  const next=events.at(-1);
  assert.equal(next.functional,'pass');
  assert.equal(next.recheckOf,first.runId);
  assert.deepEqual(next.request,first.request);
  assert.equal(next.writtenAt,first.writtenAt);
  assert.equal(next.bootMs,null);
  assert.deepEqual(manager.state('rk','image','done').history,[first]);
  await assert.rejects(repeat(),/stale/);
  manager.written({...receipt,jobId:'newer',writtenAt:400});
  await assert.rejects(manager.recheck('done',next.runId,'rk','image'),/changed/);
});
for(const platform of ['rk','mtk']) test('AC18-1 '+platform+' optional, idempotent, immutable write',async()=>{
  const {manager,events}=fixture();
  const job={...receipt,platform};
  manager.written(job);
  assert.equal(events.length,0);
  await manager.prepare({...job,jobId:'next'},request);
  manager.written({...job,jobId:'next'});
  await manager.finished();
  const last=events.at(-1);
  assert.equal(last.write,'written'); assert.equal(last.boot,'pass');assert.equal(last.functional,'fail');
  assert.equal(last.checks.app.status,'unknown');assert.equal(last.bootMs,100);
  await manager.start('next',request);
  assert.equal(events.at(-1).runId,last.runId);
});
test('AC18-2 no USB match => no device command; same port and different serial rejected',async()=>{
  const inventory={ok:true,adb:[{serial:'DIFFERENT',location:'port1'}]};
  const adb=async()=>assert.fail('no command');
  assert.equal(await verifyBootTarget(receipt,station,inventory,adb),null);
  assert.equal(await verifyBootTarget(receipt,{...station,deviceId:'0123456789ABCDEF'},inventory,adb),null);
  const {manager,events}=fixture({inspect:async()=>null,timeoutMs:4,pollMs:2});
  manager.written(receipt);
  await manager.start('done',request);
  await manager.finished();
  assert.equal(events.at(-1).boot,'unknown');
  assert.equal(events.at(-1).write,'written');
});
test('AC18-3 cancellation, locked target and injection rejection',async()=>{
  const {manager,events}=fixture({inspect:async()=>null,pollMs:1000});
  manager.written(receipt);
  await assert.rejects(manager.start('done',{...request,packageName:'pkg; restart'}));
  await manager.start('done',request);
  assert.equal(manager.busy(),true);
  manager.cancel('done');
  await manager.finished();
  assert.equal(events.at(-1).phase,'cancelled');assert.equal(events.at(-1).write,'written');
});
