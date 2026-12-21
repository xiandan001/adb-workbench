const test = require('node:test');
const assert = require('node:assert/strict');
const { createDiscovery, createServerWatch } = require('../electron/lib/device-discovery.cjs');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { runInNewContext } = require('node:vm');
const { resolveDeviceRef, registerDiscoveredDevices } = require('../electron/lib/device-registry.cjs');

const ok = stdout => ({ ok:true, stdout });
const header = 'List of devices attached\n';
const readHdcHost = async () => ok('[Empty]');
const row = (id, n) => id + ' device model:Demo' + (n ? ' transport_id:' + n : '') + '\n';
const read = async (id, transport, session = 'serverA') => {
  const result = await createDiscovery({ readAdb:async()=>({...ok(header+row(id,transport)),serverSession:session}),readHdcHost })();
  return result.devices[0];
};

test('B06: rapid USB replug with same serial and model invalidates old targets exactly once', async () => {
  const old = await read('UNIT123',8);
  const now = await read('UNIT123',9);
  const stable = await read('UNIT123',9);
  assert.equal(now.generation,old.generation+1);
  assert.equal(stable.generation,now.generation);
  assert.equal(now.transportId,'9');
  assert.equal(now.serverSession,'serverA');
  assert.equal(now.endpoint,'UNIT123');
  assert.throws(()=>resolveDeviceRef('UNIT123',{deviceRef:old}), {code:'DEVICE_CHANGED'});
  assert.equal(resolveDeviceRef('UNIT123',{deviceRef:now}).transportId,'9');
});

test('a server restart, reused endpoint or ambiguous device id cannot inherit the previous binding',async()=>{
  const id='192.0.2.2:5555';
  const a=await read(id,1);
  const b=await read(id,1,'serverB');
  assert.notEqual(b.generation,a.generation);
  assert.equal(b.connectionType,'tcp');
  assert.throws(()=>resolveDeviceRef(id,{deviceRef:a}),{code:'DEVICE_CHANGED'});
  const newIdentity=registerDiscoveredDevices('adb',[{...b,identityKey:'unit-1'}])[0];
  registerDiscoveredDevices('adb',[{...newIdentity,identityKey:'unit-2'}]);
  assert.throws(()=>resolveDeviceRef(id,{deviceRef:newIdentity}),{code:'DEVICE_CHANGED'});
  const dup=await createDiscovery({readHdcHost,readAdb:async()=>ok(header+row(id,7)+row(id,8))})();
  assert.equal(dup.channels.adb,'unconfirmed');
});

test('legacy bindings lack generation; a missing transport number is not a safe write selector',async()=>{
  const id='UNIT-NO-TID';
  const first=await read(id,5);
  assert.throws(()=>resolveDeviceRef(id,{deviceRef:{id,status:'device'}}),{code:'DEVICE_CHANGED'});
  const missing=await read(id);
  assert.notEqual(first.generation,missing.generation);
  assert.throws(()=>resolveDeviceRef(id,{deviceRef:missing,requireBinding:true}),{code:'DEVICE_BINDING_UNKNOWN'});
});

test('a bound disconnect allows the current offline endpoint but not an older connection',async()=>{
  const id='192.0.2.17:5555', first=await read(id,17);
  const [offline]=registerDiscoveredDevices('adb',[{...first,status:'offline'}]);
  const resolve=deviceRef=>resolveDeviceRef(id,{deviceRef,allowOffline:true,requireBinding:true});
  assert.throws(()=>resolve(first),{code:'DEVICE_CHANGED'});
  assert.equal(resolve(offline).status,'offline');
});

