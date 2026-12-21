import test from 'node:test';
import assert from 'node:assert/strict';
import {compareTraces,traceMetrics} from '../src/shared/traceCompare.js';

const metadata={deviceId:'panel',scene:'ui',sdk:37,seconds:15,status:'completed',packageName:'com.xbh.whiteboard',
  capture:{joint:true},appVersion:'one',firmware:'fw',refreshHz:60,resolution:'3840x2160'};
const metric=n=>traceMetrics({range:{startMs:0,endMs:15000},sections:[
  {id:'memory',status:'ok',metrics:{growthBytes:n*1048576},rows:[]}
]});
const compare=(a,b)=>compareTraces({...metadata,digest:'a'},{...metadata,digest:'b'},metric(a),metric(b));
test('whiteboard: a large prior RSS release must not count as new growth in a retest',()=>{
  const [item]=compare(-28.62890625,3.2421875).rows;
  assert.equal(item.delta,31.87109375);
  assert.equal(item.result,'reference');
  assert.equal(compare(-28.6,-1).status,'incomplete');
  assert.equal(compare(2,25).status,'regression');
  assert.equal(compare(1,3).status,'stable');
});
