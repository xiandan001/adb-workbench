const test = require('node:test');
const assert = require('node:assert/strict');
const { createStationLeases, digest } = require('../electron/lib/station-leases.cjs');
const { createHub, createExecutor } = require('../electron/lib/lab-dispatch.cjs');

const hubId = '0'.repeat(64);
const script = { scriptId:'script-01', name:'Screen test', digest:digest('saved-v1') };
const setup = () => {
  let time = 10_000, persisted;
  const now = () => time;
  const stations = new Map();
  const make = () => createHub({ now, initial:persisted, persist:value => { persisted=structuredClone(value); },
    authorize:(peerId,stationId) => stations.get(peerId) === stationId });
  const hub = make();

  function client(label, inspect) {
    const peerId = digest(label), stationId = 'station-'+label;
    const grant = { organization:'lab-unit', project:'test', role:'executor', stations:[stationId], owner:label };
    stations.set(peerId,stationId);
    const plan = { stationId, stationRevision:1, targetGeneration:'USB-a:1', scriptId:script.scriptId,
      resources:['device:fake'], fingerprint:'confirmed' };
    let journal;
    const connect = () => {
      const queue = createStationLeases({ now, initial:journal, inspectDraft:inspect || (async () => plan),
        persist:value => { journal=structuredClone(value); } });
      queue.setOnline(true,grant);
      const state = { scripts:[script], revision:1, share:[script], grant };
      const exec = createExecutor({ now, hubId, peerId, queue, grant:()=>state.grant, shared:()=>state.share,
        scripts:()=>state.scripts, station: async id => ({ id, revision:state.revision }) });
      const poll = async (manager=hub) => manager.poll(peerId,await exec.poll(stationId));
      const sync = async (manager=hub) => exec.receive((await poll(manager)).orders);
      return { queue, exec, target:{peerId,stationId,revision:1,scriptId:script.scriptId,digest:script.digest},
        state, poll, sync, grant, plan, peerId, stationId, restart:connect };
    };
    return connect();
  }
  return { hub, client, restart:make, stations, advance:n=>{time+=n;} };
};

test('explicit coverage hands an undelivered offline order to one pinned compatible spare exactly once',async()=>{
  const {hub,client,restart,advance}=setup();
  const a=client('A'),b=client('B');
  await a.sync();await b.sync();
  const command={requestId:'coverage',targets:[a.target],coverage:{minutes:4,backups:[{peerId:a.peerId,target:b.target,minutes:1}]}};
  const batch=await hub.dispatch(command);
  assert.equal((await b.poll()).orders.length,0);
  advance(31000);
  const first=await b.poll();
  assert.equal(first.orders[0].id,batch.jobs[0].id);
  assert.equal(first.orders[0].stationId,b.stationId);
  const recovered=restart();
  assert.equal((await recovered.dispatch(command)).jobs[0].peerId,b.peerId);
  await a.sync(recovered);await b.sync(recovered);await b.sync(recovered);
  assert.equal(a.queue.snapshot().jobs.length,0);
  assert.equal(b.queue.snapshot().jobs.length,1);
});

test('no duplicate after lost receipt, expired budget, altered digest, or revoked pairing',async()=>{
  for(const event of ['offered','late','changed','revoked']){
    const {hub,client,advance,restart,stations}=setup();
    const a=client('A'),b=client('B');
    await a.sync();await b.sync();
    const command={requestId:'cover',targets:[a.target],coverage:{minutes:3,backups:[{peerId:a.peerId,target:b.target,minutes:2}]}};
    await hub.dispatch(command);
    if(event==='offered')assert.equal((await a.poll()).orders.length,1);
    if(event==='revoked')stations.delete(a.peerId);
    const next=restart();
    advance(event==='late'?61000:31000);
    const scripts=[event==='changed'?{...script,digest:digest('different')}:script];
    assert.equal((await next.poll(b.peerId,{stationId:b.stationId,revision:1,receipts:[],scripts})).orders.length,0,event);
  }
});

test('pause persists before delivery and resume preserves timing, scope and revalidation',async()=>{
  const {hub,client,restart,advance}=setup(),a=client('pause');
  await a.sync();
  const {jobs:[scheduled]}=await hub.dispatch({requestId:'pause',targets:[a.target],scheduledAt:25000});
  await assert.rejects(hub.pause(scheduled.id,true,()=>false),/LAB_CANCEL/);
  await hub.pause(scheduled.id,true);
  const next=restart();
  assert.equal(next.snapshot().jobs[0].status,'paused');
  assert.equal((await a.poll(next)).orders.length,0);
  await next.pause(scheduled.id,false);
  assert.equal((await a.poll(next)).orders.length,0);
  advance(16000);
  assert.equal((await a.poll(next)).orders.length,1);
  await assert.rejects(next.pause(scheduled.id,true),/LAB_CANCEL/);
  await assert.rejects(next.cancel(scheduled.id,()=>false),/LAB_TARGET/);
});

