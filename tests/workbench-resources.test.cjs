const test=require('node:test');
const assert=require('node:assert/strict');
const {createResourceQueue}=require('../electron/lib/workbench-resources.cjs');

const cycle=()=>new Promise(resolve=>setImmediate(resolve));
const gate=()=>{
  let done;
  const promise=new Promise(resolve=>{done=resolve;});
  return {done,promise};
};

test('active firmware and high pressure reduce background admissions without holding a foreground request',async()=>{
  let pressure=true,protectedWrite=false;
  const queue=createResourceQueue({slots:4,pressure:()=>pressure});
  queue.setCriticalProbe(()=>protectedWrite);
  const first=gate(),second=gate(),third=gate();
  const running=queue.schedule('report',()=>first.promise,{source:'trace'});
  const pending=queue.schedule('index',()=>second.promise,{source:'search'});
  const deferred=queue.schedule('report',()=>third.promise,{source:'quality'});
  assert.equal(queue.stats().mode,'reduced');
  assert.equal(queue.stats().active,1);
  assert.equal(queue.stats().waiting,2);
  assert.equal(await queue.schedule('interactive',()=>42),42);
  protectedWrite=true;pressure=false;
  assert.equal(queue.stats().mode,'critical');
  first.done();await running;await cycle();
  assert.equal(queue.stats().active,1);
  assert.equal(queue.stats().tasks.find(row=>row.state==='running').source,'quality');
  protectedWrite=false;
  await queue.schedule('live',()=>true);
  assert.equal(queue.stats().mode,'normal');
  assert.equal(queue.stats().waiting,0);
  second.done();third.done();await Promise.all([pending,deferred]);
  assert.equal(queue.stats().completed,5);
});

test('Task cancellation is explicit, propagated once and releases the permit only after cleanup',async()=>{
  const queue=createResourceQueue({slots:2});
  const release=gate();
  let stopped=0;
  const task=queue.schedule('report',signal=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>{stopped++;release.promise.then(resolve);});
  }),{source:'artifact',allowCancel:true,interruptible:true,key:'do not log this file path'});
  const next=queue.schedule('index',()=>7,{source:'search'});
  await cycle();
  const id=queue.stats().tasks[0].id;
  assert.equal(queue.cancel(id),true);
  assert.equal(queue.cancel(id),false);
  assert.equal(queue.cancel(queue.stats().tasks[1].id),false);
  assert.equal(stopped,1);
  assert.equal(queue.stats().waiting,1);
  assert.equal(queue.stats().tasks[0].state,'stopping');
  const rejected=assert.rejects(task,{name:'AbortError'});
  release.done();await rejected;assert.equal(await next,7);
  assert.equal(queue.stats().cancelled,1);
  assert.doesNotMatch(JSON.stringify(queue.stats()),/do not log/);
});

test('queue shutdown rejects queued work, drains started protected work and refuses late admissions',async()=>{
  const queue=createResourceQueue({slots:3});
  const protectedWork=gate();
  const finalize=queue.schedule('report',()=>protectedWork.promise);
  const worker=queue.schedule('live',signal=>new Promise(resolve=>signal.addEventListener('abort',()=>resolve())),{interruptible:true});
  const deferred=queue.schedule('index',()=>assert.fail('should never start'));
  await cycle();
  const checked=[assert.rejects(worker,{name:'AbortError'}),assert.rejects(deferred,{name:'AbortError'})];
  const cleanup=queue.shutdown();
  assert.strictEqual(queue.shutdown(),cleanup);
  await Promise.all(checked);
  await assert.rejects(queue.schedule('interactive',()=>{}),{name:'AbortError'});
  assert.equal(queue.stats().active,1);
  protectedWork.done(9);assert.equal(await finalize,9);
  await cleanup;
  assert.equal(queue.stats().active,0);
  assert.equal(queue.stats().waiting,0);
  assert.equal(queue.stats().cancelled,2);
});

test('nested search to log and AI helpers never wait on a second permit; conflicting keys fail fast',async()=>{
  const queue=createResourceQueue({slots:1});
  const result=await queue.schedule('index',async()=>{
    const log=await queue.schedule('report',()=>1);
    const ai=await queue.schedule('report',()=>2,{key:'search'});
    await assert.rejects(queue.schedule('report',()=>3,{key:'other'}),{code:'AI_WORKER_BUSY'});
    return [log,ai];
  },{key:'search',source:'search'});
  assert.deepEqual(result,[1,2]);
  assert.equal(queue.stats().peak,1);
  assert.equal(queue.stats().waiting,0);
});

test('aging, numeric tracing and retained history do not expose work keys or payloads',async()=>{
  let t=0;
  const queue=createResourceQueue({slots:1,now:()=>t});
  const busy=gate(),order=[];
  const blocker=queue.schedule('report',()=>busy.promise);
  const low=queue.schedule('index',()=>order.push(1),{key:'private query',source:'untrusted entry'});
  t=16000;
  const high=queue.schedule('interactive',()=>order.push(2));
  busy.done();
  await Promise.all([blocker,low,high]);
  assert.deepEqual(order,[1,2]);
  assert.equal(queue.stats().recent.find(row=>row.id===2).waitMs,16000);
  assert.doesNotMatch(JSON.stringify(queue.stats()),/private|untrusted/);
  for(let i=0;i<26;i++)await queue.schedule('index',()=>true);
  await assert.rejects(queue.schedule('live',()=>{throw Error('fixture');}));
  assert.equal(queue.stats().failed,1);
  assert.equal(queue.stats().recent.length,20);
});
