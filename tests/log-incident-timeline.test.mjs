import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIncidentTimeline, incidentWindowRows, metricSamples, metricPath, mediaPosition } from '../src/shared/logIncidentTimeline.js';

const rows=[100,200,300,400].map((receivedAt,id)=>({id:String(id),receivedAt,ts:receivedAt*2,deviceId:'A',level:id===1?'E':'D'}));
test('joint timeline uses received clock, locates anomalies and returns an exact range without changing filters',()=>{
  const timeline=buildIncidentTimeline(rows,'realtime');
  assert.equal(timeline.start,100);
  assert.equal(timeline.end,400);
  assert.equal(timeline.errors.length,1);
  assert.equal(timeline.errors[0].entry,rows[1]);
  assert.deepEqual(incidentWindowRows(timeline,350,150),[rows[1],rows[2]]);
  assert.equal(timeline.nearest(109),rows[0]);
  assert.equal(incidentWindowRows(timeline,0,900).length,4);
});

test('unrelated clocks, missing readings and other devices cannot silently fill timeline gaps',()=>{
  const mixed=buildIncidentTimeline([{ts:101,clockBasis:'local'}, {ts:1200,clockBasis:'offset'},{}],'file');
  assert.equal(mixed.omitted,2);
  const h=metricSamples([{deviceId:'A',timestamp:100,cpu:{usage:8},memory:{usage:22},fps:{foreground:{state:'idle',fps:60}}},
    {deviceId:'B',timestamp:160,cpu:{usage:70}}, {deviceId:'A',timestamp:210,cpu:{usage:13},fps:{foreground:{state:'active',fps:35}}}], 'A');
  assert.equal(h.length,2);assert.equal(h[0].fps,null);assert.equal(h[1].fps,35);
  assert.equal(metricPath(h,'cpu',100,210,100).split('M').length,2);
  assert.equal(metricPath([h[0],{at:200,cpu:null},h[1]],'cpu',100,210,100).split('M').length,3);
  assert.equal(mediaPosition({firstTs:50,clockBasis:'local'},230,mixed),null);
  assert.equal(mediaPosition({firstTs:50,clockBasis:'offset'},230,mixed,0),230);
  assert.equal(mediaPosition({firstTs:50,clockBasis:'explicit-offset'},230,{absolute:true}),180);
});

test('dense bursts cap visual bins while keeping all rows accessible',()=>{
  const list=Array.from({length:50000},(_,i)=>({receivedAt:100+i,id:i,level:'E'}));
  const data=buildIncidentTimeline(list,'realtime');
  assert.ok(data.errors.length<=96);
  assert.equal(data.errors.reduce((sum,v)=>sum+v.count,0),50000);
  assert.equal(data.nearest(2454),list[2354]);
});
