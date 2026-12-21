const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtemp,rm}=require('node:fs/promises');
const path=require('node:path'),os=require('node:os');
const {createQuick}=require('../electron/lib/lab-quick.cjs');
const {createStationLeases}=require('../electron/lib/station-leases.cjs');
const {pairing,proof}=require('../electron/lib/lab-pairing.cjs');

test('one-use codes expire, bind both identities, and lock after repeated failures',()=>{
  let time=10;
  const invite=pairing('host',()=>time);
  const {code}=invite.issue();
  const body={name:'test',stationId:'fixture',stationName:'bench',revision:1,proof:proof(code,'host','other','request')};
  assert.throws(()=>invite.accept('client',body),/LAB_PAIR_CODE/);
  time+=300001;
  assert.throws(()=>invite.accept('other',body),/LAB_PAIR_EXPIRED/);
  const fresh=invite.issue();
  body.proof=proof(fresh.code,'host','other','request');
  const receipt=invite.accept('other',body);
  assert.equal(receipt.answer,proof(fresh.code,'host','other',receipt.id));
  assert.throws(()=>invite.accept('other',body),/LAB_PAIR_BUSY/);
  assert.equal(invite.view().invite,null);
  time+=120001;
  assert.equal(invite.view().pending,null);
  invite.issue();
  for(let i=1;i<=8;i++)assert.throws(()=>invite.accept('attacker',{}),i===8?/LAB_PAIR_LIMIT/:/LAB_PAIR_CODE/);
  assert.equal(invite.view().invite,null);
});

async function fixture(t){
  const dir=await mkdtemp(path.join(os.tmpdir(),'lab-v2-'));
  const nodes=[];
  t.after(async()=>{
    nodes.forEach(n=>n.close());
    await rm(dir,{recursive:true,force:true});
  });
  let listener=null;
  const network={addresses:()=>['127.0.0.1'],
    advertise:async({address,port,name,fingerprint})=>{
      listener={address,port,name,fingerprint};
      return ()=>{listener=null;};
    },discover:async()=>listener?[listener]:[]};
  const station={id:'bench-1',name:'Test bench',revision:2};
  const scripts=[{scriptId:'smoke',name:'smoke',digest:'a'.repeat(64)}];
  const plan={kind:'task',stationId:station.id,stationRevision:2,autoEligible:true,
    scriptId:'smoke',targetGeneration:1,resources:['port:TEST']};
  const queue=createStationLeases({inspectDraft:async()=>plan});
  const starts=[];
  function open(name,id=station.id){
    const localQueue=id===station.id?queue:createStationLeases({inspectDraft:async()=>({stationId:id,
      stationRevision:2,scriptId:'smoke',targetGeneration:1,resources:['port:TEST-B']})});
    const node=createQuick({root:path.join(dir,name),port:0,network,localName:name,
      safeStorage:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s).reverse(),decryptString:b=>b.reverse().toString()},
      queue:()=>localQueue,stations:async()=>[{...station,id}],scripts:()=>scripts,progress:()=>null,automatic:false,
      runReservation:async(job,current)=>{
        assert.ok(current());
        const started=localQueue.start(job.taskId,plan);
        if(!started.ok)return started;
        starts.push(job.taskId);
        return localQueue.complete(job.taskId,job.fence,'completed');
      }});
    nodes.push(node);
    return node;
  }
  return {open,station,queue,starts,scripts};
}
test('paired collaboration remains in the active mTLS session and ends on revocation',async t=>{
  const {open,station}=await fixture(t);
  const hub=open('manager'),client=open('host');
  await hub.act('manage');
  const {found:[target]}=await client.act('discover');
  await client.act('join',{...target,stationId:station.id,code:hub.view().invite.code});
  await assert.rejects(client.act('room',{kind:'invite'}),/LAB_TARGET/);
  await hub.act('approve',{id:hub.view().pending.id});
  await client.act('reconnect');
  await client.act('room',{kind:'invite'});
  const {id}=hub.view().room;
  assert.equal(hub.view().room.approved,false);
  await hub.act('room',{kind:'accept',id});
  await client.act('reconnect');
  assert.equal(client.view().room.approved,true);
  await client.act('room',{kind:'note',id,type:'step',text:'check logs'});
  assert.equal(hub.view().room.notes[0].text,'check logs');
  await hub.act('room',{kind:'note',id,text:'verify frame'});
  await client.act('reconnect');
  assert.equal(client.view().room.notes[1].from,'manager');
  await hub.act('revokePeer',{peerId:hub.view().data.peers[0].peerId});
  assert.equal(hub.view().room,null);
  await client.act('reconnect');
  assert.equal(client.view().room,null);
});

