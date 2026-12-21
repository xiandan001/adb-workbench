const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {packet,field}=require('./helpers/perfetto-sample.cjs');
const {createTraceService}=require('../electron/lib/performance-trace.cjs');

// Each group contributes two alerts and one ordinary frame. The slower
// non-dropped frames dominate the ranked summary, not the chronological index.
function frames(groups) {
  const packets=[];
  for(let i=0;i<groups;i++){
    const start=1000+i*500;
    for(const [time,duration,present] of [[start,25,4],[start+50,48,1],[start+110,8,1]]){
      packets.push(packet(time,76,field(4,Buffer.concat([field(1,time),field(4,11),field(6,present)]))),
        packet(time+duration,76,field(5,field(1,time))));
    }
  }
  return Buffer.concat(packets);
}

async function fixture(t,groups=103,keepImportCache=false) {
  const temp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'trace-pages-'));
  const root=path.join(temp,'library'),source=path.join(temp,'frames.pftrace');
  const service=createTraceService({root,device:{},parse:assert.fail});
  let workers=0;
  const count=()=>workers++;
  t.after(async()=>{
    process.off('worker',count);
    await service.cleanup();
    await fs.rm(temp,{recursive:true,force:true,maxRetries:3});
  });
  await fs.writeFile(source,frames(groups));
  const report=await service.importTrace('frames',()=>source);
  if(!keepImportCache)await service.cleanup(); // Simulate a subsequent session with no cached index.
  process.on('worker',count);
  const id=report.id,raw=path.join(root,id+'.pftrace');
  const page=(page,kind='')=>service.anomalies({id,page,kind});
  const caches=async()=>(await fs.readdir(root)).filter(name=>name.startsWith('.trace-pages-'));
  return {id,report,page,caches,workers:()=>workers,service,root,source,raw};
}

test('import and reparse serve all pages without an extra worker pass',async t=>{
  const {page,id,workers,service}=await fixture(t,103,true);
  assert.equal((await page(3)).events.length,6);
  assert.equal(workers(),0);
  await service.reparse(id);
  assert.equal((await page(2,'frame')).events.length,3);
  assert.equal(workers(),1);
});

test('all and per-kind pages cover every alert once across block boundaries with a single shared index',async t=>{
  const {page,id,report,caches,workers,service}=await fixture(t);
  assert.equal(report.summary.events.length,80);
  assert.deepEqual(report.summary.anomalyCounts,{drop:103,frame:103});
  assert.deepEqual(await caches(),[]);
  const [first,second]=await Promise.all([page(1),page(2)]);
  const last=await page(3);
  assert.deepEqual([first,second,last].map(p=>[p.id,p.digest,p.page,p.total,p.events.length]),[
    [id,report.digest,1,206,100],[id,report.digest,2,206,100],[id,report.digest,3,206,6]
  ]);
  const all=[...first.events,...second.events,...last.events];
  assert.deepEqual(all.map(e=>e.startMs),Array.from({length:206},(_,i)=>1000+500*Math.floor(i/2)+50*(i%2)));
  assert.equal(new Set(all.map(e=>e.offset)).size,206);
  for(const kind of ['drop','frame']){
    const a=await page(1,kind),b=await page(2,kind);
    assert.deepEqual([a.kind,a.total,a.events.length,b.kind,b.total,b.events.length],[kind,103,100,kind,103,3]);
    assert.deepEqual([...a.events,...b.events],all.filter(e=>e.kind===kind));
  }
  assert.deepEqual(await page(1),first);
  assert.equal(workers(),1);
  assert.equal((await caches()).length,1);
  assert.equal(service.progress(),null);
  assert.deepEqual((await service.detail({id})).summary,report.summary);
});

test('second-page details resolve absolute and filtered indices outside the 80-event sample',async t=>{
  const {page,id,service,report}=await fixture(t);
  for(const kind of ['','frame']){
    const expected=(await page(2,kind)).events[0];
    assert.ok(!report.summary.events.some(e=>e.offset===expected.offset));
    const detail=await service.detail({id,anomalyIndex:100,kind});
    assert.deepEqual(detail.focus,expected);
    assert.ok(detail.events.some(e=>e.offset===expected.offset));
    assert.ok(detail.events.some(e=>e.durationMs===8),'context includes nearby normal frames');
  }
});

