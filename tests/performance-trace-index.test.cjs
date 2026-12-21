const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {sample,packet,field}=require('./helpers/perfetto-sample.cjs');
const {parseTrace}=require('../electron/lib/performance-trace-parser.cjs');
const {runTraceFile}=require('../electron/lib/performance-trace-import.cjs');
const {readIndexPage,INDEX_FILES}=require('../electron/lib/performance-trace-index.cjs');

async function fixture(t,bytes) {
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'trace-pages-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const dir=path.join(root,'index'),source=path.join(root,'source.pftrace');
  await fs.mkdir(dir);
  await fs.writeFile(source,bytes);
  const load=(indexDir=dir)=>runTraceFile({source,indexDir,options:{scene:'frames'}},
    {info:{},abort:new Int32Array(new SharedArrayBuffer(4))});
  return {dir,load};
}

function frame(time,duration,drop) {
  return Buffer.concat([packet(time,76,field(4,Buffer.concat([field(1,time),field(4,7),field(6,drop?4:1)]))),
    packet(time+duration,76,field(5,field(1,time)))]);
}

test('24,577 anomalies stay individually addressable by global or per-kind index, including the final event',async t=>{
  const chunks=[packet(1,2,field(1,Buffer.concat([field(1,7),field(3,'fixture-main')])))];
  const all=[],drops=[],frames=[];
  for(let i=0;i<24577;i++){
    const time=10+i*100,drop=i%16===0;
    all.push(time);
    (drop?drops:frames).push(time);
    chunks.push(frame(time,i===24576?777:50,drop));
    if(i%9===0)chunks.push(frame(time+55,3,false));
  }
  const bytes=Buffer.concat(chunks);
  const {dir,load}=await fixture(t,bytes);
  const start=performance.now();
  const {indexed,summary}=await load();
  const elapsed=performance.now()-start;
  assert.equal(indexed,true);
  assert.equal(summary.events.length,80);
  assert.deepEqual(summary.anomalyCounts,{frame:frames.length,drop:drops.length});
  const files=await fs.readdir(dir);
  assert.ok(files.every(name=>INDEX_FILES.includes(name)));
  const sizes=await Promise.all(files.map(name=>fs.stat(path.join(dir,name))));
  const times=[];
  for(const [kind,expected] of [['',all],['drop',drops],['frame',frames]]) {
    const seen=[];
    for(let at=0;at<expected.length;at+=87){
      const before=performance.now();
      const rows=await readIndexPage(dir,kind,at,87);
      times.push(performance.now()-before);
      assert.ok(rows.every(row=>row.thread==='fixture-main'&&(!kind||row.kind===kind)));
      seen.push(...rows.map(row=>row.startMs));
    }
    assert.deepEqual(seen,expected);
    assert.deepEqual(await readIndexPage(dir,kind,expected.length,1),[]);
  }
  const [focus]=await readIndexPage(dir,'',24576,1);
  assert.equal(focus.durationMs,777);
  assert.ok(parseTrace(bytes,{focus}).events.some(event=>event.offset===focus.offset));
  times.sort((a,b)=>a-b);
  t.diagnostic(JSON.stringify({indexMs:Math.round(elapsed),indexBytes:sizes.reduce((s,item)=>s+item.size,0),
    reads:times.length,p95Ms:times[Math.floor(times.length*.95)]}));
});

test('legacy CRLF traces use only the selected parser and preserve raw offsets and labels',async t=>{
  const legacy=Buffer.from(sample().toString('latin1').replaceAll('\n','\r\n'),'latin1');
  const {load,dir}=await fixture(t,legacy);
  const {indexed,summary}=await load();
  assert.equal(indexed,true);
  assert.equal(summary.recoveredLineEndings,true);
  const events=await readIndexPage(dir,'',0,100);
  assert.equal(events.length,Object.values(summary.anomalyCounts).reduce((a,b)=>a+b,0));
  for(const event of events)assert.deepEqual(event,summary.events.find(row=>row.kind===event.kind));
  const [launch]=await readIndexPage(dir,'launch',0,1);
  assert.match(launch.label,/launching:/);
});

test('unavailable storage never changes a usable summary or clobbers a previous index',async t=>{
  const {load,dir}=await fixture(t,sample());
  const original=await load();
  const snapshot=await readIndexPage(dir,'',0,10);
  for(const target of [dir,path.join(dir,'missing')]){
    const result=await load(target);
    assert.equal(result.indexed,false);
    assert.deepEqual(result.summary,original.summary);
    assert.deepEqual(await readIndexPage(dir,'',0,10),snapshot);
  }
});

test('invalid requests, links, corrupt data and oversized ranges fail before returning a page',async t=>{
  const {load,dir}=await fixture(t,sample());
  await load();
  for(const [kind,offset,limit] of [['../escape',0,1],['all',0,1],['frame',-1,5],['',0,0],['',1.5,2],['',0,101]]){
    await assert.rejects(readIndexPage(dir,kind,offset,limit),{code:'invalid'});
  }
  const pages=path.join(dir,'all.pages'),positions=path.join(dir,'all.offsets');
  await fs.link(pages,pages+'.link');
  await assert.rejects(readIndexPage(dir,'',0,2),{code:'invalid'});
  await fs.unlink(pages+'.link');
  await fs.writeFile(pages,Buffer.alloc(8));
  await assert.rejects(readIndexPage(dir,'',0,2),{code:'invalid'});
  const huge=Buffer.alloc(16);
  huge.writeDoubleLE(2**34,8);
  await fs.writeFile(positions,huge);
  await assert.rejects(readIndexPage(dir,'',0,2),{code:'invalid'});
});
