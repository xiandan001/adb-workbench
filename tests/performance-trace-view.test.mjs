import test from 'node:test';
import assert from 'node:assert/strict';
import { traceBar, traceHighlight, traceLayout, traceReason, traceSize, traceTime } from '../src/shared/performanceTraceView.js';
import { performanceTraceContext } from '../src/shared/performanceTraceContext.js';

const summary={startMs:9000,endMs:10000,eventCount:837,events:[
  {kind:'launch',startMs:9000,endMs:9600,durationMs:600},
  {kind:'drop',startMs:9200,endMs:9250,durationMs:50},
  {kind:'memory',startMs:9100,endMs:9900,durationMs:800,deltaKiB:-2048},
  {kind:'drop',startMs:9750,endMs:9820,durationMs:70}
]};

test('timeline keeps original summary indexes and relative times when filtering or opening a detail',()=>{
  const layout=traceLayout(summary,null);
  const drops=layout.lanes.get('drop');
  assert.deepEqual(drops.map(row=>row.index),[1,3]);
  assert.deepEqual(traceBar(drops[1].event,layout),{left:'75%',width:'7%'});
  const detail=traceLayout(summary,{focus:drops[1].event,events:[drops[1].event]});
  assert.equal(detail.first,layout.first);
  assert.equal(detail.start,9650);
  assert.equal(detail.end,9920);
  assert.equal(detail.rows.length,1);
  assert.equal(summary.events.length,4);
  assert.deepEqual(traceBar({startMs:1,endMs:1},{start:1,span:0}),{left:'0%',width:'0%'});
});

test('summary uses frame time, not the longest unrelated wait or RSS sample span',()=>{
  assert.deepEqual(traceHighlight(summary.events,'frames'),{type:'frame',value:70});
  assert.deepEqual(traceHighlight(summary.events,'memory'),{type:'memory',value:-2048});
  assert.deepEqual(traceHighlight(summary.events,'launch'),{type:'duration',value:600});
  assert.equal(traceHighlight([],'ui'),null);
  assert.equal(traceTime(1234),'1.234 s');
  assert.equal(traceSize(-2097152),'−2.00 MiB');
  assert.equal(traceSize(1.5*1024**3),'1.50 GiB');
});

test('offline AI context distinguishes imports but never sends a filename, path or live device',()=>{
  const report={source:'import',fileName:'PRIVATE.pftrace',deviceId:'PRIVATE-DEVICE',seconds:null,summary};
  const {view}=performanceTraceContext(report,null,'掉帧','解析完成');
  assert.match(view.text,/"source":"import"/);
  assert.doesNotMatch(JSON.stringify(view),/PRIVATE|requestedSeconds/);
});

test('anomaly explanations use measured values and inclusive local thresholds, not guesses about missing data',()=>{
  for(const [kind,limit] of Object.entries({launch:1000,boot:1000,frame:34,slice:200,'cpu-delay':50,'main-wait':500})){
    assert.equal(traceReason({kind,durationMs:limit-0.001}),'');
    assert.equal(traceReason({kind,durationMs:Infinity}),'');
    assert.equal(traceReason({kind}),'');
    assert.ok(traceReason({kind,durationMs:limit}));
    const reason=traceReason({kind,durationMs:limit+10});
    assert.ok(reason.includes(String(limit))&&reason.includes(String(limit+10)),reason);
  }
  assert.match(traceReason({kind:'drop'}),/FrameTimeline/);
  assert.match(traceReason({kind:'frame',late:true,durationMs:8}),/FrameTimeline/);
  for(const jankType of [2,4,8,16,32,64,128,256,512,1024])assert.match(traceReason({kind:'frame',jankType,durationMs:8}),/FrameTimeline/);
  assert.equal(traceReason({kind:'frame',jankType:1,durationMs:8}),'');
  for(const deltaKiB of [-65536,0,32767,undefined])assert.equal(traceReason({kind:'memory',durationMs:5000,deltaKiB}),'');
  assert.match(traceReason({kind:'memory',deltaKiB:32768}),/32/);
  for(const io of [{count:63,durationMs:2},{count:120,durationMs:1001},{durationMs:900},{count:64}]){
    assert.equal(traceReason({kind:'io',...io}),'');
  }
  const io=traceReason({kind:'io',count:80,durationMs:960});
  for(const value of ['80','64','960','1000'])assert.ok(io.includes(value),io);
});

test('old sampled histories, full counts and selection counts have distinct scopes and preserve row indices',()=>{
  const old=traceLayout(summary);
  assert.equal(old.total,2);
  assert.equal(old.sampled,true);
  assert.deepEqual(old.rows.filter(row=>row.reason).map(row=>row.index),[1,3]);
  const report={...summary,anomalyCounts:{drop:512}};
  const all=traceLayout(report);
  assert.equal(all.total,512);
  assert.equal(all.shown,2);
  assert.equal(all.sampled,false);
  const focus=summary.events[1];
  const detail=traceLayout(report,{focus,events:[focus],anomalyCounts:{drop:1}});
  assert.equal(detail.total,1);
  assert.equal(detail.shown,1);
});
