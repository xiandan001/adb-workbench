const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createSerialService}=require('../electron/lib/serial-service.cjs');
const {DEFAULT_CONFIG}=require('../electron/lib/serial-policy.cjs');
const {probeFor}=require('../electron/lib/serial-self-check.cjs');
async function setup(t){
  class Port extends EventEmitter {
    writes=[];
    open(cb){this.isOpen=true;cb();}
    close(cb){this.isOpen=false;this.emit('close');cb();}
    write(bytes,cb){this.writes.push(bytes); this.emit('data',bytes.subarray(0,3));this.emit('data',bytes.subarray(3));cb();}
    drain(cb){cb();}
  }
  const port=new Port();
  const service=createSerialService({listPorts:async()=>[],createPort:()=>port});
  t.after(()=>service.dispose());
  const {sessionId:id}=await service.connect({path:'COM_TEST_ONLY',config:DEFAULT_CONFIG});
  return {service,port,id};
}
test('AC-06-1 only approved probes, unrecognized protocols never send',async t=>{
  assert.equal(probeFor('xbh').commandId,'lango-005');
  assert.ok(probeFor('tcl').hex.startsWith('AA'));
  for(const name of ['unknown','custom','constructor',''])assert.equal(probeFor(name),null);
  const {service,port,id}=await setup(t);
  port.emit('data',Buffer.from('abc'));
  assert.equal((await service.protocolSelfCheck(id,{protocol:'unknown'})).rxBytes,3);
  assert.equal(port.writes.length,0);
  const lease=service.reserveProtocolTask(id);
  await assert.rejects(service.protocolSelfCheck(id,{protocol:'tcl'})); lease.release();
  assert.equal(port.writes.length,0);
});
test('AC-06-1/2 TCL uses a single software query and an ACK alone is not a pass',async t=>{
  const {service,port,id}=await setup(t);
  port.write=(bytes,cb)=>{port.writes.push(bytes);cb();setTimeout(()=>port.emit('data',Buffer.from('AB050ADF4E','hex')),15);};
  const result=await service.protocolSelfCheck(id,{protocol:'tcl'});
  assert.deepEqual(port.writes,[Buffer.from('AA0657002395','hex')]);
  assert.equal(result.transaction.status,'timeout');
  assert.equal(result.transaction.observedRxBytes,5);
  assert.equal(result.ack.hex.toUpperCase(),'AB050ADF4E');
  assert.notEqual(result.transaction.replyCheck?.status,'pass');
});
test('AC-06-2 a rejected write returns its failed transaction, never a timeout',async t=>{
  const {service,port,id}=await setup(t);
  port.write=(_bytes,cb)=>cb(new Error('write failure'));
  assert.equal((await service.protocolSelfCheck(id,{protocol:'xbh'})).transaction.status,'write-failed');
});
test('AC-06-3 guarded loopback observes exact local bytes and releases session',async t=>{
  const {service,port,id}=await setup(t);
  await assert.rejects(service.protocolSelfCheck(id,{protocol:'loopback'}));
  assert.equal(port.writes.length,0);
  const result=await service.protocolSelfCheck(id,{protocol:'loopback',detached:true});
  assert.equal(result.mode,'loopback');
  assert.equal(result.matched,true);
  assert.equal(port.writes.length,1);
  assert.equal(service.protocolTaskConnection().busy,false);
  assert.equal(service.snapshot().sessionId,id);
});
