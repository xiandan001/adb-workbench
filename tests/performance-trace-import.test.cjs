const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {gzipSync}=require('node:zlib');
const {sample,packet}=require('./helpers/perfetto-sample.cjs');
const {createTraceService}=require('../electron/lib/performance-trace.cjs');
const {parseTrace}=require('../electron/lib/performance-trace-parser.cjs');

async function fixture(t) {
  const temp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'perfetto-import-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const root=path.join(temp,'library'), file=name=>path.join(temp,name);
  const offline=()=>createTraceService({root,parse:parseTrace,now:()=>1700000000000,
    device:new Proxy({},{get(){assert.fail('offline imports never access a device');}})});
  return {root,temp,file,service:offline(),offline};
}

test('offline import works independently of the source, including gzip, reimport and trash',async t=>{
  const {root,file,service,offline}=await fixture(t);
  const source=file('车机.trace.gz'),raw=sample(),packed=gzipSync(raw);
  await fs.writeFile(source,packed);
  const result=await service.importTrace('frames',()=>source);
  assert.equal(result.source,'import');
  assert.equal(result.fileName,'车机.trace.gz');
  assert.equal(result.startedAt,1700000000000);
  assert.equal(result.deviceId,'');
  assert.equal(result.seconds,null);
  assert.equal(result.status,'completed');
  assert.equal(result.bytes,raw.length);
  assert.ok(result.summary.events.some(row=>row.kind==='drop'));
  assert.deepEqual(service.state(),result);
  assert.equal(JSON.parse(await fs.readFile(path.join(root,result.id+'.json'),'utf8')).source,'import');
  const first=await service.reveal(result.id);
  assert.equal(path.dirname(first),root);
  assert.deepEqual(await fs.readFile(first),raw);
  const other=await service.importTrace('frames',()=>first);
  const second=await service.reveal(other.id);
  assert.notEqual(first,second);
  await service.remove(other.id,(exists,imported)=>exists&&imported,p=>fs.rename(p,p+'.trashed'));
  assert.deepEqual(await fs.readFile(first),raw);
  const saved=offline();
  assert.equal((await saved.list())[0].fileName,result.fileName);
  const focus=await saved.detail({id:result.id,event:0});
  assert.ok(focus.events.some(row=>row.offset===result.summary.events[0].offset));
  assert.deepEqual(await saved.reparse(result.id),result);
  await saved.remove(result.id,()=>true,p=>fs.rename(p,p+'.trashed'));
  assert.deepEqual(await saved.list(),[]);
  assert.deepEqual(await fs.readFile(source),packed);
});

test('large streaming import can be cancelled, restarted, focused, verified and reparsed without truncating the tail',async t=>{
  const {root,file,service,offline}=await fixture(t);
  const {pipeline}=require('node:stream/promises');
  const source=file('large.trace.gz');
  const block=packet(0,106,Buffer.alloc(256*1024));
  const payload=sample();
  async function* chunks(){
    for(let i=0;i<132;i++)yield block;
    yield payload;
  }
  await pipeline(chunks(),require('node:zlib').createGzip(),require('node:fs').createWriteStream(source));
  const pending=service.importTrace('frames',()=>source);
  for(let i=0;i<2000&&!service.progress();i++)await new Promise(resolve=>setTimeout(resolve,1));
  const progress=service.progress();
  assert.ok(progress?.cancelable);
  assert.equal(progress.operation,'import');
  assert.equal(JSON.stringify(progress).includes('large.trace'),false);
  assert.equal(service.cancel('not-this-task').cancelled,false);
  assert.equal(service.cancel(progress.id).cancelled,true);
  assert.deepEqual(await pending,{cancelled:true});
  assert.equal(service.progress(),null);
  assert.deepEqual(await fs.readdir(root),[]);
  const job=await service.importTrace('frames',()=>source);
  assert.equal(job.bytes,block.length*132+payload.length);
  assert.ok(job.bytes>32*1024*1024);
  const saved=offline();
  const focus=job.summary.events[0];
  assert.ok(focus.offset>32*1024*1024);
  assert.ok((await saved.detail({id:job.id,event:0})).events.some(event=>event.offset===focus.offset));
  assert.deepEqual((await saved.reparse(job.id)).summary,job.summary);
  assert.equal((await fs.stat(await saved.reveal(job.id))).size,job.bytes);
  assert.equal(service.cancel(progress.id).cancelled,false);
});

