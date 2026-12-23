'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { EventEmitter, once } = require('node:events');
const { createIpControlService } = require('../electron/lib/ip-control-service.cjs');
const { createSerialService } = require('../electron/lib/serial-service.cjs');
const { inspectTaskRun } = require('../electron/lib/task-preflight.cjs');
const { validateSerialPlan, runSerialQuery } = require('../electron/lib/task-rs232.cjs');
const { validateIpPlan, checkIpTarget, runIpQuery } = require('../electron/lib/task-ip-control.cjs');
const { createRunComparisonIdentity } = require('../electron/lib/task-run-manifest.cjs');

const repeat = (id, count = 2, options = {}) => ({ id, mode:'count', count, intervalMs:0, retries:0, onError:'stop', ...options });
const serial = { id:'serial', type:'rs232Query', rs232CommandId:'lango-005' };
const ip = { id:'ip', type:'ipControlQuery', ipCommandId:'lango-005' };
const snapshot = { id:'lango-042', hex:'FE09584248434D44030300CF' };
const write = { ...serial, rs232CommandId:snapshot.id, rs232Command:snapshot };
const table = { ...write, rs232Readback:{queryId:'lango-043',format:'byte',rows:[{action:snapshot,expected:'0'}]} };
const outer = repeat('outer',3);
const inner = repeat('inner',2,{retries:1});
const timer = repeat('timer',0,{mode:'duration',durationMs:250});
const tcp = {sessionId:'tcp-test', status:'connected', mode:'tcp-client', host:'127.0.0.1',port:8081};
const preview = script => inspectTaskRun({script,serialSessionId:'unit'}, {
  getSerialConnection:()=>({status:'connected',sessionId:'unit',path:'TEST'}), getIpTarget:()=>tcp,
});

test('per-command leases cover only enclosing loops, including nested retries and whole-task rounds',async()=>{
  const steps = [{...serial, loops:[outer]}, {...ip, loops:[outer,inner]}, {...serial,id:'nested',loops:[outer,inner]}, {...ip,id:'outside'}];
  const script={mode:'stress',loop:{count:5},steps};
  const checked=await preview(script);
  assert.ok(checked.ok);
  assert.deepEqual(checked.rs232Commands.map(c=>c.attempts),[15,60]);
  assert.deepEqual(checked.ipCommands.map(c=>c.attempts),[60,5]);
  const changed=structuredClone(script);
  changed.steps[1].loops[1].count++;
  const second=await preview(changed);
  assert.ok(second.ok);
  assert.notEqual(checked.fingerprint,second.fingerprint);
  assert.notEqual(createRunComparisonIdentity(script).scriptHash,createRunComparisonIdentity(changed).scriptHash);
});

test('write and readback actions require explicit bounded, non-retrying loops; single-use never enters a loop',async()=>{
  for(const step of [write,table]){
    const result = await preview({steps:[{...step,loops:[outer,repeat('pair')]}]});
    assert.ok(result.ok);
    assert.deepEqual(result.rs232Commands.map(c=>c.attempts),step===write?[6]:[6,6]);
    assert.ok(result.rs232Commands[0].requiresConfirmation);
    for (const loops of [[timer],[outer,inner],[inner,outer]]) {
      const denied=await preview({steps:[{...step,loops}]});
      assert.equal(denied.ok,false);
      assert.deepEqual(denied.issues,[{code:'TASK_RS232_LOOP_WRITE',section:'steps',stepIndex:0}]);
    }
  }
  const one = {...serial,rs232CommandId:'lango-105',rs232Command:{id:'lango-105',hex:'FE09584248434D44021B01CF',reviewed:true}};
  assert.equal(validateSerialPlan({steps:[one]}).commands[0].singleOnly,true);
  const denied = await preview({steps:[{...one,loops:[repeat('single',1)]}]});
  assert.deepEqual(denied.issues,[{code:'TASK_RS232_SINGLE_ONLY',section:'steps',stepIndex:0}]);
});

test('time-only reads keep bounded lifetimes and UDP never gets a repeated lease',()=>{
  assert.equal(validateSerialPlan({steps:[{...serial,loops:[timer]}]}).commands[0].attempts,null);
  for (const loops of [[timer],[outer],[repeat('retry',1,{retries:1})]]) {
    const commands=validateIpPlan({steps:[{...ip,loops}]});
    assert.throws(()=>checkIpTarget({...tcp,mode:'udp',status:'ready'},commands),{code:'TASK_IP_UDP_AMBIGUOUS'});
  }
  const invalid=[repeat('a',1000),repeat('b',11)];
  assert.throws(()=>validateSerialPlan({steps:[{...serial,loops:invalid}]}),{code:'TASK_FLOW_INVALID'});
  assert.throws(()=>validateIpPlan({steps:[{...ip,loops:invalid}]}),{code:'TASK_FLOW_INVALID'});
  const many=[repeat('a',1000),repeat('b',6,{retries:1})];
  assert.throws(()=>validateSerialPlan({steps:[{...serial,loops:many}]}),{code:'TASK_PROTOCOL_LOOP_LIMIT'});
  assert.throws(()=>validateIpPlan({steps:[{...ip,loops:many}]}),{code:'TASK_PROTOCOL_LOOP_LIMIT'});
});

