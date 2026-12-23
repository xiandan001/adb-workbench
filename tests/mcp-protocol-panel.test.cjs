const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createIpControlService } = require('../electron/lib/ip-control-service.cjs');
const { call } = require('../electron/lib/mcp-protocol-panel.cjs');
const name='protocol_panel_review';
test('recorded RS232 range failure returns the actual observed byte, without a second write', async t=>{
  let port,writes=0;
  const {createSerialService}=require('../electron/lib/serial-service.cjs');
  const svc=createSerialService({listPorts:async()=>[],createPort:()=>port=Object.assign(new EventEmitter(),{
    isOpen:false,open(cb){this.isOpen=true;this.emit('open');cb();},close(cb){this.isOpen=false;this.emit('close');cb();},
    write(_data,cb){writes++;cb();},drain(cb){cb();}
  })});
  t.after(()=>svc.dispose());
  const {sessionId}=await svc.connect({path:'MOCK'});
  await svc.send({sessionId,mode:'hex',lineEnding:'none',content:'FE08584248434D440208CF',protocolCommandId:'lango-005'});
  port.emit('data',Buffer.from('FE09584248434D4402087FCF','hex'));
  const result=call(name,{medium:'rs232'},(_m,n,id)=>svc.readProtocolPanel(n,id)).transactions[0];
  assert.deepEqual([result.commandId,result.status,result.expected,result.actual,result.rx],['lango-005','fail','0..2','127','FE09584248434D4402087FCF']);
  assert.equal(writes,1);
});
test('a manual IP Control exchange can be reviewed after reception without writing or opening a new connection', async t=>{
  const socket = Object.assign(new EventEmitter(), {connect(){},destroy(){},write(_data,cb){writes++;cb();}});
  let writes=0;
  const svc=createIpControlService({createSocket:()=>socket});t.after(svc.dispose);
  const connected=svc.connect({host:'127.0.0.1',port:8192});socket.emit('connect');
  const {sessionId}=await connected;
  const sent=await svc.send({sessionId,hex:'FE08584248434D440208CF'});assert.ok(sent.ok);
  socket.emit('data',Buffer.from('FE09584248434D4402087FCF','hex'));
  const read=(_medium,limit,id)=>svc.readProtocolPanel(limit,id);
  const list=call(name,{medium:'ip-control'},read);
  assert.equal(list.ok,true);assert.equal(list.transactions.length,1);
  const item=list.transactions[0];assert.equal(item.tx,'FE08584248434D440208CF');assert.equal(item.rx,'FE09584248434D4402087FCF');
  assert.equal(call(name,{medium:'ip-control',sourceRef:list.sourceRef,transactionId:item.transactionId},read).transactions[0].rx,item.rx);
  assert.equal(call(name,{medium:'ip-control',sourceRef:'panel-'+ '0'.repeat(24),transactionId:item.transactionId},read).code,'SOURCE_CHANGED');
  assert.equal(writes,1);
});
test('ACK alone stays unverified and invalid inputs cannot touch a transport',()=>{
  const read=()=>({sessionId:'fixture',rows:[{transaction:{id:4,status:'timeout',writeState:'written',protocol:'tcl'},tx:{id:1,hex:'AA01'},ack:{id:2,hex:'AB02'}}]});
  const dto=call(name,{medium:'rs232'},read).transactions[0];
  assert.equal(dto.status,'final-timeout');assert.equal(dto.rx,null);assert.equal(dto.recordIds.rx,null);
  for(const args of [{medium:'rs232',hex:'FF'},{medium:'ip-control',transactionId:1},{medium:'rs232',limit:5000},{medium:'rs232',source:'simulated'}]) {
    assert.equal(call(name,args,()=>assert.fail('invalid call')).ok,false);
  }
});
