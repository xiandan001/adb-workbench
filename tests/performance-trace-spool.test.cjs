'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto');
const {createAnomalyEvidence}=require('../electron/lib/performance-trace-ai.cjs');
const {readParts,verifySpool,discardSpool}=require('../electron/lib/performance-trace-spool.cjs');
const {runTraceFile}=require('../electron/lib/performance-trace-import.cjs');
const {field,packet}=require('./helpers/perfetto-sample.cjs');

async function fixture(t) {
  const base=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(base,'perfetto-spool-'));
  const dir=await fs.mkdtemp(path.join(root,'evidence-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  return {root,dir};
}

function build(dir,total=50000) {
  const evidence=createAnomalyEvidence({total,counts:{frame:total-1,drop:1},startMs:500,spoolDir:dir});
  for(let n=1;n<=total;n++){
    const dropped=n===total;
    evidence.add({kind:dropped?'drop':'frame',startMs:500+n*100,durationMs:dropped?777:48,
      pid:18,offset:10000+n*100,label:'PRIVATE',thread:'SECRET'});
  }
  return evidence.finish({clock:'device-boot',endMs:500+total*100+777,eventCount:total});
}

test('a >20 MiB stream retains every ordinal past 64 requests with a bounded preview',async t=>{
  const {dir}=await fixture(t),total=600000;
  const {text,spool}=build(dir,total);
  const [header,...lines]=text.split('\n');
  assert.equal(JSON.parse(header).scope,'perfetto-batches');
  assert.equal(JSON.parse(header).included,total);
  assert.ok(spool.parts>64&&spool.bytes>20*1024*1024);
  assert.equal(lines.length,spool.parts);
  assert.ok(lines.length<=1999);
  assert.doesNotMatch(text,/PRIVATE|SECRET/);
  await verifySpool(dir,spool);
  let bytes=0,parts=0,seen=0;
  for await(const part of readParts(dir,spool)){
    assert.equal(part.index,parts++);
    assert.equal(part.start,seen+1);
    assert.ok(Buffer.byteLength(part.text)<=350*1024);
    assert.ok(lines[part.index].includes('A'+part.start+'..A'+part.end+' '));
    bytes+=Buffer.byteLength(part.text);
    for(const row of part.text.split(';')){
      const n=++seen;
      assert.equal(row,'A'+n+(n===total?',drop,':',frame,')+(n*100)+(n===total?',777,18,':',48,18,')+
        (10000+n*100)+(n===total?',drop':',frame'));
    }
    assert.equal(part.end,seen);
  }
  assert.equal(bytes,spool.bytes);
  assert.equal(seen,total);
  assert.equal(parts,spool.parts);
  t.diagnostic(JSON.stringify({bytes,parts,seen,previewBytes:Buffer.byteLength(text)}));
});

test('tampering after verification is rejected before exposing an altered part; cancellation closes the stream',async t=>{
  const {dir}=await fixture(t);
  const {spool}=build(dir);
  const controller=new AbortController();
  const first=readParts(dir,spool,{signal:controller.signal});
  assert.equal((await first.next()).value.start,1);
  controller.abort();
  await assert.rejects(first.next(),{code:'cancelled'});
  await assert.rejects(verifySpool(dir,{...spool,total:spool.total-1}),{code:'changed'});
  await verifySpool(dir,spool);
  const data=await fs.open(path.join(dir,'events.bin'),'r+');
  try{await data.write(Buffer.from('X'),0,1,0);}finally{await data.close();}
  await assert.rejects(readParts(dir,spool).next(),{code:'changed'});
  await fs.truncate(path.join(dir,'events.idx'),10);
  await assert.rejects(verifySpool(dir,spool),{code:'changed'});
  await fs.writeFile(path.join(dir,'untouched'),'ok');
  await discardSpool(dir);
  assert.deepEqual(await fs.readdir(dir),['untouched']);
});

test('cold worker parsing and cached indexing produce identical spools and remove rejected staging files',async t=>{
  const {root,dir}=await fixture(t),source=path.join(root,'test.pftrace');
  const pair=Buffer.concat([
    packet(50,76,field(4,Buffer.concat([field(1,1),field(4,11),field(6,1)]))),
    packet(98,76,field(5,field(1,1))),
  ]);
  const total=60000,bytes=Buffer.alloc(total*pair.length,pair);
  await fs.writeFile(source,bytes);
  const work=()=>({info:{},abort:new Int32Array(new SharedArrayBuffer(4))});
  const options={scene:'frames'};
  const expected={bytes:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')};
  const indexDir=await fs.mkdtemp(path.join(root,'index-'));
  const indexed=await runTraceFile({source,options,expected,indexDir},work());
  assert.equal(indexed.indexed,true);
  const ai={total,startMs:50,counts:{frame:total},spoolDir:dir};
  const cold=await runTraceFile({source,options,expected,ai},work());
  assert.ok(cold.spool.parts>1);
  const warmDir=await fs.mkdtemp(path.join(root,'warm-'));
  const warm=await runTraceFile({source,expected,ai:{...ai,dir:indexDir,spoolDir:warmDir,summary:indexed.summary}},work());
  assert.deepEqual(warm,cold);
  await verifySpool(warmDir,warm.spool);
  const rejected=await fs.mkdtemp(path.join(root,'failed-'));
  await assert.rejects(runTraceFile({source,options,expected:{...expected,digest:'0'.repeat(64)},
    ai:{...ai,spoolDir:rejected}},work()),{code:'changed'});
  await assert.rejects(fs.stat(rejected),{code:'ENOENT'});
});