test('a complete small summary and an empty filter need no worker or temporary index',async t=>{
  const {page,workers,caches,report}=await fixture(t,4);
  const all=await page(1);
  assert.equal(all.total,8);
  assert.deepEqual(all.events,report.summary.events.filter(e=>e.kind==='drop'||e.durationMs>=34));
  const empty=await page(1,'boot');
  assert.equal(empty.total,0);
  assert.deepEqual(empty.events,[]);
  assert.equal(workers(),0);
  assert.deepEqual(await caches(),[]);
});

test('invalid pages, filters, record IDs and anomaly indices never start index work',async t=>{
  const {page,id,service,workers,caches}=await fixture(t);
  for(const p of [-1,0,1.5,'2',NaN,Infinity,Number.MAX_SAFE_INTEGER,4]){
    await assert.rejects(page(p),{code:'invalid'});
  }
  await assert.rejects(page(3,'frame'),{code:'invalid'});
  await assert.rejects(page(2,'io'),{code:'invalid'});
  await assert.rejects(service.anomalies({id:'../'+id,page:1}),{code:'invalid'});
  for(const kind of ['all','../drop','constructor',null,['drop']]){
    await assert.rejects(page(1,kind),{code:'invalid'});
    await assert.rejects(service.detail({id,anomalyIndex:0,kind}),{code:'invalid'});
  }
  for(const anomalyIndex of [-1,0.5,'100',NaN,Infinity,null,206]){
    await assert.rejects(service.detail({id,anomalyIndex,kind:''}),{code:'invalid'});
  }
  await assert.rejects(service.detail({id,anomalyIndex:103,kind:'drop'}),{code:'invalid'});
  assert.equal(workers(),0);
  assert.deepEqual(await caches(),[]);
});

test('a missing or same-size replaced source cannot serve stale pages or indexed details',async t=>{
  const {page,id,service,raw}=await fixture(t);
  await page(1);
  const replaced=await fs.readFile(raw);
  await fs.rename(raw,raw+'.old');
  await assert.rejects(page(2),{code:'missing'});
  replaced[0]^=1;
  await fs.writeFile(raw,replaced);
  await assert.rejects(page(3),{code:'changed'});
  await assert.rejects(service.detail({id,anomalyIndex:100,kind:'frame'}),{code:'changed'});
});

test('failed index build and corrupted cache leave no partial pages and retry rebuilds once',async t=>{
  const {page,raw,source,root,caches,workers}=await fixture(t);
  const replaced=await fs.readFile(raw);
  replaced[0]^=1;
  await fs.writeFile(raw,replaced);
  await assert.rejects(page(1),{code:'changed'});
  assert.deepEqual(await caches(),[]);
  await fs.copyFile(source,raw);
  const second=await page(2);
  const [dir]=await caches();
  await fs.truncate(path.join(root,dir,'all.offsets'),1);
  await assert.rejects(page(2),{code:'changed'});
  assert.deepEqual(await caches(),[]);
  const before=workers();
  assert.deepEqual(await page(2),second);
  assert.equal(workers(),before+1);
});

test('switching reports replaces the cache, and removal discards only the matching index',async t=>{
  const {page,id,source,service,caches}=await fixture(t);
  await page(1);
  const before=await caches();
  const other=await service.importTrace('frames',()=>source);
  await service.anomalies({id:other.id,page:2});
  const after=await caches();
  assert.equal(after.length,1);
  assert.notDeepEqual(after,before);
  const trash=file=>fs.rename(file,file+'.trashed');
  await service.remove(id,()=>true,trash);
  assert.deepEqual(await caches(),after);
  await service.remove(other.id,()=>true,trash);
  assert.deepEqual(await caches(),[]);
  assert.deepEqual(await service.list(),[]);
  assert.deepEqual(await fs.readFile(source),frames(103));
});
