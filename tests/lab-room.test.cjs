'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const { createRoom }=require('../electron/lib/lab-room.cjs');
const { roomClient,warningTimes }=require('../electron/lib/lab-room-client.cjs');

test('paired viewers are opt in, immutable for the lifetime of the invite and strictly read only',()=>{
  let now=100;
  const host={id:'host',stationName:'desk'},watcher={id:'viewer'},recent={id:'joined-later'};
  const room=createRoom(()=>now);
  const {id}=room.act(host,{kind:'invite',guests:true},[host,watcher]);
  const send=(who,kind,data={})=>room.act(who,{kind,id,...data});
  assert.equal(room.view(watcher),null);
  assert.throws(()=>send(host,'accept'));
  assert.throws(()=>send(host,'share',{enabled:true}));
  send(null,'accept');
  assert.equal(room.view(watcher).role,'guest');
  assert.equal(room.view(recent),null);
  assert.throws(()=>send(watcher,'stop'));
  assert.throws(()=>send(null,'share',{enabled:true}));
  send(host,'share',{enabled:true,controls:true});
  send(host,'frame',{image:'/9j/abc=',warnings:['10-09 08:22:10.213 E','private']});
  const frame=room.view(null).frame;
  assert.deepEqual(frame.warnings,['10-09 08:22:10.213 E']);
  assert.equal(room.view(watcher).frame.id,frame.id);
  const click={frameId:frame.id,x:0.2,y:0.55};
  assert.throws(()=>send(watcher,'tap',click));
  assert.throws(()=>send(null,'tap',{...click,y:2}));
  send(null,'tap',click);
  assert.throws(()=>send(null,'tap',click));
  assert.ok(!room.view(watcher).tap);
  send(host,'answer',{tapId:room.view(host).tap.id,success:true});
  send(host,'note',{type:'evidence',text:'alice@example.com 192.168.17.80'});
  assert.doesNotMatch(JSON.stringify(room.view(watcher)),/alice|192\.168/);
  room.revoke(watcher);
  assert.equal(room.view(watcher),null);
  now+=11000;
  assert.ok(!room.view(null).frame);
  assert.throws(()=>send(null,'tap',click));
  now+=25000;
  assert.equal(room.view(),null);
});

test('only warning timestamps and severity may leave the station',()=>{
  const items=warningTimes('04-05 08:40:11.450  456   354 E private-email: confidential\n04-05 08:40:11.451  456   354 I hidden');
  assert.deepEqual(items,['04-05 08:40:11.450 E']);
  assert.deepEqual(warningTimes('05-03 14:31:56.987  10   12 F Fatal exception private@example.org'),
    ['05-03 14:31:56.987 F CRASH']);
});

test('handoff permits one explicitly granted controller, scoped swipe, timed expiry and immediate reclaim',()=>{
  let clock=1000;
  const room=createRoom(()=>clock);
  const host={id:'one',stationName:'host'},guest={id:'two',stationName:'guest'},third={id:'three'};
  const {id}=room.act(host,{kind:'invite',guests:true},[host,guest,third]);
  const send=(who,kind,data={})=>room.act(who,{kind,id,...data});
  send(null,'accept');
  send(host,'share',{enabled:true});
  const owner=room.view(host).participants.find(item=>item.name==='guest').id;
  send(host,'frame',{image:'/9j/abc='});
  const point={frameId:room.view().frame.id,x:.3,y:.5};
  send(null,'mark',point);
  assert.ok(room.view(guest).mark);
  assert.throws(()=>send(null,'tap',point));
  assert.throws(()=>send(guest,'delegate',{owner}));
  send(host,'delegate',{owner:'manager'});
  send(null,'tap',point);
  assert.ok(room.view(host).tap);
  send(host,'delegate',{owner});
  assert.ok(!room.view(host).tap);
  assert.throws(()=>send(null,'tap',point));
  assert.throws(()=>send(third,'tap',point));
  assert.throws(()=>send(guest,'tap',{...point,end:[1.1,.5]}));
  send(guest,'tap',{...point,end:[.6,.7]});
  assert.deepEqual(room.view(host).tap.end,[.6,.7]);
  send(host,'delegate',{owner:null});
  assert.throws(()=>send(guest,'tap',point));
  send(host,'delegate',{owner});
  for(let i=0;i<6;i++){clock+=10000;room.view(host);}
  assert.equal(room.view(guest).controlling,false);
  send(host,'delegate',{owner});
  room.revoke(guest);
  assert.equal(room.view(host).controls,false);
});

