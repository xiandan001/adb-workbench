const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {sample}=require('./helpers/perfetto-sample.cjs');
const {parseTrace}=require('../electron/lib/performance-trace-parser.cjs');
const {createTraceService}=require('../electron/lib/performance-trace.cjs');

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'trace-history-'));
  const bin=path.join(root,'trash');
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(bin);
  const state={now:10000,parse:parseTrace,calls:0,bytes:sample()};
  const device={
    bind:()=>({id:'A',transport:'adb',generation:1,transportId:'1'}),
    probe:async()=>({sdk:37,writable:true,sources:'linux.ftrace',freeKiB:90000,hostFreeKiB:90000}),
    begin:async()=>{},read:async()=>state.bytes,release:async()=>{}
  };
  const service=createTraceService({root,autoPoll:false,now:()=>state.now,
    device:new Proxy(device,{get(target,key){state.calls++;return target[key];}}),
    parse:(bytes,options)=>state.parse(bytes,options)});
  t.after(()=>service.cleanup());
  async function capture(finish=true) {
    const {token}=await service.check({deviceId:'A',scene:'frames',seconds:5});
    const job=await service.start({token,accepted:true});
    state.now+=6100;
    return finish?service.poll(job.id):job;
  }
  const file=(id,ext='.json')=>path.join(root,id+ext);
  const trash=async name=>fs.rename(name,path.join(bin,path.basename(name)));
  return {state,service,capture,file,trash,bin};
}

test('offline reparse preserves the trace and timestamps; a failed retry leaves the previous report intact',async t=>{
  const {state,service,capture,file}=await fixture(t);
  // Exercise the real on-disk parser, not just the capture-time stub.
  state.bytes=Buffer.from('not a trace');
  const broken=await capture();
  const savedBroken=await fs.readFile(file(broken.id),'utf8');
  await assert.rejects(service.reparse(broken.id),{code:'unreadable_trace'});
  assert.equal(await fs.readFile(file(broken.id),'utf8'),savedBroken);
  assert.deepEqual(service.state(),broken);
  state.bytes=sample();
  state.parse=()=>{throw Error('old parser');};
  const old=await capture(),{id}=old,calls=state.calls;
  assert.equal(old.reason,'unreadable_trace');
  const original=await fs.readFile(file(id),'utf8');
  state.parse=parseTrace;
  const result=await service.reparse(id);
  assert.equal(result.status,'completed');
  assert.ok(result.summary.eventCount>0);
  assert.deepEqual(service.state(),result);
  assert.deepEqual(await service.detail({id}),result);
  const {summary,...metadata}=result;
  assert.deepEqual(await service.list(),[metadata,broken]);
  const saved=JSON.parse(await fs.readFile(file(id),'utf8'));
  const expected=JSON.parse(original);
  delete expected.reason;
  assert.deepEqual(saved,{...expected,status:'completed',summary});
  assert.deepEqual(await fs.readFile(file(id,'.pftrace')),sample());
  assert.equal(state.calls,calls);
});

test('cancel keeps both files; confirmed removal only trashes the selected pair',async t=>{
  const {service,capture,trash,bin,file}=await fixture(t);
  const first=await capture(),last=await capture();
  const before=await service.list();
  assert.deepEqual(await service.remove(first.id,hasFile=>{assert.equal(hasFile,true);return false;},trash),{removed:false});
  assert.deepEqual(await fs.readdir(bin),[]);
  assert.deepEqual(await service.list(),before);
  assert.deepEqual(await service.remove(first.id,()=>true,trash),{removed:true});
  assert.deepEqual((await fs.readdir(bin)).sort(),[first.id+'.json',first.id+'.pftrace']);
  assert.deepEqual(await fs.readFile(path.join(bin,first.id+'.pftrace')),sample());
  assert.deepEqual(service.state(),last);
  assert.deepEqual(await service.list(),[before[0]]);
  await fs.rename(file(last.id,'.pftrace'),file(last.id,'.absent'));
  await service.remove(last.id,hasFile=>{assert.equal(hasFile,false);return true;},trash);
  assert.deepEqual((await fs.readdir(bin)).sort(),[first.id+'.json',first.id+'.pftrace',last.id+'.json'].sort());
  assert.deepEqual(await service.list(),[]);
  assert.equal(service.state(),null);
});

test('history rejects path traversal and replacement during confirmation, even at the same size',async t=>{
  const {service,capture,file,trash,bin}=await fixture(t);
  const {id}=await capture();
  await assert.rejects(service.reparse('../'+id),{code:'invalid'});
  await assert.rejects(service.remove('../'+id,assert.fail,trash),{code:'invalid'});
  const changed=sample();changed[0]^=1;
  await assert.rejects(service.remove(id,async()=>{
    await fs.writeFile(file(id,'.pftrace'),changed);
    return true;
  },trash),{code:'changed'});
  await assert.rejects(service.reparse(id),{code:'changed'});
  assert.deepEqual(await fs.readdir(bin),[]);
  assert.equal((await service.list())[0].id,id);
});

test('recording blocks both history edits before prompting or trashing',async t=>{
  const {service,capture}=await fixture(t);
  const {id}=await capture();
  const recording=await capture(false);
  await assert.rejects(service.reparse(id),{code:'busy'});
  await assert.rejects(service.remove(id,assert.fail,assert.fail),{code:'busy'});
  assert.deepEqual(service.state(),recording);
});
