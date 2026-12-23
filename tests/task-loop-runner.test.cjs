const test = require('node:test');
const assert = require('node:assert/strict');
const { runStepLoops } = require('../electron/lib/task-loop-runner.cjs');

const loop = (id, options) => ({ id, mode:'count', count:2, intervalMs:0, retries:0, onError:'stop', ...options });
const node = (id, loops, extra) => ({id, type:'delay', loops, ...extra});
const pass = {ok:true, output:'yes'};
const fail = {ok:false, error:'no'};

function fixture(steps, invoke = () => pass, options = {}) {
  const run = { deviceId:'mock',steps:[] };
  const task = {script:{steps,mode:options.outerRound?'stress':'replay'},deviceRuns:[run],completedSteps:0,failedSteps:0};
  const calls = [], waits = [], progress = [];
  let time = 0;
  const execute = () => runStepLoops({
    task,run,now:()=>time,publish:()=>progress.push(structuredClone(run.loopProgress)),
    sleep:async ms=>{waits.push(ms);time+=ms;},log(){},trim:value=>value,
    stepRecord:(step,index)=>({id:step.id,type:step.type,label:step.id,index}),
    invoke:async(step,record)=>{
      calls.push(step.id);
      return invoke(step,record,task,ms=>{time+=ms;});
    },...options
  });
  return {task,run,calls,waits,progress,execute};
}

test('a nested range runs in-place without copying the script, with inner and outer round coordinates',async()=>{
  const a=loop('a',{intervalMs:40}), b=loop('b',{count:3,intervalMs:50});
  const steps=[node('setup'),node('first',[a]),node('sample',[a,b]),node('last',[a]),node('end')];
  const before=structuredClone(steps);
  const m=fixture(steps,(_step,_record,_task,tick)=>{tick(125);return pass;});
  const result=await m.execute();
  assert.equal(result.failed,false);
  assert.deepEqual(m.calls,['setup','first','sample','sample','sample','last','first','sample','sample','sample','last','end']);
  assert.deepEqual(m.waits,[50,50,40,50,50]);
  assert.equal(m.task.completedSteps,12);
  assert.deepEqual(m.run.steps[8].loopPath.map(p=>[p.id,p.round]),[['a',2],['b',2]]);
  assert.ok(m.progress.some(p=>p?.stepId==='sample' && p.round===2 && p.path[1].count===3));
  assert.equal(m.run.loopProgress.finished,true);
  assert.deepEqual(steps,before);
});

test('duration and outer deadlines bound waits and nested scheduling without extra rounds', async()=>{
  const a=loop('a',{mode:'duration',durationMs:1000,intervalMs:200});
  const f=fixture([node('x',[a]),node('end')],(_s,_r,_t,tick)=>{tick(150);return pass;});
  await f.execute();
  assert.deepEqual(f.calls,['x','x','x','end']);
  assert.deepEqual(f.waits,[200,200,150]);
  const g=fixture([node('x',[a,loop('b',{count:6,intervalMs:200})]),node('end')],
    (_s,_r,_t,tick)=>{tick(100);return pass;},{outerRound:8,records:[],deadline:450});
  await g.execute();
  assert.deepEqual(g.calls,['x','x']);
  assert.deepEqual(g.waits,[200,50]);
  assert.equal(g.run.steps[1].roundIndex,8);
  assert.equal(g.run.loopProgress.outerRound,8);
});

test('a short setup and long interval still publish the first round and elapsed progress', async()=>{
  const group=loop('s',{mode:'duration',durationMs:2500,intervalMs:5000});
  const f=fixture([node('setup'),node('sample',[group])]);
  await f.execute();
  assert.deepEqual(f.waits,[1000,1000,500]);
  assert.deepEqual(f.progress.filter(p=>p&&!p.finished).map(p=>p.path[0].elapsedMs),[0,1000,2000,2500]);
  assert.equal(f.run.loopProgress.path[0].elapsedMs,2500);
  assert.equal(f.run.loopProgress.finished,true);
});

test('condition exits after the complete matching lap; a negative match cannot be inferred from truncated data',async()=>{
  const a=loop('a',{mode:'condition',count:3,condition:{id:'x',test:'contains',value:'ready'}});
  const f=fixture([node('x',[a]),node('y',[a]),node('end')],(_s,r)=>({ok:true,output:r.round===2?'ready':'hold'}));
  assert.equal((await f.execute()).failed,false);
  assert.deepEqual(f.calls,['x','y','x','y','end']);
  const b={...a,condition:{...a.condition,test:'notContains'}};
  const g=fixture([node('x',[b]),node('end')],()=>pass,{trim:value=>value[0]});
  const result=await g.execute();
  assert.equal(result.failed,true);assert.equal(result.stopped,true);
  assert.deepEqual(g.calls,['x','x','x']);
  assert.equal(g.run.loopFailures[0].stepId,'x');
  assert.equal(g.run.loopFailures[0].round,3);
});