test('pauses cannot be lifted by a receipt or a reconfigured station',async()=>{
  const {hub,client}=setup(),a=client('pause');
  await a.sync();
  const {jobs:[job]}=await hub.dispatch({requestId:'pause',targets:[a.target]});
  await hub.pause(job.id,true);
  const result=await hub.poll(a.peerId,{stationId:a.stationId,revision:2,scripts:[script],
    receipts:[{id:job.id,status:'completed',taskId:'forged',code:'',seq:1}]});
  assert.equal(result.orders.length,0);
  assert.equal(hub.snapshot().jobs[0].status,'paused');
  await assert.rejects(hub.pause(job.id,false),/LAB_TARGET/);
  await hub.cancel(job.id);
  assert.equal(hub.snapshot().jobs[0].status,'cancelled');
});

test('scheduled orders survive manager restart and become eligible once, only at the requested time',async()=>{
  const {hub,client,restart,advance}=setup();
  const a=client('schedule'), b=client('other');
  await a.sync();await b.sync();
  const order={requestId:'scheduled',targets:[a.target],scheduledAt:20000};
  const batch=await hub.dispatch(order);
  assert.equal(batch.jobs[0].status,'scheduled');
  await assert.rejects(hub.dispatch({...order,scheduledAt:20100}),/LAB_REQUEST/);
  await assert.rejects(hub.dispatch({...order,requestId:'late',scheduledAt:9*86400000}),/LAB_REQUEST/);
  const second=await hub.dispatch({...order,requestId:'other',targets:[b.target]});
  await hub.cancel(second.jobs[0].id);
  const next=restart();
  advance(9999);
  assert.equal((await a.poll(next)).orders.length,0);
  advance(1);
  assert.equal((await a.poll(next)).orders[0].id,batch.jobs[0].id);
  assert.equal((await b.poll(next)).orders.length,0);
  await a.sync(next);
  await a.sync(next);
  assert.equal(a.queue.snapshot().jobs.length,1);
  assert.equal(a.queue.snapshot().jobs[0].status,'pending-approval');
});

test('scheduled orders expire while offline and never resume with a changed target',async()=>{
  const {hub,client,advance}=setup();
  const a=client('schedule'),b=client('changed');
  await a.sync();await b.sync();
  await hub.dispatch({requestId:'planned',targets:[a.target,b.target],scheduledAt:20000});
  assert.equal((await hub.poll(b.peerId,{stationId:b.stationId,revision:2,receipts:[],scripts:[script]})).orders.length,0);
  advance(310001);
  assert.equal((await a.poll()).orders.length,0);
  assert.deepEqual(hub.snapshot().jobs.map(row=>row.status),['expired','stale']);
});

test('one batch selects two distinct PCs and creates only preflighted local approval drafts', async () => {
  const { hub,client } = setup();
  const a=client('A'), b=client('B');
  await Promise.all([a.sync(),b.sync()]);
  const command = {requestId:'batch-1', targets:[a.target,b.target]};
  const [first,duplicate] = await Promise.all([hub.dispatch(command),hub.dispatch(command)]);
  assert.deepEqual(first,duplicate);
  assert.equal(first.jobs.length,2);
  await assert.rejects(hub.dispatch({...command,targets:[a.target]}),/LAB_REQUEST/);
  await a.sync(); await b.sync();
  for(const item of [a,b]){
    const jobs=item.queue.snapshot().jobs;
    assert.equal(jobs.length,1);
    assert.equal(jobs[0].status,'pending-approval');
    assert.equal(item.queue.start(jobs[0].taskId,item.plan).ok,false);
    await item.sync();
  }
  assert.deepEqual(hub.snapshot().jobs.map(j=>j.status),['pending-approval','pending-approval']);
  const taskId = a.queue.snapshot().jobs[0].taskId;
  a.queue.approve(taskId);
  const lease=a.queue.start(taskId,a.plan);
  await a.sync();
  assert.equal(hub.snapshot().jobs.find(j=>j.peerId===a.peerId).status,'running');
  await assert.rejects(hub.cancel(first.jobs[0].id),/LAB_CANCEL/);
  await hub.cancel(first.jobs[1].id);
  await b.sync(); await b.sync();
  assert.equal(b.queue.snapshot().jobs[0].status,'cancelled');
  a.queue.complete(taskId,lease.fence,'completed');
  await a.sync();
  assert.deepEqual(hub.snapshot().jobs.map(j=>j.status),['completed','cancelled']);
});

