import test from 'node:test';
import assert from 'node:assert/strict';
import { replaceRecordedGesture } from '../src/shared/taskRecorderGesture.js';
import { normalizeRecording } from '../electron/lib/task-recording-guard.mjs';

const policy = {
  id:'step-one',label:'自定义步骤',critical:true,timeoutMs:8800,continueOnError:false,
  flow:{when:{id:'parent',test:'success'}},loops:[{id:'outer',count:4},{id:'inner',count:3}]
};
const size = {width:1280,height:720};

test('a coordinate tap replaces stale selectors without changing the node or its policies',()=>{
  const original={...policy,type:'tap',text:'old',textContains:'old',resourceId:'com.app:id/old',
    selector:{text:'old'},xpath:'old',packageName:'com.app',requireUnique:true,x:91,y:72};
  const recorded={type:'tap',id:'extra',label:'auto',timeoutMs:1000,critical:false,flow:null,
    loops:[],gestureSource:size,x:66,y:70};
  const next=replaceRecordedGesture(original,recorded);
  assert.deepEqual(next,{...policy,type:'tap',gestureSource:size,x:66,y:70});
  assert.equal(original.x,91);
  assert.equal(original.selector.text,'old');
  assert.equal(replaceRecordedGesture(original,{type:'swipe'}),original);
});

test('a unique control replaces coordinate provenance and supports Harmony native hold duration',()=>{
  const start={...policy,type:'longPress',durationMs:800,gestureSource:size};
  const recorded={type:'longPress',requireUnique:true,resourceId:'id/new',packageName:'com.test',
    x:9,y:8,durationMs:null,longPressMode:'native'};
  const next=replaceRecordedGesture(start,recorded);
  assert.deepEqual(next,{...policy,...recorded});
  assert.deepEqual(normalizeRecording(next),{});
});

test('re-recording replaces the entire swipe path and duration, retaining its flow and loop membership',()=>{
  const old={...policy,type:'swipe',curvePoints:'old',pathPoints:'old',durationMs:999};
  const recorded={type:'swipe',x:0,y:11,endX:620,endY:220,durationMs:914,gestureSource:size,
    points:[{x:0,y:11},{x:340,y:215},{x:620,y:220}]};
  assert.deepEqual(replaceRecordedGesture(old,recorded),{...policy,...recorded});
});
