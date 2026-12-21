const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createReceipt,MAX_TIMELINE_BYTES}=require('../electron/lib/reproduction-receipt.cjs');
const {review,compatible,inspect}=require('../electron/lib/reproduction-insights.cjs');
const {createReproductionService}=require('../electron/lib/reproduction-session.cjs');

test('network and access failures retain their source instead of looking like generic stack traces',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'repro-classify-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const log=path.join(dir,'sample.log');
  await fs.writeFile(log,[
    '12-18 10:11:12.351 1234 3456 W PlayCommon: java.net.UnknownHostException: Unable to resolve host',
    '12-18 10:11:12.352 1234 3456 W PlayCommon: java.net.UnknownHostException: Unable to resolve host',
    '12-18 10:11:12.352 2222 3456 W Other: java.net.UnknownHostException: Unable to resolve host',
    '12-18 10:11:12.353 3333 4455 E Finsky  : com.android.volley.NoConnectionError: unavailable',
    '12-18 10:11:12.354 3333 4455 E Client: java.lang.SecurityException: failed',
    '12-18 10:11:12.355 4444 4444 W Client: java.lang.RuntimeException: other'
  ].join('\n'));
  const {counts,findings,crashes}=await inspect({'device.log':log});
  assert.deepEqual(counts,{dns:3,timeout:1,denied:1,exception:1});
  assert.deepEqual(findings.filter(f=>f.kind==='dns').map(f=>[f.tag,f.pid,f.count]),[['PlayCommon',1234,2],['Other',2222,1]]);
  assert.equal(crashes.length,0);
});

test('beginning of a large log survives summary and comparison; missing samples stay absent',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'wb-insight-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const store={filePath:(id,name)=>path.join(dir,id+name)};
  await fs.writeFile(store.filePath('before','device.log'),['AndroidRuntime: FATAL EXCEPTION: main','Process: com.app','  at com.app.App.main(App.kt:99)','plain log\n'.repeat(40000)].join('\n'));
  await fs.writeFile(store.filePath('before','performance.jsonl'),JSON.stringify({offsetMs:5,snapshot:{cpu:{usage:87.2}}}));
  await fs.writeFile(store.filePath('after','device.log'),'test');
  const selection={logs:true,performance:true};
  const base={deviceId:'A',title:'app crash',durationLimitMs:60000,startedAt:100,endedAt:120,status:'completed',selection};
  const load=async id=>({...base,id,files:id==='after'?[{name:'device.log'}]:[{name:'device.log'},{name:'performance.jsonl'}],retestOf:id==='after'?'before':null});
  const {previous,now}=await review({store,load},'after');
  assert.equal(previous.lines,40003);
  assert.equal(previous.findings[0].line,1);
  assert.match(previous.findings[0].context.at(-1).text,/App.kt:99/);
  assert.equal(previous.metrics.cpu.peak,87.2);
  assert.equal(previous.metrics.cpu.offsetMs,5);
  assert.equal(now.metrics.cpu,undefined);
  assert.equal(now.findings.length,0);
  assert.equal(compatible(base,{...base,deviceId:'B'}),false);
  assert.equal(compatible(base,{...base,durationLimitMs:30000}),false);
  assert.equal(compatible(base,{...base,selection:{logs:true}}),false);
});
test('receipt records preserve fragmented UTF-8; byte budget, not fragment count, marks a real gap',async()=>{
  const blocks=[];
  let bytes=0,tick=11;
  const create=()=>createReceipt({now:()=>55,offset:()=>tick,appendJsonl:async block=>{
    blocks.push(block);return {bytes:bytes+=Buffer.byteLength(block)};
  }});
  const sink=create();
  for(const byte of Buffer.from('调试 · CPU'))sink.write(Buffer.of(byte));
  for(let n=0;n<100;n++)sink.write(Buffer.from('x'));
  assert.equal((await sink.end()).truncated,false);
  assert.equal(blocks.length,1);
  const rows=blocks[0].trimEnd().split('\n').map(JSON.parse);
  assert.equal(rows.map(row=>row.text).join(''),'调试 · CPU'+'x'.repeat(100));
  assert(rows.every(row=>row.sourceTime==='host-receipt'&&row.offsetMs===11));
  bytes=0;
  const overloaded=create();
  // The cap applies to serialized index rows, not the separately saved raw bytes.
  const item=Buffer.alloc(400,65);
  for(let i=0;i<22000;i++){tick+=100;overloaded.write(item);}
  overloaded.write(Buffer.from('not after gap'));
  assert.equal((await overloaded.end()).truncated,true);
  assert.ok(bytes<=MAX_TIMELINE_BYTES&&bytes>MAX_TIMELINE_BYTES-32768);
  assert.ok(!blocks.at(-1).includes('not after gap'));
});

