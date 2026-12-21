'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {createProcessor}=require('../electron/lib/trace-processor.cjs');
const {connect}=require('../electron/lib/trace-processor-rpc.cjs');
const executable=path.resolve('build/perfetto/trace_processor_shell.exe');
const native=process.platform==='win32'&&fs.existsSync(executable);
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function harness(){
  const owners=[],sent=[];
  class Worker extends EventEmitter {
    constructor(){super();owners.push(this);}
    postMessage(message){sent.push(message);}
    terminate(){assert.fail('a responsive worker must shut down without forced termination');}
  }
  const filename=require.resolve('../electron/lib/trace-processor.cjs');
  const local=require('node:module').createRequire(filename);
  const files={lstat:async()=>({isFile:()=>true,nlink:1,size:123}),realpath:async file=>file};
  const module={exports:{}};
  require('node:vm').runInNewContext(fs.readFileSync(filename,'utf8'),{
    __dirname:path.dirname(filename),module,setTimeout,clearTimeout,
    require:id=>id==='node:worker_threads'?{Worker}:id==='node:fs/promises'?files:local(id)
  });
  const processor=module.exports.createProcessor({root:'root',executable});
  const summary=async id=>({id,digest:id,bytes:123});
  const request=(id,sql)=>processor.handle({summary},{id,sql,action:'query'});
  return {processor,request,owners,sent};
}

test('late results cannot release a cancelled request before ACK or complete the next request',async()=>{
  const {processor,request,owners,sent}=harness();
  const id=randomUUID(),other=randomUUID();
  const first=request(id,'SELECT 1'),second=request(other,'SELECT 2');
  await tick();
  const [worker]=owners;
  const {requestId}=sent[0];
  let drained=false;
  const cancel=processor.handle(null,{action:'cancelDeep',id}).then(()=>{drained=true;});
  worker.emit('message',{requestId,result:'late'});
  await tick();
  assert.equal(drained,false);
  assert.deepEqual(sent.map(m=>m.action),['query','abort']);
  worker.emit('message',{requestId,aborted:true});
  await cancel;
  assert.equal((await first).code,'cancelled');
  assert.equal(owners.length,1);
  assert.equal(sent.at(-1).action,'query');
  worker.emit('message',{requestId,result:'stale result'});
  worker.emit('message',{requestId:sent.at(-1).requestId,result:'second'});
  assert.equal((await second).result,'second');
  let stopped=false;
  const closing=processor.close();
  assert.equal(closing,processor.close());
  closing.then(()=>{stopped=true;});
  assert.equal(sent.at(-1).action,'shutdown');
  worker.emit('message',{stopped:true});
  await tick();
  assert.equal(stopped,false);
  worker.emit('exit',0);
  await closing;
  assert.equal(stopped,true);
});

test('cancel and shutdown release requests still resolving metadata without starting a worker',async()=>{
  for(const action of ['cancelDeep','close']){
    const {processor,owners}=harness();
    const id=randomUUID();
    const pending=processor.handle({summary:()=>new Promise(()=>{})},{action:'deep',id});
    if(action==='close')await processor.close();
    else await processor.handle(null,{action,id});
    assert.equal((await pending).code,'cancelled');
    assert.equal(owners.length,0);
    await processor.close();
  }
});

test('closing a live session drains pending requests and discards the queue',async()=>{
  const {processor,request,owners,sent}=harness();
  const id=randomUUID();
  const calls=[request(id,'SELECT 1'),request(id,'SELECT 1'),request(id,'SELECT 2')];
  await tick();
  const closing=processor.close();
  assert.deepEqual(sent.map(row=>row.action),['query','shutdown']);
  owners[0].emit('message',{requestId:sent[0].requestId,result:'late'});
  owners[0].emit('exit',0);
  await closing;
  for(const result of await Promise.all(calls))assert.equal(result.code,'cancelled');
  assert.equal((await request(id,'SELECT 3')).ok,false);
});

test('RPC close is idempotent and resolves after the owned process exits',{skip:!native},async t=>{
  const rpc=connect(executable);
  t.after(()=>rpc.close());
  await rpc.call(1,require('./helpers/perfetto-sample.cjs').sample());
  await rpc.call(2);
  const closed=rpc.close();
  assert.equal(closed,rpc.close());
  await closed;
  // Signal 0 only checks existence, without delivering a signal.
  assert.throws(()=>process.kill(rpc.pid,0),{code:'ESRCH'});
});

test('cold evidence modules, warm reuse and repeated switches isolate traces',{skip:!native},async t=>{
  const root=await fs.promises.mkdtemp(path.join(await fs.promises.realpath(require('node:os').tmpdir()),'trace-switch-'));
  const processor=createProcessor({root,executable});
  const reports=new Map();
  t.after(async()=>{
    await processor.close();
    for(const id of reports.keys())await fs.promises.unlink(path.join(root,id+'.pftrace'));
    await fs.promises.rmdir(root);
  });
  const {sample,packet,field}=require('./helpers/perfetto-sample.cjs');
  for(const bytes of [sample(),packet(1,9,field(1,Buffer.concat([field(1,11),field(3,128)])))]){
    const id=randomUUID();
    await fs.promises.writeFile(path.join(root,id+'.pftrace'),bytes);
    reports.set(id,{id,bytes:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')});
  }
  const [a,b]=reports.keys();
  async function query(id,sql){
    const response=await processor.handle({summary:async key=>reports.get(key)},{id,action:'query',sql});
    assert.equal(response.ok,true,JSON.stringify(response));
    return response.result.rows[0];
  }
  const binder='SELECT COUNT(*) AS n FROM android_binder_txns x';
  const input='SELECT COUNT(*) AS n FrOm android_input_events x';
  const slices='SELECT COUNT(*) AS n FROM slice';
  assert.equal((await query(a,binder)).n,0);
  const count=(await query(a,slices)).n;
  assert.ok(count>0);
  assert.equal((await query(b,input)).n,0);
  assert.equal((await query(b,slices)).n,0);
  assert.equal((await query(a,slices)).n,count);
  assert.equal((await query(a,binder)).n,0);
  const bad=await processor.handle({summary:async()=>reports.get(a)},{id:a,action:'query',
    sql:'INCLUDE PERFETTO MODULE android.binder; '+binder});
  assert.equal(bad.code,'invalid');
});
