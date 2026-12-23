import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { channelApi } from '../src/shared/serialChannelApi.js';
import serial from '../electron/lib/serial.cjs';
import ctx from '../electron/lib/app-context.cjs';
import { createSerialService } from '../electron/lib/serial-service.cjs';
import { DEFAULT_CONFIG } from '../electron/lib/serial-policy.cjs';
import { createIpControlService } from '../electron/lib/ip-control-service.cjs';
import { registerIpControl, protocolTaskTarget } from '../electron/lib/ip-control-ipc.cjs';

const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
function fixture(t) {
  const handlers = new Map(), ports = new Map(), sockets = [];
  const frame = {url:pathToFileURL(path.resolve('dist/index.html')).href};
  const bridge = new EventEmitter();
  const sender = Object.assign(new EventEmitter(),{mainFrame:frame, isDestroyed:()=>false,
    send:(key,...args)=>bridge.emit(key,{},...args)});
  const owner = {webContents:sender,isVisible:()=>true,isDestroyed:()=>false,isMinimized:()=>false};
  const invoke = (key, args, senderFrame = frame) => handlers.get(key)({sender,senderFrame},args);
  const ipc = {handle:(name,callback)=>handlers.set(name,callback)};
  ctx.setMainWindow(owner);
  serial.register(ipc,{createService:(workspace,onChange)=>createSerialService({
    onChange, mergeReceive:workspace==='rs232',
    listPorts:async()=>[1,2,3,4].map(i=>({path:'COM'+i})),
    createPort(config){
      const port=Object.assign(new EventEmitter(),{
        writes:[], open(done){done();}, write(bytes,done){this.writes.push(bytes.toString('hex'));done();},
        drain(done){done();}, close(done){this.closed=true;this.emit('close');done();}
      });
      ports.set(config.path,port);
      return port;
    }
  })});
  const dispose = registerIpControl(ipc,{getOwner:()=>owner,appRoot:path.resolve('.'),isDev:false,
    createService:opts=>createIpControlService({...opts,createSocket(){
      const socket=Object.assign(new EventEmitter(),{
        writes:[],connect(){queueMicrotask(()=>this.emit('connect'));},destroy(){this.closed=true;},
        write(bytes,done){this.writes.push(bytes.toString('hex'));done();}
      });
      sockets.push(socket);
      return socket;
    }})});
  let api;
  bridge.invoke=invoke;
  vm.runInNewContext(fs.readFileSync('electron/preload.cjs','utf8'),{process:{argv:[]},
    require:()=>({contextBridge:{exposeInMainWorld:(_,value)=>{api=value;}},ipcRenderer:bridge})});
  t.after(async()=>{ await serial.cleanup(); dispose();ctx.setMainWindow(null); });
  return {invoke,sender,ports,sockets,api,one:channelApi(api,'one'),two:channelApi(api,'two')};
}

const connect=(port,workspace='rs232')=>({workspace,path:'COM'+port,config:DEFAULT_CONFIG});
test('a main COM and two additional tabs reserve different native handles, restore only their own records and release on close',async t=>{
  const {api,one,two,ports}=fixture(t);
  assert.equal(channelApi(api,''),api);
  const events=[];
  one.onSerialChanged(value=>events.push(value));
  await one.serialSubscribe({active:true});
  const base=await api.serialConnect(connect(1));
  assert(base.success);
  assert.equal((await one.serialConnect(connect(1))).code,'SERIAL_PORT_IN_USE');
  const a=await one.serialConnect(connect(2)), b=await two.serialConnect(connect(3));
  assert(a.success && b.success);
  const args={workspace:'rs232',sessionId:a.snapshot.sessionId,mode:'hex',content:'CAFE',lineEnding:'none'};
  assert.equal((await one.serialSend(args)).success,true);
  assert.equal((await two.serialSend(args)).success,false);
  assert.deepEqual(ports.get('COM2').writes,['cafe']);
  assert.deepEqual(ports.get('COM3').writes,[]);
  await wait(160);
  assert(events.length>0);
  assert(events.every(row=>row.path==='COM2' && row.workspace==='rs232'));
  assert.equal((await one.serialSnapshot({workspace:'rs232'})).snapshot.txBytes,2);
  assert.equal((await two.serialSnapshot({workspace:'rs232'})).snapshot.txBytes,0);
  assert.equal(serial.protocolTaskConnection().sessionId,base.snapshot.sessionId);
  await api.serialDisconnect({workspace:'rs232'});
  assert.equal(serial.driverMaintenanceBlocked(),true);
  assert.equal(serial.reserveDriverMaintenance(),null);
  assert.throws(()=>serial.reserveForMigration(),/RS232/);
  assert.equal(serial.extraQuitStates().some(row=>row.unsaved),true);
  assert((await one.closeChannel()).success);
  assert(ports.get('COM2').closed);
  assert(!ports.get('COM3').closed);
  assert((await api.serialConnect(connect(2))).success);
  assert.equal((await one.serialSend(args)).success,false);
});