test('preload and maintenance handlers reject stale bindings before running any tools or disconnecting',async()=>{
  const {connectionTarget}=await import('../src/shared/deviceDiscovery.js');
  const deviceId='192.0.2.18:5555', binding=connectionTarget(await read(deviceId,17));
  const ipcRenderer=new EventEmitter();
  ipcRenderer.invoke=(...args)=>structuredClone(args);
  let api;
  runInNewContext(readFileSync(require.resolve('../electron/preload.cjs'),'utf8'),{
    require:()=>({ipcRenderer,contextBridge:{exposeInMainWorld:(_key,value)=>{api=value;}}}),process:{argv:[]},console
  });
  const source=readFileSync(require.resolve('../electron/lib/adb.cjs'),'utf8');
  const register=require('@babel/parser').parse(source).program.body.find(node=>node.type==='FunctionDeclaration' && node.id.name==='register');
  const calls=[], record=name=>()=>calls.push(name);
  const sandbox={
    resolveDeviceRef,isHarmonyDevice:()=>false,spawnAdb:record('spawn'),getAndroidToolCommand:record('lookup'),
    resolveUnlockPlan:record('unlock'),runTool:record('runTool'),require:()=>({disconnectDevice:record('disconnect')})
  };
  await read(deviceId,18);
  for (const action of ['reboot','rebootLoader','unlock','disconnect']) {
    const method='adb'+action[0].toUpperCase()+action.slice(1);
    const [channel,...args]=await api[method](deviceId,binding);
    assert.equal(channel,'adb:'+action);
    assert.deepEqual(args,action==='disconnect'?[deviceId,binding]:[{deviceId,binding}]);
    const callback=register.body.body.find(node=>node.expression?.arguments?.[0]?.value===channel).expression.arguments[1];
    const handler=runInNewContext('('+source.slice(callback.start,callback.end)+')',sandbox);
    const result=await handler({},...args);
    assert.deepEqual(calls,[],method);
    assert.equal(result.success,false,method);
    assert.match(result.error,/设备连接已变化/,method);
  }
});

test('missing transport numbers can only be filled by a second inventory for the same endpoint', async()=>{
  const id='USB-VERIFY', calls=[];
  const inventory=async target=>createDiscovery({
    readAdb:async()=>ok(header+row(id)),readHdcHost,
    readTransport:async value=>{calls.push(value);return target;}
  })();
  const first=await inventory({id:'other',transportId:'42'});
  assert.equal(first.devices[0].transportId,undefined);
  const next=await inventory({id,transportId:'42',canWrite:true});
  assert.equal(next.devices[0].transportId,'42');
  assert.equal(next.devices[0].connectionType,'usb');
  assert.deepEqual(calls,[id,id]);
});

test('an old ADB operation still waiting in the queue cannot address a replacement device',async()=>{
  const id='QUEUED';
  const first=await read(id,13);
  let started=0;
  // No executable is allowed in this test. Intercept child_process in an isolated loader.
  const Module=require('node:module');
  const file=require.resolve('../electron/lib/adb-runtime.cjs');
  const loader=new Module(file,module);
  loader.filename=file;
  loader.paths=module.paths;
  const native=loader.require.bind(loader);
  const commands=[];
  loader.require=name=>name==='child_process'?{execFile(_file,args,_options,done){
    started++;
    commands.push(args);
    done(null,'','');
    return {};
  }}:native(name);
  loader._compile(require('node:fs').readFileSync(file,'utf8'),file);
  const request=['-s',id,'shell','fake-quick-action'];
  const pending=loader.exports.runAdb(request,{deviceRef:first});
  const [second]=registerDiscoveredDevices('adb',[{...first,transportId:'14'}]);
  const result=await pending;
  assert.equal(started,0);
  assert.equal(result.code,'DEVICE_CHANGED');
  assert.equal((await loader.exports.runAdb(request,{deviceRef:second})).ok,true);
  assert.deepEqual(commands,[['-t','14','shell','fake-quick-action']]);
});

test('an ADB timeout preserves identity and last confirmation, HDC remains usable',async()=>{
  const id='HDC-PEER';
  const initial=await read(id,15);
  const result=await createDiscovery({
    readAdb:async()=>({ok:false,timedOut:true}),
    readHdcHost:async()=>ok('R03 USB Connected Demo hdc'),
    readHdc:async()=>ok('')
  })();
  assert.equal(result.channels.adb,'unconfirmed');
  assert.equal(result.channels.hdc,'ready');
  assert.equal(result.devices[0].generation,initial.generation);
  assert.ok(result.devices[0].lastConfirmedAt);
  assert.equal(resolveDeviceRef('hdc:R03').status,'device');
  assert.throws(()=>resolveDeviceRef(id,{deviceRef:initial}),{code:'DEVICE_UNCONFIRMED'});
});

