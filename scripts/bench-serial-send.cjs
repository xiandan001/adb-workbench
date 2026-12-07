// Compares the production IPC handlers with the tagged release using a fake port, not a socket/device.
// Timing ends at reducer acceptance of the TX, not Chromium paint. JSON sizes are payload proxies.
const path = require('node:path'), Module = require('node:module');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');
const assert = require('node:assert/strict');
const { createSerialWorkspaces } = require('../electron/lib/serial-workspaces.cjs');
const { DEFAULT_CONFIG } = require('../electron/lib/serial-policy.cjs');
const root = path.resolve(__dirname, '..');
function released(relative) {
  const filename = path.join(root,relative), mod = new Module(filename,module);
  mod.filename = filename; mod.paths = module.paths;
  mod._compile(execFileSync('git',['show','v5.0.13:'+relative],{cwd:root,encoding:'utf8'}),filename);
  return mod.exports;
}
const bytes = value => Buffer.byteLength(JSON.stringify(value));
async function measure(version, model) {
  const deps = version === 'before' ? released : relative => require(path.join(root,relative));
  const { createSerialService } = deps('electron/lib/serial-service.cjs');
  const { createSerialController } = deps('electron/lib/serial.cjs');
  let controller, acceptedAt, writes=0, time=1700000000000, states=model.emptySerialWorkspaces();
  const socket=Object.assign(new EventEmitter(),{open(cb){this.isOpen=true;cb();},write(b,cb){writes++;assert.equal(b.length,1);cb();},drain(cb){cb();},close(cb){this.isOpen=false;this.emit('close');cb();}});
  const ws=createSerialWorkspaces({createService:(_,onChange)=>createSerialService({listPorts:async()=>[{path:'FIXTURE_COM'}],createPort:()=>socket,onChange,now:()=>time+=80}),onChange:d=>controller.publish(d)});
  let delta, dispatchAt;
  function accept(data,full) {
    states=full?model.applySerialWorkspaceSnapshot(states,data):model.applySerialWorkspaceDelta(states,data);
    if(acceptedAt===undefined && states.rs232.txBytes===1 && states.rs232.entries.at(-1)?.direction==='TX') acceptedAt=performance.now();
  }
  const sender=Object.assign(new EventEmitter(),{isDestroyed:()=>false,send:(name,value)=>{
    if(name==='serial:changed'){delta=structuredClone(value);accept(delta,false);}
  }});
  const handlers=new Map(); controller=createSerialController({workspaces:ws,getOwner:()=>({webContents:sender,isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false})});
  controller.register({handle:(key,fn)=>handlers.set(key,fn)});
  const invoke=(key,args)=>handlers.get('serial:'+key)({sender},args);
  try {
    await invoke('connect',{workspace:'rs232',path:'FIXTURE_COM',config:DEFAULT_CONFIG});
    const seed=Buffer.alloc(32,0x41);for(let i=0;i<10000;i++)socket.emit('data',seed);
    await delay(130);
    const sub=await invoke('subscribe',{active:true});accept(sub.snapshots.rs232,true);
    assert.equal(states.rs232.entries.length,10000);
    const sessionId=states.rs232.sessionId;
    dispatchAt=performance.now();
    const ack=structuredClone(await invoke('send',{workspace:'rs232',mode:'hex',content:'42',lineEnding:'none',sessionId}));
    assert.equal(ack.success,true);
    if(ack.snapshot) accept(ack.snapshot,true);
    const done=acceptedAt-dispatchAt;
    if(!delta)await delay(130);
    assert.equal(states.rs232.needsSnapshot,false);assert.equal(states.rs232.entries.length,10000);
    assert.equal(states.rs232.rxBytes,320000);assert.equal(states.rs232.txBytes,1);assert.equal(writes,1);
    assert.equal(states.rs232.entries.at(-1).hex,'42');assert.ok(Number.isFinite(done));assert.equal(delta.entries.length,1);
    const off=await invoke('subscribe',{active:false});
    return {receiptBytes:bytes(ack),receiptRows:ack.snapshot?.entries.length??0,deltaBytes:bytes(delta),deltaRows:delta.entries.length,unsubscribeBytes:bytes(off),ms:done};
  } finally {await ws.dispose();}
}
(async()=>{
  const model=await import('../src/shared/serialWorkspace.js'), samples={before:[],after:[]};
  for(let i=-1;i<5;i++)for(const version of i%2===0?['before','after']:['after','before']){
    const row=await measure(version,model);if(i>=0)samples[version].push(row);
  }
  for(const [version,rows] of Object.entries(samples)){
    const durations=rows.map(r=>r.ms).sort((a,b)=>a-b);const {ms:_,...payload}=rows[0];
    console.log(JSON.stringify({version,samples:rows.length,seedRows:10000,retainedRxBytes:320000,...payload,medianToAcceptedMs:+durations[2].toFixed(2),rangeMs:durations.map(v=>+v.toFixed(2))}));
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