test('malformed loop structure fails preflight even without a protocol step', async()=>{
  for(const step of [serial,ip,{type:'delay', id:'plain'}]) {
    const bad={steps:[{...step,loops:[repeat('broken',0)]}]};
    assert.deepEqual((await preview(bad)).issues,[{code:'TASK_FLOW_INVALID',section:'steps',stepIndex:0}]);
  }
});

test('a local condition bounds the wire budget even if the exit step is not the protocol step',async()=>{
  const condition={id:'probe',test:'success'};
  const group=repeat('until',5,{mode:'condition',condition});
  const delay={id:'probe',type:'delay',durationMs:1,loops:[group]};
  const script={steps:[{...write,loops:[group]},delay]};
  assert.equal((await preview(script)).rs232Commands[0].attempts,5);
  const timed=await preview({...script,mode:'stress',loop:{count:0,durationMs:1000}});
  assert.equal(timed.issues[0].code,'TASK_RS232_LOOP_WRITE');
  const changed=await preview({steps:[{...write,loops:[group]},{...delay,loops:[]}]});
  assert.equal(changed.issues[0].code,'TASK_FLOW_INVALID');
});

test('single-occurrence retests never implicitly repeat the original loop or mutate its source',async()=>{
  const {protocolDraft}=require('../electron/lib/task-round-actions.cjs');
  const {captureRunSnapshot}=require('../electron/lib/task-rerun.cjs');
  const script={id:'original',mode:'replay',continueOnError:false,name:'single repeat',steps:[{...ip,loops:[outer]}]};
  const rerunSnapshot=await captureRunSnapshot(script);
  const record={...createRunComparisonIdentity(script,rerunSnapshot.runOptions),rerunSnapshot};
  const row={index:1,targetIndex:0,steps:[{id:ip.id,status:'failed'}]};
  const archive={async *failures(){yield row;},async round(){return [row];}};
  for (const scope of ['failed','from']) {
    const next=await protocolDraft(record,archive,{scope,round:1,stepId:ip.id,targetIndex:0});
    assert.equal(validateIpPlan(next)[0].attempts,1);
    assert.equal(next.steps[0].loops,undefined);
  }
  assert.equal(validateIpPlan(await protocolDraft(record,archive,{scope:'full'}))[0].attempts,3);
});

test('RS232 mock reserves a finite ticket and does not send a fourth query',async t=>{
  const port = Object.assign(new EventEmitter(),{
    open(cb){this.isOpen=true;cb();},close(cb){this.isOpen=false;this.emit('close');cb();},drain(cb){cb();},
    writes:0,
    write(bytes,cb){this.writes++;cb();this.emit('data',Buffer.from('fe09584248434d44020801cf','hex'));},
  });
  const service=createSerialService({listPorts:async()=>[],createPort:()=>port});
  t.after(()=>service.dispose());
  const {sessionId}=await service.connect({path:'COM7'});
  const step={...serial,loops:[outer]};
  const {commands}=validateSerialPlan({steps:[step]});
  const lease=service.reserveProtocolTask(sessionId,commands);
  t.after(()=>lease.release());
  for(let i=0;i<3;i++) assert.equal((await runSerialQuery(lease,step)).status,'pass');
  assert.equal((await runSerialQuery(lease,step)).stopRun,true);
  assert.equal(port.writes,3);
});

test('TCP loopback: each checked IP query consumes exactly one authorized attempt',async t=>{
  let count=0;
  const service=createIpControlService();
  const server=net.createServer(socket=>{
    socket.on('data',data=>{
      assert.equal(data.toString('hex'),'fe08584248434d440208cf');
      count++;
      socket.write(Buffer.from('fe09584248434d44020801cf','hex'));
    });
  });
  t.after(()=>{service.dispose();server.close();});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const result=await service.connect({mode:'tcp-client',host:'127.0.0.1',port:server.address().port});
  assert.equal(result.ok,true);
  const step={...ip,loops:[outer]};
  const lease=service.reserveTask(service.taskTarget(),validateIpPlan({steps:[step]}));
  for(let i=0;i<3;i++) assert.equal((await runIpQuery(lease,step)).status,'pass');
  await assert.rejects(lease.send(step.id,step.ipCommandId),{code:'TASK_IP_QUERY'});
  assert.equal(count,3);
  lease.release();
});