test('empty, unrelated, malformed or linked files never generate a report',async t=>{
  const {root,file,service}=await fixture(t);
  const max=32*1024*1024;
  await fs.writeFile(file('wrong.trace'),'Not a trace');
  await fs.writeFile(file('broken.gz'),'Not a gzip');
  await fs.writeFile(file('unsupported.png'),sample());
  await fs.writeFile(file('empty.pftrace'),'');
  await fs.mkdir(file('folder.perfetto'));
  await fs.writeFile(file('over.pftrace'),'');
  await fs.truncate(file('over.pftrace'),max+1);
  await fs.writeFile(file('over.gz'),gzipSync(Buffer.alloc(max+1)));
  await fs.writeFile(file('target.pftrace'),sample());
  await fs.link(file('target.pftrace'),file('link.trace'));
  for(const name of ['wrong.trace','broken.gz','unsupported.png','empty.pftrace','folder.perfetto','link.trace']){
    await assert.rejects(service.importTrace('ui',()=>file(name)),{code:'import_invalid'});
  }
  // Zero-filled files still fail format validation, not a size gate.
  for(const name of ['over.pftrace','over.gz']){
    await assert.rejects(service.importTrace('ui',()=>file(name)),{code:'import_invalid'});
  }
  await assert.rejects(service.importTrace('ui',()=>file('missing.trace')),{code:'import_failed'});
  await assert.rejects(service.importTrace('invalid',assert.fail),{code:'invalid'});
  assert.equal(service.state(),null);
  assert.deepEqual(await service.list(),[]);
  assert.deepEqual(await fs.readdir(root),[]);
});

test('the main window selects files; cancellation, reentrancy and stale windows cannot import',async t=>{
  const {file,temp}=await fixture(t);
  const source=file('sample.perfetto-trace');
  await fs.writeFile(source,sample());
  const filename=require.resolve('../electron/lib/performance-trace-ipc.cjs');
  const native=require('node:module').createRequire(filename),module={exports:{}};
  const frame={},win={webContents:{mainFrame:frame},isDestroyed:()=>false};
  const event={sender:win.webContents,senderFrame:frame};
  let prompt=Promise.withResolvers(),opens=0;
  const dialog={showOpenDialog(owner,options){
    assert.equal(owner,win);opens++;
    assert.ok(options.filters[0].extensions.includes('perfetto-trace'));
    return prompt.promise;
  }};
  require('node:vm').runInNewContext(await fs.readFile(filename,'utf8'),{
    module,require:key=>key==='electron'?{dialog}:native(key),setTimeout,clearTimeout
  });
  const ipc=module.exports.createTraceIpc({ctx:{getMainWindow:()=>win},app:{getPath:()=>temp},
    runAdb:assert.fail,resolveDeviceRef:assert.fail,workerPath:()=>require.resolve('../electron/lib/performance-worker.cjs')});
  t.after(()=>ipc.cleanup());
  const input={action:'import',scene:'frames'};
  assert.equal((await ipc.handle({...event,senderFrame:{}},input)).code,'invalid');
  for(const extra of [{path:source},{bytes:sample()}])assert.equal((await ipc.handle(event,{...input,...extra})).code,'invalid');
  assert.equal(opens,0);
  const pending=ipc.handle(event,input);
  assert.equal((await ipc.handle(event,input)).code,'busy');
  assert.equal(opens,1);
  prompt.resolve({canceled:true});
  assert.equal((await pending).result.cancelled,true);
  prompt=Promise.withResolvers();
  const stale=ipc.handle(event,input);
  win.webContents.mainFrame={};
  prompt.resolve({canceled:false,filePaths:[source]});
  assert.equal((await stale).code,'changed');
  win.webContents.mainFrame=frame;
  assert.equal((await ipc.handle(event,{action:'list'})).result.length,0);
  const loaded=await ipc.handle(event,input);
  assert.equal(loaded.ok,true);
  assert.equal(loaded.result.fileName,'sample.perfetto-trace');
  assert.ok(loaded.result.summary.eventCount>0);
  assert.ok(!JSON.stringify(loaded).includes('perfetto-import-'));
});
