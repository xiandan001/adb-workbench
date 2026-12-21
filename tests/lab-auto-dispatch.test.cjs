const { test }=require('node:test');
const assert=require('node:assert/strict');
const {createStationLeases,digest}=require('../electron/lib/station-leases.cjs');
const {createHub,createExecutor}=require('../electron/lib/lab-dispatch.cjs');
const {authorizeScripts,authorization}=require('../electron/lib/lab-automation.cjs');

function fixture({eligible=true,rejection,busy=false,board}={}){
  const hubId=digest('manager'),peerId=digest('station'),pairId='pair-v1';
  const item={scriptId:'test',digest:digest('script-v1'),name:'Test'};
  const pair={id:pairId,stationId:'s',revision:1};
  const profile={pair,hub:{fingerprint:'pinned'}};
  const scripts=()=>[item];
  let now=1000, active=true;
  const clock=()=>now;
  const owner={organization:'org',project:'project',owner:'worker',stations:['s'],role:'executor'};
  const grant=()=>active?{...owner,...authorization(profile)}:null;
  const plan={kind:'task',stationId:'s',stationRevision:1,scriptId:'test',resources:['port:fixture'],
    targetGeneration:'current',fingerprint:'snapshot',autoEligible:eligible};
  const queue=createStationLeases({now:clock,inspectDraft:async request=>{
    if(rejection)throw Error(rejection);
    assert.equal(request.scriptDigest,item.digest);
    return plan;
  }});
  const setAuto=enabled=>{
    profile.automation=enabled?authorizeScripts(profile,scripts()):null;
    queue.setOnline(true,grant());
  };
  setAuto(true);
  const runs=[];
  const hub=createHub({authorize:()=>true,now:clock,persist:()=>{}});
  let hooks={};
  const agent=createExecutor({hubId,peerId,pairId,queue,station:async()=>({id:'s',revision:1,board}),grant,scripts,now:clock,
    confirmStart:async payload=>{
      await hooks.beforePermit?.(payload);
      return hub.permit(peerId,payload);
    },
    runReservation:async(job,current)=>{
      await hooks.before?.();
      if(!current())return {ok:false,code:'STATION_FORBIDDEN'};
      if(busy){busy=false;return {ok:false,code:'RESOURCE_BUSY'};}
      assert.equal(queue.start(job.taskId,plan).ok,true);
      runs.push(job.taskId);
      assert.equal(queue.complete(job.taskId,job.fence,'completed').ok,true);
      return {ok:true};
    }});
  const poll=async()=>{
    const result=await hub.poll(peerId,await agent.poll('s'));
    await agent.receive(result.orders);
    return result.orders;
  };
  const send=async(requestId='request')=>{
    await poll();
    await hub.dispatch({requestId,targets:[{peerId,stationId:'s',revision:1,scriptId:item.scriptId,digest:item.digest}]});
    return poll();
  };
  return {hooks,send,poll,setAuto,runs,hub,queue,agent,item,plan,wait:()=>{now+=4000;},
    offline:()=>{active=false;queue.setOnline(false);},online:()=>{active=true;queue.setOnline(true,grant());}};
}

test('one local consent runs each authorized assignment once and returns the same task ID',async()=>{
  const f=fixture();
  const orders=await f.send();
  await f.agent.receive(orders);
  await f.poll();
  assert.deepEqual(f.runs,[f.hub.snapshot().jobs[0].taskId]);
  assert.equal(f.hub.snapshot().jobs[0].status,'completed');
  await f.send('again');
  assert.equal(f.runs.length,2);
});
test('busy tests wait in order, recheck when free, and do not need a second approval',async()=>{
  const f=fixture({busy:true});
  await f.send();
  assert.equal(f.queue.snapshot().jobs[0].status,'queued');
  assert.equal(f.runs.length,0);
  f.wait();await f.poll();
  assert.equal(f.runs.length,1);
});
test('the station forecasts board or script checks without sharing identifying material or granting authority',async()=>{
  const policy=require('../electron/lib/lab-task-policy.cjs');
  const simple={steps:[{type:'delay'}]};
  const f=fixture({board:{digest:'private'},eligible:false});
  f.item.hint=policy.eligibilityHint(simple);
  assert.equal(f.item.hint,'auto');
  assert.equal(policy.eligibilityHint({steps:[{type:'shell',command:'private'}]}),'manual');
  assert.equal(policy.eligibilityHint({...simple,report:{includeAiSummary:true}}),'ai');
  const entry=await f.agent.poll('s');
  assert.deepEqual(entry.automation.hints,['board']);
  assert.doesNotMatch(JSON.stringify(entry),/private/);
  await f.send();
  assert.equal(f.hub.snapshot().stations[0].scripts[0].hint,'board');
  assert.equal(f.queue.snapshot().jobs[0].status,'pending-approval');
  assert.equal(f.runs.length,0);
});

test('manual, changed, risky and revoked scripts cannot run unattended',async()=>{
  for(const kind of ['manual','changed','risky','revoked']){
    const f=fixture({eligible:kind!=='risky'});
    if(kind==='manual')f.setAuto(false);
    if(kind==='changed')f.item.digest=digest('changed');
    if(kind==='revoked')f.hooks.before=()=>f.setAuto(false);
    await f.send();await f.poll();
    assert.equal(f.runs.length,0,kind);
    assert.equal(f.queue.snapshot().jobs[0].status,'pending-approval',kind);
  }
});
test('preflight rejections return a specific, bounded reason without running',async()=>{
  const f=fixture({rejection:'TASK_TARGET_OFFLINE'});
  await f.send();await f.poll();
  assert.equal(f.hub.snapshot().jobs[0].status,'rejected');
  assert.equal(f.hub.snapshot().jobs[0].code,'DEVICE_OFFLINE');
  assert.equal(f.runs.length,0);
});
test('a cancelled offline reservation never runs after reconnect',async()=>{
  const f=fixture({busy:true});
  await f.send();await f.poll();
  f.offline();
  await f.hub.cancel(f.hub.snapshot().jobs[0].id);
  f.wait();f.online();
  await f.poll();await f.poll();
  assert.equal(f.hub.snapshot().jobs[0].status,'cancelled');
  assert.equal(f.runs.length,0);
});
test('cancellation after delivery wins before automatic launch',async()=>{
  const f=fixture();
  f.hooks.beforePermit=({orderId})=>f.hub.cancel(orderId);
  await f.send();await f.poll();
  assert.equal(f.hub.snapshot().jobs[0].status,'cancelled');
  assert.equal(f.runs.length,0);
});
