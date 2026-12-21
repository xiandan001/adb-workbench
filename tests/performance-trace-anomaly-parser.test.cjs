const test=require('node:test');
const assert=require('node:assert/strict');
const {field,packet,sample}=require('./helpers/perfetto-sample.cjs');
const {parseTrace}=require('../electron/lib/performance-trace-parser.cjs');

const join=(...items)=>Buffer.concat(items);
const frame=(start,duration,present=1,jank=1)=>join(
  packet(start,76,field(4,join(field(1,start),field(4,11),field(6,present),field(9,jank)))),
  packet(start+duration,76,field(5,field(1,start))));
const rss=(pid,time,kb)=>packet(time,9,field(1,join(field(1,pid),field(3,kb))));
const io=time=>ftrace(time,45,field(4,4096));
const ftrace=(time,type,value)=>packet(time,1,field(2,join(field(1,time*1e6),field(2,11),field(type,value))));
const marker=(time,label)=>ftrace(time,3,field(2,label));

test('trace-wide counts cover all nine kinds; scoped counts use the same rules without extrapolating I/O latency',()=>{
  const raw=join(sample(),
    marker(8000,'B|11|SystemReady'),marker(9000,'E'),
    marker(9200,'B|11|render'),marker(9400,'E'),
    ftrace(10000,4,join(field(2,11),field(4,1),field(6,12))),
    ftrace(10500,20,field(2,11)),
    ftrace(10549,4,join(field(2,12),field(4,1),field(6,11))),
    ...Array.from({length:63},(_,index)=>io(11000+index)),io(12000),
    io(12001),io(13001));
  const summary=parseTrace(raw);
  assert.deepEqual(summary.anomalyCounts,{
    launch:1,boot:1,slice:1,frame:1,drop:1,memory:1,'main-wait':1,'cpu-delay':1,io:1
  });
  assert.equal(summary.events.filter(e=>e.kind==='io'&&e.durationMs===1000).length,2);
  const focus=summary.events.find(e=>e.kind==='main-wait');
  assert.equal(focus.durationMs,500);
  const detail=parseTrace(raw,{focus});
  assert.deepEqual(detail.anomalyCounts,{'main-wait':1});
  assert.equal(detail.events.find(e=>e.kind==='cpu-delay').durationMs,49);
});

test('short native late and missed-deadline frames outrank slower normal frames and keep the source metadata',()=>{
  const normal=join(...Array.from({length:100},(_,i)=>frame(i*40+1,33)));
  assert.deepEqual(parseTrace(normal).anomalyCounts,{});
  const raw=join(normal,frame(4100,2,2),frame(4200,3,1,64),frame(4500,4,4,1024));
  const summary=parseTrace(raw);
  assert.equal(summary.events.length,80);
  assert.deepEqual(summary.anomalyCounts,{frame:2,drop:1});
  assert.deepEqual(summary.events.slice(0,3).map(e=>e.startMs).sort(),[4100,4200,4500]);
  assert.equal(summary.events.find(e=>e.startMs===4200).jankType,64);
  assert.equal(summary.events.find(e=>e.startMs===4500).kind,'drop');
  const focus={offset:normal.length,kind:'frame',startMs:4100,endMs:4102};
  const detail=parseTrace(raw,{focus});
  assert.equal(detail.events.find(e=>e.offset===focus.offset).late,true);
  assert.deepEqual(detail.anomalyCounts,{frame:2});
});

test('large negative RSS peaks do not hide a positive growth anomaly or change absolute peak statistics',()=>{
  const decreases=Array.from({length:100},(_,i)=>join(rss(i+1,100,100000+i),rss(i+1,300,1)));
  const summary=parseTrace(join(...decreases,rss(101,100,4096),rss(101,300,36864)),{scene:'memory'});
  assert.deepEqual(summary.anomalyCounts,{memory:1});
  assert.equal(summary.events[0].deltaKiB,32768);
  assert.equal(summary.stats[0].peakDeltaKiB,-100098);
  assert.equal(summary.stats[0].count,101);
});

test('counts are not capped at 80; dense contexts retain both an old ordinary focus and each kind',()=>{
  const ordinary=frame(100,4);
  const raw=join(ordinary,...Array.from({length:120},(_,i)=>frame(110+i,40)),
    marker(101,'B|11|launching: app'),marker(170,'E'));
  const summary=parseTrace(raw);
  assert.deepEqual(summary.anomalyCounts,{frame:120});
  assert.equal(summary.events.length,80);
  assert.equal(summary.events.at(-1).kind,'launch');
  const focus={offset:0,kind:'frame',startMs:100,endMs:104};
  const detail=parseTrace(raw,{focus});
  assert.deepEqual(detail.anomalyCounts,{frame:95});
  assert.equal(detail.events.length,80);
  assert.equal(detail.events[0].offset,0);
  assert.equal(detail.events[1].kind,'launch');
});
