const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {sample,packet,field}=require('./helpers/perfetto-sample.cjs');
const {parseTrace}=require('../electron/lib/performance-trace-parser.cjs');
const {createTraceService}=require('../electron/lib/performance-trace.cjs');

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'trace-upgrade-'));
  const service=createTraceService({root,device:{},parse:assert.fail});
  const started=Promise.withResolvers();
  let workers=0;
  const count=()=>{workers++;started.resolve();};
  process.on('worker',count);
  t.after(async()=>{
    process.off('worker',count);
    service.cleanup();
    await fs.rm(root,{recursive:true,force:true});
  });
  async function save({bytes=sample(),failed=false,current=false}={}) {
    const id=randomUUID(),file=path.join(root,id+'.json'),raw=path.join(root,id+'.pftrace');
    const metadata={id,schemaVersion:1,scene:'frames',deviceId:'A',status:'completed',
      startedAt:1710493222000,seconds:10,config:'saved config',endedAt:1710493232000,
      bytes:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')};
    if(failed)Object.assign(metadata,{status:'unverified',reason:'unreadable_trace'});
    else {
      metadata.summary=parseTrace(bytes,{scene:'frames'});
      if(!current)delete metadata.summary.anomalyCounts;
    }
    const json=JSON.stringify(metadata);
    await fs.writeFile(file,json);
    await fs.writeFile(raw,bytes);
    return {id,file,raw,json,metadata};
  }
  return {service,save,workers:()=>workers,started:started.promise};
}

test('opening a legacy history upgrades it once, preserving metadata and using no foreground progress slot',async t=>{
  const {service,save,workers,started}=await fixture(t);
  const {id,file,raw,metadata}=await save();
  const other=await save();
  await service.list();
  assert.equal(workers(),0);
  const pending=service.upgrade(id);
  await Promise.race([started,pending]);
  assert.equal(service.progress(),null);
  const second=service.upgrade(id);
  const [updated,again]=await Promise.all([pending,second]);
  assert.deepEqual(updated,again);
  assert.equal(workers(),1);
  const summary=parseTrace(sample(),{scene:'frames'});
  assert.deepEqual(updated.summary,summary);
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),{...metadata,summary});
  assert.deepEqual(await fs.readFile(raw),sample());
  assert.equal(await fs.readFile(other.file,'utf8'),other.json);
  await fs.rename(raw,raw+'.away');
  assert.deepEqual(await service.upgrade(id),updated);
  assert.equal(workers(),1);
});

test('empty anomaly counts are already current and never trigger a worker',async t=>{
  const {service,save,workers}=await fixture(t);
  const bytes=Buffer.concat([packet(1,76,field(4,Buffer.concat([field(1,1),field(4,11),field(6,1)]))),
    packet(12,76,field(5,field(1,1)))]);
  const {id,raw}=await save({current:true,bytes});
  await fs.rename(raw,raw+'.away');
  const result=await service.upgrade(id);
  assert.deepEqual(result.summary.anomalyCounts,{});
  assert.equal(workers(),0);
});

test('readable traces with too few samples are upgraded once and remain unverified',async t=>{
  const {service,save,workers}=await fixture(t);
  const single=packet(1,9,field(1,Buffer.concat([field(1,11),field(3,128)])));
  const {id}=await save({bytes:single});
  const upgraded=await service.upgrade(id);
  assert.equal(upgraded.status,'unverified');
  assert.equal(upgraded.reason,'no_events');
  assert.deepEqual(upgraded.summary.anomalyCounts,{});
  assert.deepEqual(await service.upgrade(id),upgraded);
  assert.equal(workers(),1);
});

test('legacy parser failures without a summary are retried from verified offline evidence',async t=>{
  const {service,save}=await fixture(t);
  const {id,file}=await save({failed:true});
  const result=await service.upgrade(id);
  assert.equal(result.status,'completed');
  assert.equal(result.summary.anomalyCounts.drop,1);
  assert.equal(JSON.parse(await fs.readFile(file,'utf8')).reason,undefined);
  assert.deepEqual(await service.detail({id}),result);
});

test('missing, replaced and unreadable traces cannot overwrite the original report',async t=>{
  const {service,save}=await fixture(t);
  const missing=await save(),changed=await save(),broken=await save({bytes:Buffer.from('invalid'),failed:true});
  await fs.rename(missing.raw,missing.raw+'.away');
  const bytes=sample();bytes[0]^=1;
  await fs.writeFile(changed.raw,bytes);
  for(const [entry,code] of [[missing,'missing'],[changed,'changed'],[broken,'unreadable_trace']]){
    await assert.rejects(service.upgrade(entry.id),{code});
    assert.equal(await fs.readFile(entry.file,'utf8'),entry.json);
  }
});

test('a foreground import takes priority over an in-flight upgrade and leaves it retryable',async t=>{
  const {service,save,started}=await fixture(t);
  const {id,file,json,raw}=await save();
  const pending=service.upgrade(id);
  await Promise.race([started,pending]);
  const imported=await service.importTrace('frames',()=>raw);
  assert.deepEqual(await pending,{cancelled:true});
  assert.equal(await fs.readFile(file,'utf8'),json);
  assert.notEqual(imported.id,id);
  assert.equal(imported.status,'completed');
  assert.equal((await service.upgrade(id)).summary.anomalyCounts.drop,1);
  assert.equal(service.state().id,imported.id);
});

test('rapid switches let only the latest upgrade publish, without queuing work for skipped history',async t=>{
  const {service,save,started,workers}=await fixture(t);
  const first=await save(),skipped=await save(),last=await save();
  const pending=service.upgrade(first.id);
  await Promise.race([started,pending]);
  const [a,b,c]=await Promise.all([pending,service.upgrade(skipped.id),service.upgrade(last.id)]);
  assert.deepEqual(a,{cancelled:true});
  assert.deepEqual(b,{cancelled:true});
  assert.equal(c.id,last.id);
  assert.equal(c.summary.anomalyCounts.drop,1);
  assert.equal(workers(),2);
  for(const old of [first,skipped])assert.equal(await fs.readFile(old.file,'utf8'),old.json);
});

test('a click from the legacy ordering opens the intended event even after the upgrade reorders it',async t=>{
  const {service,save}=await fixture(t);
  const {id,file,metadata}=await save();
  const events=metadata.summary.events;
  const event=events.findIndex(row=>row.kind==='drop');
  const other=events.findIndex(row=>row.kind==='launch');
  [events[event],events[other]]=[events[other],events[event]];
  await fs.writeFile(file,JSON.stringify(metadata));
  const {kind,offset,startMs,pid}=events[other];
  const anchor={kind,offset,startMs,pid};
  const current=await service.upgrade(id);
  assert.notEqual(current.summary.events[other].kind,kind);
  const detail=await service.detail({id,event:other,anchor});
  assert.ok(detail.events.some(row=>row.kind===kind&&row.offset===offset));
  await assert.rejects(service.detail({id,event:other,anchor:{...anchor,pid:0}}),{code:'changed'});
});