test('extra terminal sessions keep byte offsets private across tabs and stop on document loss',async t=>{
  const {sender,one,two,ports}=fixture(t);
  const a=await one.serialConnect(connect(1,'terminal'));
  const b=await two.serialConnect(connect(2,'terminal'));
  assert(a.success&&b.success);
  const sessionId=a.snapshot.sessionId;
  ports.get('COM1').emit('data',Buffer.of(0x61));
  assert.equal((await one.serialTerminalRead({sessionId,offset:0})).hex,'61');
  assert.equal((await two.serialTerminalWrite({sessionId,content:'bad'})).success,false);
  assert((await one.serialTerminalWrite({sessionId,content:'ok'})).success);
  assert.deepEqual(ports.get('COM1').writes,['6f6b']);
  assert.deepEqual(ports.get('COM2').writes,[]);
  sender.emit('render-process-gone');
  await wait(5);
  assert(ports.get('COM1').closed && ports.get('COM2').closed);
});

test('additional network channels isolate session, wake, clear, writes, teardown and task ownership',async t=>{
  const {api,sender,one,two,sockets}=fixture(t);
  const connect=port=>({mode:'tcp-client',host:'127.0.0.1',port});
  const primary=await api.ipControlConnect(connect(9001));
  const a=await one.ipControlConnect(connect(9002)), b=await two.ipControlConnect(connect(9003));
  assert(primary.ok&&a.ok&&b.ok);
  assert.equal(protocolTaskTarget().sessionId,primary.sessionId);
  let wakes=0;
  one.onIpControlViewChanged(()=>{wakes++;});
  await one.ipControlRead({sessionId:a.sessionId,recordEpoch:0,after:0,transactionRevision:0,wakeOnChange:true});
  sockets[2].emit('data',Buffer.of(0x33));
  assert.equal(wakes,0);
  sockets[1].emit('data',Buffer.of(0x22));
  assert.equal(wakes,1);
  assert.equal((await one.ipControlRead({})).entries[0].hex,'22');
  assert.equal((await two.ipControlRead({})).entries[0].hex,'33');
  assert.equal((await one.ipControlClearRecords({sessionId:b.sessionId,recordEpoch:0})).ok,false);
  assert.equal((await two.ipControlSend({sessionId:a.sessionId,hex:'11'})).ok,false);
  assert.equal((await one.ipControlSend({sessionId:a.sessionId,hex:'55'})).ok,true);
  assert.deepEqual(sockets[1].writes,['55']);
  assert.deepEqual(sockets[2].writes,[]);
  assert((await one.closeChannel()).success);
  assert(!sockets[0].closed && sockets[1].closed && !sockets[2].closed);
  sender.emit('destroyed');
  assert(sockets.every(socket=>socket.closed));
});

test('malformed sessions, foreign frames, unsupported operations and over-capacity tabs never fall back to the primary',async t=>{
  const {invoke,api,ports,sockets}=fixture(t);
  const request={channelId:'x',action:'connect',args:connect(1)};
  assert.equal((await invoke('serial:extra',request,{})).success,false);
  assert.equal((await invoke('ip-control:extra',request,{})).ok,false);
  for(const channelId of ['',null,'a/b','a'.repeat(49)]) {
    assert.equal((await invoke('serial:extra',{...request,channelId})).success,false);
    assert.equal((await invoke('ip-control:extra',{...request,channelId})).ok,false);
  }
  assert.equal((await api.serialChannelRequest('x','connect',{...connect(1),taskTarget:true})).success,false);
  assert.equal((await api.ipChannelRequest('x','dispose')).ok,false);
  for(let n=0;n<5;n++){
    const tab=channelApi(api,'tab-'+n);
    assert((await tab.serialSubscribe({active:true})).success);
    assert((await tab.ipControlRead({})).ok);
  }
  assert.equal((await channelApi(api,'overflow').serialConnect(connect(1))).success,false);
  assert.equal((await channelApi(api,'overflow').ipControlRead({})).ok,false);
  assert.equal(ports.size+sockets.length,0);
  assert((await channelApi(api,'tab-1').closeChannel()).success);
  assert((await channelApi(api,'available').serialConnect(connect(1))).success);
});
