// Generate persisted task receipts using production decoders/validators and in-memory transports.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSerialService } = require('../../electron/lib/serial-service.cjs');
const { createIpControlService } = require('../../electron/lib/ip-control-service.cjs');
const { validateSerialPlan } = require('../../electron/lib/task-rs232.cjs');
const { runReadbackCase } = require('../../electron/lib/task-rs232-readback.cjs');
const { runIpQuery, validateIpPlan } = require('../../electron/lib/task-ip-control.cjs');
const { plan, retain } = require('../../electron/lib/task-protocol-review.cjs');
const { summary } = require('../../electron/lib/task-stress-checkpoint.cjs');

module.exports = async function makeRecordedHistory() {
  const devices = [{deviceId:'FIXTURE-COM-A',completedRounds:0,failedRounds:1,cancelledRounds:1,steps:[]},
    {deviceId:'FIXTURE-TCP-B',completedRounds:0,failedRounds:2,cancelledRounds:0,steps:[]}];
  const task = { id:'task-17171-abc', scriptName:'fixture offline review', mode:'stress',status:'cancelled',interrupted:true,
    cancelled:true,script:{mode:'stress',loop:{count:2,intervalMs:1000},acceptance:{failurePolicy:'strict',minSuccessRate:100}},deviceRuns:devices };
  task.protocolReview = plan(task.script, devices.length);
  const writes = [];
  function record(targetIndex,step,result) {
    retain(task,devices[targetIndex],step,result);
    devices[targetIndex].steps.push({...step,label:step.id,status:result.ok?'success':'failed',error:result.error});
  }
  const write = {id:'lango-042',hex:'FE09584248434D44030314CF'};
  const serialStep = {id:'case-volume',type:'rs232Query',roundIndex:2,rs232CommandId:write.id,rs232Command:write,
    rs232Readback:{queryId:'lango-043',format:'byte',rows:[{action:write,expected:'20'}]}};
  class Port extends EventEmitter {
    open(done) {this.isOpen=true;done();}
    close(done) {this.isOpen=false;this.emit('close');done();}
    write(data,done) {
      writes.push(data.toString('hex'));
      this.emit('data',Buffer.from(writes.length===1?'FE0A584248434D4403031401CF':'FE09584248434D4402030FCF','hex')); done();
    }
    drain(done) { done(); }
  }
  const serial=createSerialService({listPorts:async()=>[],createPort:()=>new Port()});
  try {
    const session = await serial.connect({path:'FAKE-PORT-ONLY'});
    const lease=serial.reserveProtocolTask(session.sessionId,validateSerialPlan({steps:[serialStep]}).commands);
    try { const result=await runReadbackCase(lease,serialStep,0); assert.equal(result.status,'fail'); record(0,serialStep,result); }
    finally { lease.release(); }
  } finally { await serial.dispose(); }

  let socket;
  const ip=createIpControlService({
    createSocket:()=>socket=Object.assign(new EventEmitter(),{ connect(){},destroy(){},write(data,done) {
      writes.push(data.toString('hex')); this.emit('data',Buffer.from(data[0]===0xfe?'FE09584248434D4402087FCF':'AB050ADF4E','hex')); done();
    }}),
    transactionTiming:{setTimer:fn=>setTimeout(fn,5),clearTimer:clearTimeout},
  });
  try {
    const pending=ip.connect({mode:'tcp-client',host:'192.0.2.61',port:8192}); socket.emit('connect'); assert.ok((await pending).ok);
    for (const [roundIndex,ipCommandId] of [[1,'lango-005'],[2,'tcl-007']]) {
      const step={id:'ip-query',type:'ipControlQuery',roundIndex,ipCommandId};
      const lease=ip.reserveTask(ip.taskTarget(),validateIpPlan({steps:[step]}));
      try {
        const result=await runIpQuery(lease,step);
        assert.equal(result.status,roundIndex===1?'fail':'unverified');
        record(1,step,result);
      } finally { lease.release(); }
    }
  } finally { ip.dispose(); }
  task.stressSummary=summary(task);
  return { record:task, writes };
};
