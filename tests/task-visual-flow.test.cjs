'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const {validateFlow,runFlow,matches}=require('../electron/lib/task-visual-flow.cjs');
const step=(id,flow,type='delay')=>({id,type,flow});
const condition=(id,test,value)=>({when:{id,test,...(value!==undefined&&{value})}});
function harness(steps,exec){
  const calls=[],task={script:{steps},completedSteps:0,failedSteps:0};
  const run={deviceId:'test',steps:[]};
  let ms=10;
  const execute=()=>runFlow({task,run,stepRecord:({id},index)=>({id,index,label:id}),publish(){},log(){},trim:x=>x,now:()=>ms++,
    invoke:async item=>{calls.push(item);return exec?.(item,task)??{ok:true,output:'ready'};}});
  return {calls,task,run,execute};
}
test('flow executes the true path, skips the opposite and suppresses dependencies of skipped nodes',async()=>{
  const h=harness([step('a'),step('b',condition('a','contains','ready')),step('c',condition('a','notContains','ready')),
    step('d',condition('c','failed')),step('e',condition('a','elapsed',1))]);
  await h.execute();
  assert.deepEqual(h.calls.map(item=>item.id),['a','b','e']);
  assert.deepEqual(h.run.steps.map(item=>item.status),['success','success','skipped','skipped','success']);
  assert.equal(h.task.completedSteps,3);
  assert.equal(matches({id:'k',test:'notContains',value:'z'},new Map([['k',{status:'success',truncated:true,output:'abc'}]])),false);
});

test('bounded retries expand iteration variables without mutating the source or skipping cancellation',async()=>{
  const source={...step('check',{repeat:5,until:'success'},'waitText'),text:'item-{{index}}'};
  const h=harness([source,step('next',condition('check','success'))],item=>({ok:item.text!=='item-1'}));
  await h.execute();
  assert.deepEqual(h.calls.map(item=>item.text),['item-1','item-2',undefined]);
  assert.equal(source.text,'item-{{index}}');
  assert.equal(h.run.steps[0].iterations.length,2);
  const c=harness([source],(item,task)=>{task.cancelled=true;return {ok:false};});
  await c.execute();assert.equal(c.calls.length,1);
});

test('parallel probes start together before the next node, and failed paths stay failures',async()=>{
  const pending=[];
  const h=harness([step('a',{parallel:true,onError:'continue'}),step('b'),step('c',condition('a','failed'))],
    item=>item.id==='c'?{ok:true}:new Promise(resolve=>pending.push(resolve)));
  const running=h.execute();
  assert.equal(pending.length,2);
  assert.equal(h.calls.length,2);
  pending[0]({ok:false,error:'x'});pending[1]({ok:true});
  await running;
  assert.equal(h.calls[2].id,'c');
  assert.equal(h.task.failedSteps,1);
  const stopped=harness([step('a',{onError:'stop'}),step('b')],()=>{throw Error('denied');});
  stopped.task.continueOnError=true;await stopped.execute();
  assert.equal(stopped.calls.length,1);
});

test('flow rejects cycles, unknown input, unsafe repetition, parallel writes, protocol and stress dispatch',()=>{
  for(const steps of [
    [step('a',condition('a','success'))],
    [step('a',condition('b','failed')),step('b')],
    [step('a',{repeat:21})],[step('a',{repeat:2},'tap')],[step('a',{cmd:'unsafe'})],
    [step('a',{parallel:true}),step('b',condition('a','failed'))],
    [step('a',{parallel:true}),step('b',undefined,'input')],
    [step('a',{repeat:2}),step('a')],
    [step('a',{repeat:2}),step('b',undefined,'rs232Query')]]){
    assert.throws(()=>validateFlow(steps,'replay'),{code:'TASK_FLOW_INVALID'});
  }
  assert.throws(()=>validateFlow([step('x',{repeat:2})],'stress'),{code:'TASK_FLOW_INVALID'});
  assert.doesNotThrow(()=>validateFlow([step('x',undefined,'rs232Query')],'stress'));
});

test('worker normalizes and executes a pinned nested fragment using real replay control and fake device I/O',async()=>{
  const filename=require.resolve('../electron/lib/task-center-worker.cjs'),native=createRequire(filename);
  const model={structuredClone,Buffer,process,console,setTimeout,clearTimeout,setInterval,clearInterval,AbortController,
    require(name){
      if(name==='worker_threads')return {parentPort:{on(){},postMessage(){}},workerData:{adbPath:'fixture'}};
      if(name==='child_process')return {execFile:()=>assert.fail('unexpected process')};
      return native(name);
    }};
  vm.runInNewContext(readFileSync(filename,'utf8'),model,{filename});
  const invoked=[];
  Object.assign(model,{startRunLogWindow:async()=>null,broadcastTask(){},appendTaskLog(){},
    resolveRunDeviceId:async()=> 'fixture',executeStep:async(_task,_id,item)=>{invoked.push(item);return {ok:true};}});
  const {insertSteps}=await import('../src/shared/taskVisualFlow.js');
  const steps=insertSteps([],-1,[step('s1',{repeat:2}),step('s2',condition('s1','success'))],1,{id:'source',name:'Pinned'});
  assert.equal(steps[1].flow.when.id,steps[0].id);
  const script=model.normalizeScript({id:'test',steps});
  const task={script,completedSteps:0,failedSteps:0,continueOnError:false};
  const run={deviceId:'fixture',steps:[]};
  await model.runDevice(task,run);
  assert.equal(invoked.length,3);
  assert.match(run.steps[1].label,/Pinned/);
  assert.equal(run.status,'success');
});
