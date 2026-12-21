const test = require('node:test');
const assert = require('node:assert/strict');
const { discoverDevices, createDiscovery, warmDeviceDiscovery } = require('../electron/lib/device-discovery.cjs');
const { resolveDeviceRef } = require('../electron/lib/device-registry.cjs');
const ok = stdout => ({ ok:true, stdout });
const empty = ok('List of devices attached\n');
const good = ok(empty.stdout + 'USB-A device model:ModelA\nUSB-B device model:ModelB\n192.0.2.1:5555 device model:ModelA\n');
const timeout = {ok:false,timedOut:true,error:'private-device-info'};
const readHdcHost = async () => ok('[Empty]');
const seed = () => discoverDevices({readAdb:async()=>good,readHdcHost});
const tick = () => new Promise(resolve=>setImmediate(resolve));

test('startup shares an in-flight scan and identity probe without reusing a finished device list',async()=>{
  const { createChannelProbe } = require('../electron/lib/device-channel-link.cjs');
  const hdc = Promise.withResolvers(), identity = Promise.withResolvers();
  let lists=0, shells=0;
  const sharedDiscovery=createDiscovery({
    readAdb:async()=>++lists===1
      ? {...ok(empty.stdout+'BOOT_A device usb:1 transport_id:12\n'),serverSession:1} : empty,
    readHdcHost:()=>hdc.promise
  });
  const probe=createChannelProbe({adb:async()=>{ shells++;return identity.promise; }});
  const warm=require('node:vm').runInNewContext('('+warmDeviceDiscovery.toString()+')',{
    sharedDiscovery,require:()=>({channelProbe:()=>probe})
  });
  const started=warm();
  await tick();
  assert.equal(shells,1);
  const joined=sharedDiscovery(snapshot=>{void probe.read(snapshot.devices);});
  hdc.resolve(ok('[Empty]'));
  identity.resolve(ok(''));
  await started;
  assert.equal((await joined).devices[0].id,'BOOT_A');
  assert.equal(lists,1);
  assert.equal(shells,1);
  assert.deepEqual((await sharedDiscovery()).devices,[]);
  assert.equal(lists,2);
});

test('a 5629ms daemon handshake fits both initial discovery and a recovery attempt',async()=>{
  for (const failFirst of [false,true]) {
    const budgets=[];
    const discover=createDiscovery({readHdcHost,readAdb:async(args,{timeoutMs})=>{
      assert.deepEqual(args,['devices','-l']);
      budgets.push(timeoutMs);
      if (failFirst && budgets.length===1) return {ok:false,code:1};
      return timeoutMs > 5629 ? good : timeout;
    }});
    const result=await discover();
    assert.equal(result.channels.adb,'ready');
    assert.deepEqual(result.devices.map(d=>d.status),['device','device','device']);
    assert.equal(budgets.length,failFirst?2:1);
    assert.ok(budgets.every(ms=>ms>5629 && ms<=20000));
  }
});

test('refresh during a cold start waits for the original daemon handshake instead of spawning another client',async()=>{
  await discoverDevices({readHdcHost,readAdb:async()=>empty});
  let release,reads=0;
  const boot=new Promise(resolve=>{release=resolve;});
  const discover=createDiscovery({readHdcHost,readAdb:async()=>{reads++;return boot;}});
  const initial=discover();
  await tick();
  const manual=discover(undefined,true);
  release(good);
  for(const result of await Promise.all([initial,manual])) assert.equal(result.channels.adb,'ready');
  assert.equal(reads,1);
});

test('a transient list failure stays out of progress and restores all rows without replacing their identities',async()=>{
  const original=await seed();
  for (const failure of [timeout,ok('daemon started'),ok(empty.stdout+'bad response\n'),new Error('private failure')]) {
    const progress=[];
    let calls=0;
    const result=await discoverDevices({readHdcHost,readAdb:async ()=>{
      if (++calls===1) {
        if (failure instanceof Error) throw failure;
        return failure;
      }
      assert.throws(()=>resolveDeviceRef('USB-A'),{code:'DEVICE_UNCONFIRMED'});
      return good;
    }},snapshot=>progress.push(snapshot));
    assert.equal(calls,2);
    assert.ok(progress.every(s=>s.devices.every(d=>d.status==='device')));
    assert.deepEqual(result.devices,original.devices);
    assert.equal(result.channels.adb,'ready');
    assert.equal(result.errors.adb,undefined);
    assert.doesNotMatch(JSON.stringify(result),/private/);
  }
});

test('confirmed empty, offline and unauthorized are immediate; repeated failures preserve the target but stop writes',async()=>{
  await seed();
  let calls=0;
  const result=await discoverDevices({readAdb:async()=>{calls++;return timeout;},readHdcHost});
  assert.equal(calls,2);
  assert.equal(result.issues.adb,'TIMEOUT');
  assert.equal(result.devices.length,3);
  assert.ok(result.devices.every(d=>d.status==='unconfirmed'));
  assert.throws(()=>resolveDeviceRef('USB-A'),{code:'DEVICE_UNCONFIRMED'});
  const recovered=await seed();
  assert.equal(recovered.devices.length,3);
  const next=await discoverDevices({readHdcHost,readAdb:async()=>{calls++;return ok(empty.stdout+'USB-A offline\nUSB-B unauthorized\n');}});
  assert.deepEqual(next.devices.map(r=>r.status),['offline','unauthorized']);
  assert.equal(calls,3);
  assert.deepEqual((await discoverDevices({readHdcHost,readAdb:async()=>{calls++;return empty;}})).devices,[]);
  assert.equal(calls,4);
});

test('manual discovery bypasses a stalled automatic probe, ignores its late completion and coalesces duplicate clicks',async()=>{
  await seed();
  let release,reads=0;
  const discover=createDiscovery({readHdcHost,readAdb:async()=>++reads===1?new Promise(resolve=>{release=resolve;}):good});
  const progress=[];
  const pending=discover(s=>progress.push(s));
  await tick();
  const manual=discover(undefined,true);
  const duplicate=discover(undefined,true);
  await tick();
  assert.equal(reads,2);
  release(empty);
  for (const snapshot of await Promise.all([manual,duplicate,pending])) assert.equal(snapshot.devices.length,3);
  assert.equal(resolveDeviceRef('USB-A').status,'device');
  assert.ok(progress.every(s=>s.devices.length===3));
});

test('an obsolete probe that finishes before its replacement cannot unblock readers with the old list',async()=>{
  await seed();
  const replies=[];
  const discover=createDiscovery({readHdcHost,readAdb:()=>new Promise(resolve=>replies.push(resolve))});
  let returned=false;
  const first=discover().then(snapshot=>{ returned=true; return snapshot; });
  const second=discover(undefined,true);
  replies[0](good);
  await tick();
  const early=returned;
  replies[1](empty);
  assert.equal(early,false);
  for (const snapshot of await Promise.all([first,second])) assert.deepEqual(snapshot.devices,[]);
});

test('diagnostics keep only the failure class and elapsed time, without echoing raw ADB errors',async()=>{
  const events=[];
  let count=0;
  const discover=createDiscovery({readHdcHost,readAdb:async()=>++count===1?timeout:good});
  const result=await discover(null,false,(...args)=>events.push(args));
  assert.equal(result.channels.adb,'ready');
  assert.equal(events.length,1);
  assert.equal(events[0][0],'TIMEOUT');
  assert.equal(typeof events[0][1],'number');
  assert.equal(events[0].length,2);
});