for(const success of [true,false]) test('pilot dispatch holds later work pending the first durable receipt: '+success,async()=>{
  const {hub,client,restart}=setup();
  const a=client('first'),b=client('second');
  await a.sync();await b.sync();
  const payload={requestId:'staged',targets:[a.target,b.target]};
  const sent=await hub.dispatch(payload,true);
  assert.equal(sent.jobs[1].status,'held');
  await assert.rejects(hub.dispatch(payload),/LAB_REQUEST/);
  await assert.rejects(hub.dispatch({...payload,targets:payload.targets.slice().reverse()},true),/LAB_REQUEST/);
  const reopened=restart();
  await a.sync(reopened);await b.sync(reopened);
  assert.equal(b.queue.snapshot().jobs.length,0);
  const id=a.queue.snapshot().jobs[0].taskId;
  a.queue.approve(id);
  const lease=a.queue.start(id,a.plan);
  a.queue.complete(id,lease.fence,success?'completed':'failed');
  await a.sync(reopened);await b.sync(reopened);await b.sync(reopened);
  assert.equal(b.queue.snapshot().jobs.length,success?1:0);
  assert.equal(reopened.snapshot().jobs[1].status,success?'pending-approval':'cancelled');
});

test('network loss, both ends restarting and duplicate orders never start a second execution', async () => {
  const {hub,client,restart,advance}=setup();
  const a=client('A');
  await a.sync();
  const batch = {requestId:'same-id',targets:[a.target]};
  await hub.dispatch(batch);
  const {orders}=await a.poll();
  await a.exec.receive(orders);
  advance(31000);
  assert.equal(hub.snapshot().stations[0].online,false);
  await assert.rejects(hub.dispatch({...batch,requestId:'next'}),/LAB_OFFLINE/);
  const next=restart(), rejoined=a.restart();
  await rejoined.exec.receive(orders);
  await rejoined.sync(next);
  const retried=await next.dispatch(batch);
  assert.equal(retried.jobs[0].status,'pending-approval');
  assert.equal(rejoined.queue.snapshot().jobs.length,1);
  await next.revoke(a.peerId);
  assert.equal(next.snapshot().stations.length,0);
  assert.equal(next.snapshot().jobs[0].status,'revoked');
  assert.deepEqual((await rejoined.poll(next)).orders,[]);
});

test('stale scripts, closed grants, untrusted parameters and unshared names cannot enter the queue',async()=>{
  const {hub,client,stations}=setup(),a=client('A'),b=client('B');
  a.state.scripts=[{...script,command:'sensitive'}, {...script,scriptId:'private',name:'secret'}];
  await a.sync();await b.sync();
  assert.deepEqual(hub.snapshot().stations[0].scripts,[script]);
  const batch={requestId:'one',targets:[a.target]};
  await assert.rejects(hub.dispatch({...batch,targets:[{...a.target,command:'arbitrary'}]}),/LAB_REQUEST/);
  await assert.rejects(hub.dispatch({...batch,targets:[a.target,{...b.target,digest:digest('changed')}]}),/LAB_SCRIPT/);
  assert.equal(hub.snapshot().jobs.length,0);
  await hub.dispatch(batch);
  const {orders}=await a.poll();
  await assert.rejects(a.exec.receive([{...orders[0],steps:[{command:'not-local'}]}]),/LAB_REQUEST/);
  await assert.rejects(b.exec.receive(orders),/LAB_TARGET/);
  a.state.scripts=[{...script,digest:digest('saved-v2')}];
  await a.exec.receive(orders);await a.sync();
  assert.equal(a.queue.snapshot().jobs.length,0);
  assert.equal(hub.snapshot().jobs[0].status,'rejected');
  stations.delete(a.peerId);
  await assert.rejects(a.poll(),/LAB_TARGET/);
});

test('failed local preflight never yields a reservation; errors are projected without raw text',async()=>{
  const {hub,client}=setup(),a=client('A',async()=>{throw Error('secret-device-name');});
  await a.sync();
  await hub.dispatch({requestId:'one',targets:[a.target]});
  await a.sync();await a.sync();
  assert.equal(a.queue.snapshot().jobs.length,0);
  assert.equal(hub.snapshot().jobs[0].code,'PREFLIGHT_FAILED');
  assert.doesNotMatch(JSON.stringify(hub.snapshot()),/secret-device-name/);
});

