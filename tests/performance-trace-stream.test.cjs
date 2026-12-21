const test=require('node:test'),assert=require('node:assert/strict');
const {field,packet,sample}=require('./helpers/perfetto-sample.cjs');
const {createTraceParser,parseTrace}=require('../electron/lib/performance-trace-parser.cjs');

const start=(time,cookie)=>packet(time,76,field(4,Buffer.concat([field(1,cookie),field(4,11),field(6,4)])));
const end=(time,cookie)=>packet(time,76,field(5,field(1,cookie)));
const expand=bytes=>Buffer.from(bytes.toString('latin1').replaceAll('\n','\r\n'),'latin1');
function stream(bytes,step) {
  const parser=createTraceParser();
  for(let at=0;at<bytes.length;at+=step)parser.write(bytes.subarray(at,at+step));
  return parser.finish();
}

test('reject invalid leading wire data during write; still allow valid CRLF and late truncation',()=>{
  const parser=createTraceParser();
  assert.throws(()=>parser.write(Buffer.alloc(64)),/unreadable_trace/);
  assert.equal(stream(expand(sample()),1).recoveredLineEndings,true);
  const broken=Buffer.concat([sample(),Buffer.alloc(4)]);
  assert.ok(stream(broken,1).clipped);
});

test('repeated and out-of-order frame cookies still pair within a stream',()=>{
  const bytes=Buffer.concat([end(12,4),start(10,4),start(10,4),end(12,4)]);
  const result=stream(bytes,5);
  assert.deepEqual(result.events.map(item=>item.durationMs),[2,2]);
  assert.equal(result.eventCount,2);
});

test('arbitrary chunk boundaries preserve varints, offsets, timeline pairs and CRLF repair',()=>{
  const raw=Buffer.concat([packet(1,106,Buffer.alloc(300)),sample(),sample()]);
  const legacy=expand(raw);
  for(const bytes of [raw,legacy,Buffer.concat([expand(sample()),Buffer.from([0xff,0,7]),legacy])]) {
    const summary=parseTrace(bytes);
    for(const step of [1,2,3,5,37,128,509])assert.deepEqual(stream(bytes,step),summary);
  }
  assert.throws(()=>stream(Buffer.concat([legacy,sample()]),1),/unreadable_trace/);
  assert.throws(()=>createTraceParser().finish(),/invalid_trace/);
  assert.throws(()=>createTraceParser({scene:'missing'}),/invalid_trace/);
});

test('an oversized packet does not allocate its claimed length, bridge a gap or hide subsequent events',()=>{
  const size=64*1024*1024;
  const header=Buffer.from([10,128,128,128,32]);
  const parser=createTraceParser();
  const prefix=Buffer.concat([start(1,1),end(3,1),start(4,2),header]);
  parser.write(prefix);
  const block=Buffer.alloc(128*1024);
  for(let offset=0;offset<size;offset+=block.length)parser.write(block);
  const tail=end(60,2);
  parser.write(Buffer.concat([tail,start(100,3),end(150,3)]));
  const summary=parser.finish();
  assert.equal(summary.limited,true);
  assert.equal(summary.clipped,false);
  assert.equal(summary.eventCount,2);
  assert.equal(summary.events[0].offset,prefix.length+size+tail.length);
  assert.deepEqual(summary.events.map(event=>event.durationMs),[50,2]);
  const incomplete=Buffer.concat([sample(),header,block]);
  assert.ok(stream(incomplete,4037).clipped);
});

test('stream scans beyond 32 MiB and 150k frame boundaries, retaining and locating a slow final frame',t=>{
  const parser=createTraceParser({scene:'frames'});
  const focusParser=createTraceParser({scene:'frames',focus:{offset:-1,kind:'drop',startMs:200000,endMs:201200}});
  const block=packet(1,106,Buffer.alloc(63*1024));
  let length=0;
  const write=chunk=>{ length+=chunk.length;parser.write(chunk);focusParser.write(chunk); };
  const then=performance.now();
  for(let i=0;i<540;i++)write(block);
  const before=length;
  for(let i=0;i<80000;i++){
    write(start(2*i+1,i));
    write(end(2*i+2,i));
  }
  const finalOffset=length;
  write(start(200000,80000));write(end(201200,80000));
  const result=parser.finish(),focus=focusParser.finish();
  assert.ok(before>32*1024*1024);
  assert.equal(result.eventCount,80001);
  assert.equal(result.events.length,80);
  assert.ok(result.limited&&!result.clipped);
  assert.equal(result.events[0].durationMs,1200);
  assert.equal(result.events[0].offset,finalOffset);
  assert.deepEqual(result.stats,[{kind:'drop',count:80001,peakMs:1200,offset:finalOffset}]);
  assert.deepEqual(focus.stats,[{kind:'drop',count:1,peakMs:1200,offset:finalOffset}]);
  assert.deepEqual(focus.events,[result.events[0]]);
  t.diagnostic(JSON.stringify({bytes:length,events:result.eventCount,ms:Math.round(performance.now()-then)}));
});

test('signed RSS peak and I/O burst span use the source offset even when detail ordering differs',()=>{
  const rss=(time,pid,kb)=>packet(time,9,field(1,Buffer.concat([field(1,pid),field(3,kb)])));
  const io=time=>packet(time,1,field(2,Buffer.concat([field(1,time*1e6),field(2,11),field(45,field(4,4096))])));
  const prefix=Buffer.concat([rss(1,11,1),rss(2,11,120)]);
  const memory=Buffer.concat([rss(3,12,900),rss(4,12,200)]);
  const dense=Buffer.concat([io(101),io(105),io(108)]);
  const sparse=Buffer.concat([io(2010),io(2500)]);
  const bytes=Buffer.concat([prefix,memory,dense,sparse]);
  const result=stream(bytes,3);
  assert.equal(result.eventCount,4);
  assert.deepEqual(result.stats.find(row=>row.kind==='memory'),{
    kind:'memory',count:2,peakDeltaKiB:-700,offset:prefix.length
  });
  assert.deepEqual(result.stats.find(row=>row.kind==='io'),{
    kind:'io',count:2,peakMs:490,offset:bytes.length-sparse.length
  });
  assert.equal(result.events.find(row=>row.kind==='io').count,3);
  assert.equal(result.stats.reduce((sum,row)=>sum+row.count,0),result.eventCount);
});