test('a retry does not repeat successful neighbors and tracks all nested coordinates',async()=>{
  const a=loop('a',{retries:5}),b=loop('b',{count:1,retries:1,onError:'continue'});
  const f=fixture([node('one',[a]),node('probe',[a,b]),node('end')],
    (s,r)=>s.id==='probe'&&(r.attempt===1||r.loopPath[0].round===2)?fail:pass);
  const result=await f.execute();
  assert.equal(result.failed,true);assert.equal(result.stopped,false);
  assert.deepEqual(f.calls,['one','probe','probe','one','probe','probe','end']);
  assert.equal(f.task.failedSteps,1);
  assert.equal(f.run.loopFailureCount,1);
  const [recovered,last]=f.run.loopFailures;
  assert.equal(recovered.recovered,true);
  assert.equal(last.attempt,2);
  assert.equal(last.stepIndex,1);
  assert.deepEqual(last.path.map(p=>p.round),[2,1]);
});

test('break affects only the inner scope; stop and critical failures terminate all scopes',async()=>{
  const a=loop('a'), b=loop('b',{onError:'break'});
  const f=fixture([node('bad',[a,b]),node('tail',[a,b]),node('outer',[a]),node('end')],s=>s.id==='bad'?fail:pass);
  assert.equal((await f.execute()).failed,true);
  assert.deepEqual(f.calls,['bad','outer','bad','outer','end']);
  for (const [onError,critical] of [['stop',false],['continue',true]]) {
    const g=fixture([node('bad',[loop('s',{onError,retries:critical?3:0})],{critical}),node('end')],()=>fail);
    assert.equal((await g.execute()).stopped,true);
    assert.deepEqual(g.calls,['bad']);
  }
});

test('cancellation during an interval and synchronous all-skipped ranges unwind without dispatching another node',async()=>{
  const a=loop('a',{count:10000,intervalMs:500});
  const f=fixture([node('wait',[a]),node('tail')],()=>pass,{sleep(){f.task.cancelled=true;throw Error('cancel');}});
  assert.equal((await f.execute()).stopped,true);
  assert.deepEqual(f.calls,['wait']);
  const g=fixture([node('ready'),node('skip',[loop('b',{count:10000})],{flow:{when:{id:'ready',test:'failed'}}})]);
  setImmediate(()=>{g.task.cancelled=true;});
  const result=await g.execute();
  assert.equal(result.stopped,true);assert.equal(result.failed,false);
  assert.deepEqual(g.calls,['ready']);
  assert.ok(g.run.steps.length<=32);
});

test('elapsed and dependency tests see this lap only, parallel probes join, and flow.repeat remains independent',async()=>{
  const group=loop('a',{onError:'continue'});
  const entries=[];
  const f=fixture([node('a',[group],{flow:{parallel:true}}),node('b',[group]),
    node('c',[group],{type:'waitText', text:'Lap {{index}}',flow:{when:{id:'a',test:'success'}}}),
    node('d',[group],{flow:{when:{id:'c',test:'elapsed',value:5},repeat:2}})],
    async(s,r,t,tick)=>{
      entries.push(s.text||s.id);
      if(s.id==='a') {await new Promise(resolve=>setImmediate(resolve));return r.round===1?pass:fail;}
      tick(10);return pass;
    });
  await f.execute();
  assert.deepEqual(entries,['a','b','Lap 1','d','d','a','b']);
  assert.equal(f.run.steps.at(-1).status,'skipped');
});

test('only confirmed failures on repeatable read commands may retry; unverified transport stops the task', async()=>{
  for (const type of ['rs232Query','ipControlQuery']) {
    const step=node('q',[loop('a',{count:1,retries:2,onError:'continue'})],
      {type, rs232CommandId:'lango-043',ipCommandId:'lango-043'});
    const failOnce=(_s,r)=>r.attempt===1?{...fail,rs232Outcome:'fail'}:{...pass,rs232Outcome:'pass'};
    const f=fixture([step],failOnce);
    f.task.ipTarget={mode:'tcp-client'};
    assert.equal((await f.execute()).failed,false);
    assert.deepEqual(f.calls,['q','q']);
    assert.equal(f.run.steps[0].rs232Outcome,'pass');
    const g=fixture([step,node('end')],()=>({...fail,rs232Outcome:'final-timeout'}));
    g.task.ipTarget={mode:'tcp-client'};
    assert.equal((await g.execute()).stopped,true);
    assert.deepEqual(g.calls,['q']);
    assert.equal(g.task.unverifiedSteps,1);
    const h=fixture([{...step,...(type==='rs232Query'?{rs232Readback:{}}:{})}],failOnce);
    h.task.ipTarget={mode:'udp'};
    await h.execute();
    assert.deepEqual(h.calls,['q']);
  }
});