test('storage failure cannot expose orders; expired or previously paired requests cannot execute',async()=>{
  let time=1000,fail=true,pair='original',state;
  const a=setup().client('A');
  const load=()=>createHub({initial:state,now:()=>time,authorize:()=>true,pairingId:()=>pair,
    persist:async next=>{if(fail)throw Error('disk');state=structuredClone(next);}});
  const hub=load();
  await a.poll(hub);
  const first={requestId:'first',targets:[a.target]};
  await assert.rejects(hub.dispatch(first),/LAB_STORAGE/);
  assert.deepEqual((await a.poll(hub)).orders,[]);
  fail=false;
  await hub.dispatch(first);
  time+=300001;
  assert.deepEqual((await a.poll(hub)).orders,[]);
  assert.equal(hub.snapshot().jobs[0].status,'expired');
  await hub.dispatch({...first,requestId:'second'});
  pair='re-approved';
  const recovered=load();
  assert.deepEqual((await a.poll(recovered)).orders,[]);
  assert.equal(recovered.snapshot().jobs[1].status,'revoked');
  await assert.rejects(recovered.cancel(state.jobs[1].id),/LAB_TARGET/);
});

test('replayed cancellation before first delivery never creates a draft',async()=>{
  const {hub,client}=setup(),a=client('A');
  await a.sync();
  const {jobs}=await hub.dispatch({requestId:'batch',targets:[a.target]});
  const stale=(await a.poll()).orders;
  await hub.cancel(jobs[0].id);
  await a.sync();await a.sync();
  await a.exec.receive(stale);
  assert.equal(a.queue.snapshot().jobs.length,0);
  assert.equal(hub.snapshot().jobs[0].status,'cancelled');
});

test('the real Task Center preflight projects only metadata, pins local contents and returns numeric progress',async t=>{
  const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'lab-dispatch-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const filename=require.resolve('../electron/lib/task-center.cjs');
  const actual=require('node:module').createRequire(filename);
  const stationId=require('node:crypto').randomUUID();
  const station={id:stationId,deviceId:'PRIVATE-SERIAL',revision:1};
  let probes=0;
  const desktop={module:{exports:{}},process,Buffer,JSON,console,setTimeout,clearTimeout,setInterval,clearInterval,AbortController,
    require(name){
      if(name==='electron')return {app:{getPath:()=>dir}};
      if(name==='worker_threads')return {Worker:class{constructor(){assert.fail('no worker');}}};
      if(name==='./device-discovery.cjs')return {listDevices:async()=>{
        probes++;
        return [{id:station.deviceId,generation:41,status:'device'}];
      }};
      if(name==='./test-stations.cjs')return {getStationStore:()=>({list:async()=>[station]})};
      if(['./serial.cjs','./adb-runtime.cjs','./vip.cjs','./inspection.cjs','./performance-monitor.cjs','./ai-analyze.cjs'].includes(name))return {};
      return actual(name);
    }};
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),desktop,{filename});
  const api=desktop.module.exports;
  const raw={id:'test',name:'Test',steps:[{id:'one',type:'shell',command:'private'}]};
  desktop.writeScripts([raw,{id:'blocked',name:'Blocked',steps:[{type:'firmware'}]}]);
  const entries=api.listLabScripts();
  assert.equal(entries.length,1);
  const [local]=entries;
  assert.deepEqual(Object.keys(local).sort(),['digest','name','scriptId']);
  assert.doesNotMatch(JSON.stringify(entries),/private|PRIVATE-SERIAL/);
  assert.equal(probes,0);
  const request={stationId,revision:1,scriptId:local.scriptId,scriptDigest:local.digest};
  const plan=await api.inspectQueueDraft(request);
  assert.equal(plan.stationId,stationId);
  assert.equal(probes,1);
  desktop.writeScripts([{...raw,steps:[{...raw.steps[0],command:'updated'}]}]);
  assert.equal(await api.inspectQueueDraft(request),null);
  assert.equal(probes,1);
  assert.notEqual(api.listLabScripts()[0].digest,local.digest);
  assert.equal(api.getLabProgress('missing'),null);
  desktop.applyWorkerTaskUpdate({id:'active',status:'running',completedSteps:3,failedSteps:1,totalSteps:9,logs:['hidden']});
  assert.deepEqual({...api.getLabProgress('active')},{completed:4,total:9});
});