test('retest is bound to the original report, pair, station revision and exact unchanged script', async t=>{
  const {open,station,scripts,starts}=await fixture(t);
  const manager=open('manager'),client=open('executor');
  await manager.act('manage');
  const {found:[target]}=await client.act('discover');
  await client.act('join',{...target,stationId:station.id,code:manager.view().invite.code,autoRun:true});
  await manager.act('approve',{id:manager.view().pending.id});
  await client.act('reconnect');
  const {peerId,revision,stationId,scripts:[{scriptId,digest}]}=manager.view().data.peers[0];
  await manager.act('dispatch',{requestId:'initial',targets:[{peerId,revision,stationId,scriptId,digest}]});
  await client.act('reconnect');
  const {id,taskId}=manager.view().data.jobs[0];
  const request={id,taskId,requestId:'retest'};
  await assert.rejects(manager.act('retestOrder',request),/LAB_TARGET/);
  const {organization,project}=client.current();
  await client.record({id:taskId,status:'success',completedSteps:1,totalSteps:1,comparisonContext:{stationId,labScope:{organization,project}},
    deviceRuns:[{displayBuild:'Build/1'}]});
  await client.act('reconnect');
  assert.equal(manager.view().data.reports[0].version,'Build/1');
  await assert.rejects(manager.act('retestOrder',{...request,taskId:'wrong'}),/LAB_TARGET/);
  await manager.act('retestOrder',request);
  await manager.act('retestOrder',request);
  await client.act('reconnect');
  assert.equal(manager.view().data.jobs[1].retestOf,taskId);
  assert.equal(starts.length,2);
  scripts[0].digest='f'.repeat(64);
  await client.act('reconnect');
  await assert.rejects(manager.act('retestOrder',{...request,requestId:'late'}),/LAB_SCRIPT/);
  assert.equal(starts.length,2);
});

test('authenticated three-peer preview handoff requires local grant and drops pending input on reclaim',async t=>{
  const {open,station}=await fixture(t);
  const {registerDiscoveredDevices}=require('../electron/lib/device-registry.cjs');
  station.deviceId='local-fixture';
  const [binding]=registerDiscoveredDevices('adb',[{id:station.deviceId,transportId:55,serverSession:'fixture',status:'device'}]);
  t.after(()=>registerDiscoveredDevices('adb',[]));
  const hub=open('hub'),host=open('host'),guest=open('viewer','guest');
  await hub.act('manage');
  for(const [client,key] of [[host,station.id],[guest,'guest']]){
    await hub.act('issue');
    const {found:[target]}=await client.act('discover');
    await client.act('join',{...target,code:hub.view().invite.code,stationId:key});
    await hub.act('approve',{id:hub.view().pending.id});
    await client.act('reconnect');
  }
  await host.act('room',{kind:'invite',guests:true});
  const {id}=hub.view().room;
  await hub.act('room',{kind:'accept',id});
  await host.act('reconnect');
  await host.act('room',{kind:'share',id,binding,enabled:true});
  await host.act('roomFrame',{id,binding,image:'/9j/mock='});
  await guest.act('reconnect');
  const viewer=guest.view().room;
  assert.equal(viewer.role,'guest');
  const click={id,kind:'tap',x:.1,y:.4,frameId:viewer.frame.id};
  await assert.rejects(guest.act('room',click));
  const owner=host.view().room.participants[0].id;
  await host.act('room',{id,kind:'delegate',owner});
  await guest.act('reconnect');
  await assert.rejects(hub.act('room',click));
  await guest.act('room',click);
  await host.act('reconnect');
  assert.equal(host.view().room.tap.x,.1);
  await host.act('room',{id,kind:'delegate',owner:null});
  assert.equal(host.view().room.tap,undefined);
  await assert.rejects(guest.act('room',click));
  await host.act('room',{id,kind:'stop'});
  await guest.act('reconnect');
  assert.equal(guest.view().room,null);
});