test('large nested loops retain bounded details, exact failure count, first failure and cooperative progress', async()=>{
  const a=loop('a',{count:100,onError:'continue'}), b=loop('b',{count:100,onError:'continue'});
  let yielded=false;
  setImmediate(()=>{yielded=true;});
  const f=fixture([node('probe',[a,b])],(_s,r)=>r.round===1||r.round===2?fail:pass);
  const result=await f.execute();
  assert(yielded);
  assert.equal(result.counters.failedSteps,200);
  assert.equal(f.task.completedSteps,9800);
  assert.equal(f.run.loopFailureCount,200);
  assert.equal(f.run.loopFailures.length,100);
  assert.deepEqual(f.run.loopFailures[0].path.map(p=>p.round),[1,1]);
  assert.equal(f.run.steps.length,120);
  assert.equal(f.run.steps[0].status,'failed');
  assert.equal(f.run.steps.at(-1).round,100);
  assert.ok(f.progress.length<=2);
});

test('a timed loop with a frozen clock fails closed instead of dispatching unbounded commands',async()=>{
  const f=fixture([node('delay',[loop('test',{mode:'duration',durationMs:100})]),node('end')]);
  const result=await f.execute();
  assert.equal(f.calls.length,10000);
  assert.equal(result.stopped,true);
  assert.equal(result.failed,true);
  assert.equal(f.run.loopFailures[0].round,10000);
});

test('discontinuous ranges and cross-boundary parallel steps are rejected before the first invocation',async()=>{
  const a=loop('a');
  for (const steps of [[node('x',[a]),node('y'),node('z',[a])],[node('x',[a],{flow:{parallel:true}}),node('y')]]) {
    const f = fixture(steps);
    await assert.rejects(f.execute(), {code:'TASK_FLOW_INVALID'});
    assert.deepEqual(f.calls,[]);
  }
});

test('real worker retains normalized loop paths, failed round coordinates and outer stress totals', async () => {
  const filename = require.resolve('../electron/lib/task-center-worker.cjs');
  const native = require('node:module').createRequire(filename);
  const model = { structuredClone,Buffer,process,console,setTimeout,clearTimeout,setInterval,clearInterval,AbortController,
    require(name) {
      if(name==='worker_threads') return {parentPort:{on(){},postMessage(){}},workerData:{adbPath:'fixture'}};
      if(name==='child_process') return {execFile:()=>assert.fail('unexpected real-device process')};
      return native(name);
    }};
  require('node:vm').runInNewContext(require('node:fs').readFileSync(filename,'utf8'),model,{filename});
  const snapshots=[];
  let samples=0;
  Object.assign(model,{startRunLogWindow:async()=>null,broadcastTask(task){snapshots.push(model.publicTask(task));},
    resolveRunDeviceId:async()=> 'fixture',
    executeStep:async(_task,_id,step)=>step.id==='sample'&&++samples===3?fail:pass});
  const a=loop('local',{onError:'continue'});
  const script=model.normalizeScript({id:'fixture',mode:'stress',loop:{count:2,intervalMs:0},
    report:{includePerformance:false},acceptance:{failOnCrash:false,failOnAnr:false},
    steps:[node('prepare'),node('sample',[a]),node('end')]});
  const run={deviceId:'fixture',steps:[]};
  const task={id:'fixture',script,logs:[],deviceRuns:[run],completedSteps:0,failedSteps:0};
  await model.runStressDevice(task,run);
  assert.equal(samples,4);
  assert.equal(run.completedRounds,1);
  assert.equal(run.failedRounds,1);
  assert.equal(run.status,'failed');
  assert.equal(task.completedSteps,7);
  assert.equal(task.failedSteps,1);
  const device=snapshots.at(-1).deviceRuns[0];
  assert.equal(device.loopFailures[0].stepId,'sample');
  assert.equal(device.loopFailures[0].path[0].round,1);
  assert.equal(device.loopFailures[0].outerRound,2);
  assert.equal(device.loopProgress.finished,true);
  assert.equal(device.steps.at(-2).roundIndex,2);
});
