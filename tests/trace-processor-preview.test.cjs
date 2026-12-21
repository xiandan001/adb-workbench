const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {gzipSync}=require('node:zlib');
const {field}=require('./helpers/perfetto-sample.cjs');
const {createTraceService}=require('../electron/lib/performance-trace.cjs');
const {parseTrace}=require('../electron/lib/performance-trace-parser.cjs');

const native=process.platform==='win32'&&require('node:fs').existsSync('build/perfetto/trace_processor_shell.exe');
function trace(){
  const packet=(time,key,...body)=>field(1,Buffer.concat([
    field(10,4),field(8,time*1e6),field(58,6),field(13,1),field(key,Buffer.concat(body))
  ]));
  return Buffer.concat([
    packet(5,60,field(1,123),field(2,'work')),
    packet(10,11,field(9,1),field(11,123),field(23,'OpenPage')),
    packet(100,11,field(9,2),field(11,123)),
  ]);
}

test('fallback eligibility requires an intact packet stream, not a valid prefix and corrupt tail',()=>{
  assert.throws(()=>parseTrace(trace()),{nativeCandidate:true});
  assert.throws(()=>parseTrace(Buffer.concat([trace(),Buffer.from([10,20,1])])),{nativeCandidate:false});
  assert.throws(()=>parseTrace(Buffer.alloc(32)),/unreadable_trace/);
});

test('official-only perfetto data: import, gzip, reparse and upgrade work without inventing preview events',
  {skip:!native},async t=>{
    const dir=await fs.mkdtemp(path.join(await fs.realpath(require('node:os').tmpdir()),'trace-native-preview-'));
    const root=path.join(dir,'library'),file=path.join(dir,'sample.trace.gz');
    const service=createTraceService({root,parse:parseTrace});
    t.after(async()=>{await service.cleanup();await fs.rm(dir,{recursive:true,force:true});});
    const raw=trace(),packed=gzipSync(raw);
    await fs.writeFile(file,packed);
    const report=await service.importTrace('ui',()=>file);
    assert.equal(report.status,'completed');
    assert.equal(report.summary.nativeOnly,true);
    assert.deepEqual(report.summary.events,[]);
    assert.equal(report.summary.eventCount,0);
    assert.equal(report.summary.endMs,100);
    assert.deepEqual(await fs.readFile(await service.reveal(report.id)),raw);
    assert.deepEqual((await service.reparse(report.id)).summary,report.summary);
    const json=path.join(root,report.id+'.json');
    const saved=JSON.parse(await fs.readFile(json,'utf8'));
    delete saved.summary.nativeOnly;
    await fs.writeFile(json,JSON.stringify({...saved,status:'unverified',reason:'no_events'}));
    const updated=await service.upgrade(report.id);
    assert.equal(updated.status,'completed');
    assert.equal(updated.reason,undefined);
    assert.equal(updated.summary.nativeOnly,true);
    assert.deepEqual(await fs.readFile(file),packed);
    const invalid=path.join(dir,'metadata.trace');
    await fs.writeFile(invalid,field(1,field(8,10)));
    await assert.rejects(service.importTrace('ui',()=>invalid),{code:'import_invalid'});
    assert.equal((await service.list()).length,1);
  });
