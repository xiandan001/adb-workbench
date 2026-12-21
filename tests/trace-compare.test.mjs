import test from 'node:test';
import assert from 'node:assert/strict';
import {sameTrial,traceMetrics,compareTraces,compareHistory,compareAnchors,compareLanes}
  from '../src/shared/traceCompare.js';

const base={id:'a',digest:'sha1',bytes:10,status:'completed',deviceId:'A',scene:'ui',sdk:34,
  refreshHz:60,resolution:'1920x1080',capture:{},seconds:10,firmware:'fw1',appVersion:'1',packageName:'com.app'};
const report={...base,id:'b',digest:'sha2',appVersion:'2'};
const span={startMs:6000,endMs:16000};
const frames={id:'frames',status:'ok',metrics:{frameCount:100,knownBudgets:100,affected:10},rows:[]};
const analyze=(sections,range=span,issues=[])=>({range,quality:{issues},sections});
const stats=(affected,props={})=>traceMetrics(analyze([{...frames,metrics:{...frames.metrics,affected},...props}]));

test('single APK or firmware change is admissible while confounded, imported and damaged captures are not',()=>{
  assert.equal(sameTrial(base,report),null);
  assert.equal(sameTrial(base,{...report,appVersion:'1',firmware:'fw2'}),null);
  for(const change of [{firmware:'fw2'},{capture:{stacks:true}},{refreshHz:90},{resolution:'1280x720'},
    {deviceId:'B'},{seconds:20},{scene:'frames'},{packageName:'com.other'}])
    assert.equal(sameTrial(base,{...report,...change}),'conditions',JSON.stringify(change));
  assert.equal(sameTrial(base,{...report,source:'import'}),'unknown');
  assert.equal(sameTrial(base,{...report,firmware:''}),'unknown');
  assert.equal(sameTrial(base,{...report,summary:{clipped:true}}),'quality');
  assert.equal(sameTrial(base,base),'quality');
  const items=[base,{...base,id:'copy'},report,{id:'empty',bytes:0}];
  assert.deepEqual(compareHistory(items,report),[base]);
});

test('absolute and relative thresholds, zero baseline, evidence limits and quality gate',()=>{
  const check=(a,b)=>compareTraces(base,report,a,b);
  assert.equal(check(stats(10),stats(12)).status,'regression');
  assert.equal(check(stats(10),stats(8)).rows[0].result,'better');
  assert.equal(check(stats(0),stats(1)).status,'stable');
  assert.equal(check(stats(20),stats(23)).status,'stable');
  assert.equal(check(stats(0),stats(2)).status,'regression');
  assert.equal(check(stats(0),stats(6,{estimated:true})).status,'incomplete');
  assert.equal(check(stats(10),stats(80,{metrics:{frameCount:10,knownBudgets:0,affected:8}})).status,'incomplete');
  assert.equal(check(stats(0),traceMetrics(analyze([frames],span,['dataLoss']))).status,'quality');
  assert.equal(check(stats(0),traceMetrics(analyze([frames],{startMs:10,endMs:15010}))).status,'quality');
  assert.equal(check(stats(0),traceMetrics(analyze([]))).status,'incomplete');
});

test('cold versus warm, speculative input, truncated waits and changing trace duration do not manufacture regressions',()=>{
  const startup=(type,ttidMs)=>({id:'startup',status:'ok',rows:[{source:'android_startups',type,ttidMs}]});
  const a=traceMetrics(analyze([startup('cold',500)]));
  const b=traceMetrics(analyze([startup('warm',1600),
    {id:'input',status:'ok',rows:[{speculative:1,endToEndMs:500}]},
    {id:'scheduling',status:'partial',metrics:{runnableMs:400}}]));
  assert.equal(b.values.input,undefined);
  assert.equal(b.values.scheduling.value,40);
  assert.equal(b.values.scheduling.eligible,false);
  assert.equal(compareTraces(base,report,a,b).status,'incomplete');
});

test('ACK P95 compares complete SQL samples despite capped details; display remains independent',()=>{
  const value=(p95,n,patch={})=>traceMetrics(analyze([{id:'input',status:'partial',truncated:true,
    metrics:{count:n,ackCount:n,ackP95Ms:p95},rows:[{durationMs:200}],...patch}]));
  const first=value(2,286);
  assert.equal(first.values.inputAck.value,2);
  assert.equal(first.values.input,undefined);
  assert.equal(compareTraces(base,report,first,value(4,30)).status,'regression');
  assert.equal(compareTraces(base,report,first,value(2.8,286)).status,'stable');
  for(const second of [value(5,29),value(5,130,{failed:true}),value(5,30,{metrics:{ackP95Ms:5,count:40,ackCount:30}})]){
    const result=compareTraces(base,report,first,second);
    assert.equal(result.status,'incomplete');
    assert.equal(result.rows[0].result,'reference');
  }
  const mixed=value(4,60,{status:'ok',truncated:false,rows:[{durationMs:100,endToEndMs:26}]});
  assert.equal(mixed.values.input.value,26);
  assert.equal(mixed.values.inputAck.value,4);
  assert.equal(value(undefined,300).values.inputAck,undefined);
});

test('anchors stay absolute, preserve negative offsets, clip bars, and reject truncated first events',()=>{
  const row={startMs:7200,endMs:7700,source:'android_startups'};
  const a=analyze([{id:'startup',rows:[row]},{...frames,rows:[row],truncated:true},
    {id:'scheduling',rows:[{...row,type:'delay',startMs:6700},{...row,type:'state'}]},
    {id:'methods',rows:[{...row,startMs:8000,endMs:8100}]}]);
  assert.deepEqual(compareAnchors(a),{start:6000,startup:7200});
  const lanes=compareLanes(a,7200,{left:-200,right:300});
  assert.equal(lanes[0].rows[0].left,40);
  assert.equal(lanes[0].rows[0].width,60);
  assert.equal(lanes[1].rows.length,1);
  assert.equal(lanes[1].rows[0].left,0);
  assert.equal(lanes[1].rows[0].width,100);
  assert.deepEqual(lanes[2].rows,[]);
});