test('a live ADB server has one session; a dead tracker invalidates once and late events cannot disturb the new one',()=>{
  const children=[];
  let invalidations=0,kills=0;
  const watcher=createServerWatch(args=>{
    assert.deepEqual(args,['track-devices','-l']);
    const child=Object.assign(new EventEmitter(),{stdout:{resume(){}},kill(){kills++;}});
    children.push(child);
    return child;
  },()=>invalidations++);
  const first=watcher.observe();
  assert.equal(watcher.observe(),first);
  assert.equal(children.length,1);
  children[0].emit('error',new Error('daemon closed'));
  const second=watcher.observe();
  assert.notEqual(first,second);
  children[0].emit('exit');
  assert.equal(watcher.session(),second);
  assert.equal(invalidations,1);
  watcher.stop();
  children[1].emit('exit');
  assert.equal(kills,1);
  assert.equal(invalidations,1);
});

function workerFixture() {
  const file=require.resolve('../electron/lib/task-center-worker.cjs');
  const native=createRequire(file);
  const commands=[];
  const context={ Buffer,process,console,setTimeout,clearTimeout,require(name){
    if (name==='worker_threads') return {workerData:{adbPath:'fixture'},parentPort:{on(){}, postMessage(){}}};
    if (name==='child_process') return {execFile:()=>assert.fail('never call ADB')};
    return native(name);
  }};
  runInNewContext(readFileSync(file,'utf8'),context,{filename:file});
  context.runProcess=async (_task,_command,args)=>{commands.push(args);return {ok:true};};
  context.requestMain=async (action,{deviceId})=>{
    assert.equal(action,'deviceBinding');
    return {ok:true,result:resolveDeviceRef(deviceId)};
  };
  return {context,commands};
}

test('worker pins target before dispatch, blocks stale tasks even if execution normally continues on error',async()=>{
  const {context,commands}=workerFixture();
  const id='worker-a',first=await read(id,17);
  const task={id:'run-a',validateTargets:true,deviceRefs:{[id]:first},continueOnError:true};
  const push=['-s',id,'push','local','remote'];
  const result=await context.runAdb(task,push);
  assert.equal(result.ok,true);
  assert.deepEqual(commands,[['-t','17','push','local','remote']]);
  await read(id,18);
  await assert.rejects(context.runAdb(task,push),/设备连接已变化/);
  assert.ok(task.protocolStopReason);
  assert.equal(commands.length,1);
  assert.equal(task.deviceRefs[id].transportId,'17');
});

test('a replacement before the process completes cannot publish a stale success',async()=>{
  const {context}=workerFixture();
  const id='late-response', first=await read(id,27);
  const task={id:'late',validateTargets:true,deviceRefs:{[id]:first}};
  context.runProcess=async()=>{
    await read(id,28);
    return {ok:true,output:'previous target output'};
  };
  await assert.rejects(context.runAdb(task,['-s',id,'shell','fixture']),/设备连接已变化/);
});

test('a quick reconnect invalidates an active mirror and previous connection labels identify the new target',async()=>{
  const {createMirrorWorkflow}=require('../electron/lib/mirror-workflow.cjs');
  const {createMirrorSessionState}=require('../electron/lib/mirror-session-state.cjs');
  const frame={}, webContents={mainFrame:frame,isDestroyed:()=>false};
  const owner={webContents,isDestroyed:()=>false};
  const flow=createMirrorWorkflow({getOwner:()=>owner,profiles:{list:async()=>({profiles:[]})},state:createMirrorSessionState()});
  const old=await read('mirror-fixture',22);
  const {ticket}=await flow.prepare({sender:webContents,senderFrame:frame},old.id);
  flow.guard(ticket);
  const fresh=await read(old.id,23);
  assert.throws(()=>flow.guard(ticket),{code:'MIRROR_DEVICE_CHANGED'});
  assert.equal(fresh.previousChannel.transportId,'22');
  assert.equal(fresh.previousChannel.reason,'transport');
  const {channelLabel}=await import('../src/shared/deviceDiscovery.js');
  assert.match(channelLabel(fresh.previousChannel),/T22/);
  assert.match(channelLabel(fresh),/T23/);
});