test('burst capture drains all JSONL batches and stamps the final exception at receipt, not at flush',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'wb-burst-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const tail='01-01 11:22:33.123 E Tag: java.lang.RuntimeException: last';
  const data=Buffer.from(('x'.repeat(164)+'\n').repeat(3231)+tail.padStart(292,' '));
  assert.equal(data.length,533407);
  let tick=0;
  const service=createReproductionService({
    directory:path.join(root,'sessions'),monotonic:()=>tick,now:()=>99999-tick,
    verifyDevice:async()=>{},sourceSnapshots:async()=>({cursors:{},items:[]}),
    startLog:async({videoPath,onChunk})=>{
      await fs.writeFile(videoPath.replace(/\.mp4$/,'.log'),data);
      for(let at=0;at<data.length;at+=4096){
        tick+=90;onChunk(data.subarray(at,at+4096));
      }
      tick=13000;
      return {info:()=>({bytes:data.length}),stop:async()=>({bytes:data.length})};
    }
  });
  const started=await service.start({deviceId:'fixture',title:'burst',selection:{logs:true},durationMs:60000});
  assert.equal(started.ok,true);
  const id=started.session.id;
  const {session}=await service.stop({id});
  assert.equal(session.status,'completed');
  const paths={};
  for(const file of session.files){
    paths[file.name]=await service.store.filePath(id,file.name,true);
    assert.equal((await fs.stat(paths[file.name])).size,file.bytes);
  }
  const result=await inspect(paths);
  assert.deepEqual(result.incomplete,[]);
  assert.equal(result.lines,3232);
  assert.equal(result.findings[0].line,3232);
  assert.equal(result.findings[0].offsetMs,Math.ceil(data.length/4096)*90);
});

test('disk failure stops at the last saved batch and warns even if more data was queued',async()=>{
  let calls=0,bytes,tick=0;
  const sink=createReceipt({now:()=>100,offset:()=>tick,appendJsonl:async block=>{
    if(++calls===2)throw Error('disk failure');
    return {bytes:bytes=Buffer.byteLength(block)};
  }});
  for(let i=0;i<1000;i++){tick+=100;sink.write(Buffer.alloc(600,65));}
  const info=await sink.end();
  assert.deepEqual(info,{bytes,truncated:true});
  assert.equal(calls,2);
});

test('fragmented lines, blank lines and the reconnect boundary keep the correct physical line and clock',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'wb-gap-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const log=path.join(dir,'device.log'),receipt=path.join(dir,'device-timeline.jsonl');
  const paths={'device.log':log,'device-timeline.jsonl':receipt};
  const rows=['\r\nFATAL EXC','EPTION: main','\n--- DEVICE CONNECTION GAP ---\n',
    'java.lang.NewException: after\r\n\n','Permission Denial: end'].map((text,i)=>({
    text,sourceTime:'host-receipt',offsetMs:[0,125,5000,5200,5400][i],seq:i
  }));
  await fs.writeFile(log,rows.map(row=>row.text).join(''));
  const write=values=>fs.writeFile(receipt,values.map(row=>JSON.stringify(row)).join('\n'));
  const byLine=result=>result.findings.toSorted((a,b)=>a.line-b.line);
  await write(rows);
  const valid=await inspect(paths);
  assert.equal(valid.lines,6);
  assert.deepEqual(byLine(valid).map(r=>[r.line,r.offsetMs]),[[2,125],[4,5200],[6,5400]]);
  assert.equal(valid.crashes[0].cause,'');
  assert.deepEqual(byLine(valid)[1].context,[]);
  for(const damaged of [null,{...rows[2],seq:3},{...rows[2],text:'\nother\n'},
    {...rows[2],sourceTime:'device-clock'},{...rows[2],offsetMs:-1}]){
    await write([rows[0],rows[1],damaged,rows[3],rows[4]]);
    const result=await inspect(paths);
    assert.deepEqual(result.incomplete,['device-timeline.jsonl']);
    assert.deepEqual(byLine(result).slice(1).map(row=>row.offsetMs),[null,null]);
  }
  await write(rows.slice(0,4));
  assert.deepEqual(byLine(await inspect(paths)).map(row=>row.offsetMs),[125,5200,null]);
});

test('fatal grouping follows the same PID and differentiates another crash in the same process',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'wb-crash-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const log=path.join(dir,'device.log');
  const payload=['FATAL EXCEPTION: main','Process: com.example, PID: 130',
    'java.lang.RuntimeException: wrapper','Caused by: java.lang.IllegalStateException: failure',
    'at com.example.Page.bind(Page.kt:91)'].map(line=>'130 130 E AndroidRuntime: '+line);
  payload.splice(4,0,'331 331 E AndroidRuntime: Caused by: java.lang.OtherException');
  const raw=payload.join('\n')+'\n';
  await fs.writeFile(log,raw+raw+raw.replace('Page.kt:91','Page.kt:50'));
  const receipt=path.join(dir,'device-timeline.jsonl');
  await fs.writeFile(receipt,JSON.stringify({offsetMs:600,text:raw,sourceTime:'host-receipt'}));
  const data=await require('../electron/lib/reproduction-insights.cjs').inspect({'device.log':log,'device-timeline.jsonl':receipt});
  assert.equal(data.crashes.length,2);
  assert.equal(data.crashes[0].count,2);
  assert.equal(data.crashes[0].cause,'java.lang.IllegalStateException');
  assert.equal(data.crashes[0].ms,600);
  assert.equal(data.crashes[0].frame,'com.example.Page.bind(Page.kt:91)');
  assert.equal(data.crashes[1].ms,null);
});