test('separate HTTPS manager and station: approval, queue, report, restart, deduplication, pinning and revocation',async t=>{
  const {open,station,queue}=await fixture(t);
  let hub=open('manager');
  const client=open('station');
  await hub.act('manage');
  const {found:[target]}=await client.act('discover');
  const join=code=>client.act('join',{...target,stationId:station.id,code});
  await assert.rejects(join('222222222222'),/LAB_PAIR_CODE/);
  await join(hub.view().invite.code);
  await client.act('reconnect');
  assert.equal(client.current(),null);
  assert.equal(hub.view().data.peers.length,0);
  const {pending}=hub.view();
  assert.equal(client.view().match,pending.match);
  await hub.act('approve',{id:pending.id});
  await client.act('reconnect');
  assert.equal(client.view().online,true,client.view().reason);
  const first=hub.view().data.peers[0];
  const order={requestId:'batch1',targets:[{peerId:first.peerId,stationId:first.stationId,revision:2,
    scriptId:first.scripts[0].scriptId,digest:first.scripts[0].digest}]};
  await hub.act('dispatch',order);
  await client.act('reconnect');
  assert.equal(queue.snapshot().jobs[0].status,'pending-approval');
  assert.equal(hub.view().data.jobs[0].status,'pending-approval');
  const scope=client.current();
  await client.act('autoResume',{enabled:true});
  await hub.act('autoResume',{enabled:true});
  hub.close();
  await client.act('reconnect');
  assert.equal(client.view().online,false);
  assert.equal(client.current(),null);
  await client.record({id:'run',status:'success',comparisonContext:{stationId:station.id,labScope:scope},completedSteps:30});
  assert.equal(client.view().pending,1);
  hub=open('manager');
  await hub.restore();
  assert.equal(hub.view().mode,'manager');
  for(let i=0;i<6&&!client.view().online;i++)await client.act('reconnect');
  assert.equal(client.view().online,true,client.view().reason);
  await hub.act('dispatch',order);
  assert.equal(hub.view().data.jobs.length,1);
  assert.equal(hub.view().data.reports[0].counts.passed,30);
  assert.equal(queue.snapshot().jobs.length,1);
  client.close();
  const next=open('station');
  await next.restore();
  await next.act('reconnect');
  assert.equal(next.view().online,true);
  await hub.act('revokePeer',{peerId:pending.peerId});
  await next.act('reconnect');
  assert.equal(next.view().reason,'LAB_REVOKED');
  assert.equal(next.current(),null);
  assert.equal(hub.view().data.peers.length,0);
  await next.act('disable');
  const offline=open('station');
  await offline.restore();
  assert.equal(offline.active(),false);
});

test('two paired computers get only their approved scripts; cancelling pairing frees the pending slot',async t=>{
  const {open,station,queue}=await fixture(t);
  const hub=open('hub'),a=open('station-a'),b=open('station-b','B');
  await hub.act('manage');
  const join=async (client,stationId)=>{
    const {found:[target]}=await client.act('discover');
    await client.act('join',{...target,code:hub.view().invite.code,stationId});
  };
  await join(a,station.id);
  await a.act('disable');
  assert.equal(hub.view().pending,null);
  for(const [client,key] of [[a,station.id],[b,'B']]){
    await hub.act('issue');
    await join(client,key);
    await hub.act('approve',{id:hub.view().pending.id});
    await client.act('reconnect');
  }
  const peers=hub.view().data.peers;
  assert.equal(peers.filter(p=>p.online).length,2);
  const targets=peers.map(({peerId,stationId,revision,scripts:[s]})=>({peerId,stationId,revision,scriptId:s.scriptId,digest:s.digest}));
  await hub.act('dispatch',{requestId:'both',targets});
  await Promise.all([a.act('reconnect'),b.act('reconnect')]);
  const jobs=hub.view().data.jobs;
  assert.deepEqual(jobs.map(j=>j.status),['pending-approval','pending-approval']);
  assert.equal(new Set(jobs.map(j=>j.taskId)).size,2);
  await hub.act('cancelOrder',{id:jobs.find(j=>j.stationId===station.id).id});
  await a.act('reconnect');
  assert.equal(queue.snapshot().jobs[0].status,'cancelled');
  assert.equal(hub.view().data.jobs.find(j=>j.stationId==='B').status,'pending-approval');
});

test('pair-scoped auto-run survives startup; modified and revoked catalog entries require local review',async t=>{
  const {open,station,starts,scripts}=await fixture(t);
  const hub=open('manager');
  let client=open('station');
  await hub.act('manage');
  const {found:[target]}=await client.act('discover');
  await client.act('join',{...target,stationId:station.id,code:hub.view().invite.code,autoRun:true});
  assert.equal(hub.view().pending.autoRun,true);
  assert.equal(client.current(),null);
  await hub.act('approve',{id:hub.view().pending.id});
  await client.act('reconnect');
  const dispatch=async requestId=>{
    const {peerId,revision,stationId,scripts:[{scriptId,digest}]}=hub.view().data.peers[0];
    await hub.act('dispatch',{requestId,targets:[{peerId,stationId,revision,scriptId,digest}]});
    await client.act('reconnect');
    return hub.view().data.jobs.at(-1).status;
  };
  assert.equal(await dispatch('first'),'completed');
  await client.act('autoResume',{enabled:true});
  client.close();
  client=open('station');
  await client.restore();
  await client.act('reconnect');
  assert.equal(client.view().authorizedCount,1);
  assert.equal(await dispatch('second'),'completed');
  scripts[0].digest='f'.repeat(64);
  await client.act('reconnect');
  assert.equal(client.view().catalogChanged,true);
  assert.equal(await dispatch('changed'),'pending-approval');
  await client.act('setAutoRun',{enabled:true});
  await client.act('reconnect');
  assert.equal(client.view().catalogChanged,false);
  assert.equal(await dispatch('renewed'),'completed');
  await client.act('setAutoRun',{enabled:false});
  await client.act('reconnect');
  assert.equal(await dispatch('closed'),'pending-approval');
  assert.equal(starts.length,3);
  assert.equal(new Set(starts).size,3);
});
