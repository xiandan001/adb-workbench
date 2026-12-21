const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createRunner} = require('../electron/lib/device-exec.cjs');

const limits={timeout:8000,maxBuffer:4096};
function runner(t){
  const service=createRunner();
  t.after(()=>service.shutdown());
  return service;
}

test('the launch slot checks the device again and rejects a stale queued command',async t=>{
  const service=runner(t);
  let generation=1;
  const capture=service.run(process.execPath,['-e','process.stdout.write("old")'],limits,()=>{
    if(generation!==1)throw Object.assign(Error('changed'),{code:'DEVICE_CHANGED'});
  });
  generation++;
  assert.equal((await capture).error.code,'DEVICE_CHANGED');
  const record=await service.run(process.execPath,['-e','process.stdout.write("ok")'],limits);
  assert.equal(record.stdout,'ok');
  assert.ok(!record.error);
});

test('cancelling a waiting command never runs it; other launches are independent',async t=>{
  const service=runner(t);
  const ctrl=new AbortController();
  let checked=false;
  const pending=service.run(process.execPath,['-e','process.exit(1)'],limits,()=>{checked=true;},ctrl.signal);
  ctrl.abort();
  assert.equal((await pending).cancelled,true);
  assert.equal(checked,false);
  const result=await service.run(process.execPath,['-e','process.stderr.write("failed");process.exitCode=8'],limits);
  assert.equal(result.error.code,8);
  assert.equal(result.stderr,'failed');
});

test('an active command can be stopped without losing the next result or silently retrying it',async t=>{
  const service=runner(t), ctrl=new AbortController();
  const pending=service.run(process.execPath,['-e','setInterval(()=>{},500)'],limits,null,ctrl.signal);
  const other=await service.run(process.execPath,['-e','process.stdout.write("ready")'],limits);
  ctrl.abort();
  assert.equal(other.stdout,'ready');
  assert.equal((await pending).error.killed,true);
  const timeout=await service.run(process.execPath,['-e','setInterval(()=>{},500)'],{...limits,timeout:50});
  assert.equal(timeout.error.killed,true);
});

test('shutdown drops requests pending the initial worker handshake',async t=>{
  const service=runner(t);
  const pending=service.run(process.execPath,['-e','process.exit(1)'],limits);
  service.shutdown();
  assert.equal((await pending).error.code,'DEVICE_WORKER_STOPPED');
});