test('remote taps are proposed only, run once under a local exclusive lease, and cannot run after revoke',async()=>{
  const host={id:'origin',stationName:'A',stationId:'one',revision:1};
  const hub=createRoom(),queue=require('../electron/lib/station-leases.cjs').createStationLeases();
  const ref={id:'fixture',serverSession:'server',transport:'adb',transportId:123,generation:1};
  const commands=[];
  const room=roomClient({pair:host,current:()=>true,queue,station:async()=>({deviceId:'fixture',revision:1}),resolve:()=>ref,
    rpc:async(_,payload)=>({room:hub.act(host,payload.request,[])}),
    adb:async(args,options)=>{
      assert.equal(options.deviceRef,ref);
      assert.equal(queue.snapshot().jobs.at(-1).status,'running');
      if(args.includes('screencap')){
        const header=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
        header.writeUInt32BE(1080,16);header.writeUInt32BE(1920,20);
        return {ok:true,stdout:header};
      }
      assert.equal(options.isCancelled(),false);
      commands.push(args);return {ok:true,stdout:''};
    }});
  await room.act({kind:'invite'});
  const {id}=room.read();
  hub.act(null,{id,kind:'accept'});
  room.update(hub.view(host));
  await room.act({kind:'share',id,binding:ref,enabled:true,controls:true});
  const propose=async()=>{
    await room.publish({id,binding:ref,image:'/9j/xyz='});
    hub.act(null,{kind:'tap',id,frameId:hub.view().frame.id,x:.25,y:.9});
    room.update(hub.view(host));
    return {kind:'apply',id,tapId:room.read().tap.id};
  };
  const first=await propose();
  assert.equal(commands.length,0);
  await room.act(first);
  assert.equal(commands.length,1);
  assert.deepEqual(commands[0].slice(0,5),['-s','fixture','shell','input','tap']);
  assert.equal(queue.snapshot().jobs[0].status,'completed');
  await assert.rejects(room.act(first));
  const second=await propose();
  hub.revoke(host);
  await assert.rejects(room.act(second));
  assert.equal(commands.length,1);
});

test('local command confirmation uses pinned device ownership, no lease or stale connection means no tap',async()=>{
  let time=10,owns=false,online=true,changes=0;
  const host={id:'origin',stationName:'A',stationId:'one',revision:1};
  const hub=createRoom(()=>time);
  const binding={id:'dev',serverSession:'server',transport:'adb',transportId:123,generation:1};
  const queue={claim:()=>({ok:owns})};
  const room=roomClient({now:()=>time,pair:host,current:()=>online,queue,
    station:async()=>({deviceId:'dev',revision:1}),resolve:()=>{if(changes)throw Error('stale');return binding;},
    rpc:async(_action,payload)=>({room:hub.act(host,payload.request,[])}),adb:async()=>assert.fail('no device access allowed')});
  await room.act({kind:'invite'});
  const {id}=room.read();
  hub.act(null,{id,kind:'accept'});
  room.update(hub.view(host));
  await room.act({kind:'share',id,binding,enabled:true,controls:true});
  await room.publish({id,binding,image:'/9j/xyz='});
  hub.act(null,{kind:'tap',id,frameId:hub.view().frame.id,x:.25,y:.9});
  room.update(hub.view(host));
  const input={kind:'apply',id,tapId:room.read().tap.id};
  await assert.rejects(room.act(input),/LAB_TARGET/);
  owns=true;
  changes++;
  await assert.rejects(room.act(input),/stale/);
  online=false;
  await assert.rejects(room.act(input),/LAB_TARGET/);
});
