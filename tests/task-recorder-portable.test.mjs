import test from 'node:test';
import assert from 'node:assert/strict';
import { mapGesture, normalizeRecording, readDisplay, privateNode, sensitiveText, verifiedField } from '../electron/lib/task-recording-guard.mjs';
import { resolveRecording } from '../electron/lib/task-recording-replay.cjs';
import { addUiConditions } from '../src/shared/recordingAssist.js';

const basis={width:1080,height:1920};
const step={type:'swipe',gestureSource:basis,x:0,y:0,endX:1079,endY:1919,points:[{x:0,y:0},{x:500,y:900},{x:1079,y:1919}]};
const selector={resourceId:'com.fixture:id/input',packageName:'com.fixture',className:'android.widget.EditText'};
const node={attrs:{'resource-id':selector.resourceId,package:selector.packageName,class:selector.className,focused:'true'}};
const task={deviceRefs:{demo:{id:'demo',transport:'adb'}}};

test('resize curves preserving end points and reject malformed input, rotated or dissimilar screens',()=>{
  const size=readDisplay('Physical size: 2160x3840\nOverride size: 720x1280\nSurfaceOrientation: 0');
  const mapped=mapGesture(step,size);
  assert.deepEqual(mapped.points,[{x:0,y:0},{x:333,y:600},{x:719,y:1279}]);
  assert.deepEqual(step.gestureSource,basis);
  assert.equal(mapGesture(step,readDisplay('Physical size: 720x1280\nSurfaceOrientation: 1')),null);
  assert.equal(mapGesture(step,{width:100,height:101}),null);
  assert.equal(mapGesture({...step,x:1080},basis),null);
  assert.equal(mapGesture({...step,points:[null]},basis),null);
  assert.equal(mapGesture({...step,...normalizeRecording({...step,gestureSource:null})},basis),null);
  assert.deepEqual(normalizeRecording({type:'swipe'}),{});
});
test('recorded replay uses a fresh target display and stops before a mutation on failure',async()=>{
  const commands=[];
  const runAdb=async(_task,argv)=>{commands.push(argv);return {ok:true,stdout:'Physical size: 720x1280\nSurfaceOrientation: 0'};};
  const result=await resolveRecording(task,'demo',step,{runAdb});
  assert.equal(result.endX,719);
  assert.equal(commands.length,1);
  assert.match(commands[0].at(-1),/^wm size;/);
  assert.equal(await resolveRecording(task,'demo',step,{runAdb:async()=>({ok:false})}),undefined);
  assert.equal(await resolveRecording({...task,cancelled:true},'demo',step,{runAdb}),undefined);
});
test('sensitive or ambiguous fields reject recording and replay, preserving normal test inputs',async()=>{
  for(const field of [{password:true},{resourceId:'com.app:id/login_password'},{attrs:{class:'EditText',text:'123456'}},{contentDesc:'验证码'}]){
    assert.equal(privateNode(field),true);
  }
  for(const text of ['123456','Bearer fixture','secret=demo','demo@example.com','4111 1111 1111 1111'])assert.equal(sensitiveText(text),true);
  assert.equal(sensitiveText('sample text'),false);
  assert.equal(verifiedField([node],selector,false),true);
  assert.equal(verifiedField([node,node],selector,false),false);
  assert.equal(verifiedField([{attrs:{...node.attrs,password:'true'}}],selector,false),false);
  assert.equal(verifiedField([{attrs:{...node.attrs,focused:'false'}}],selector,false),false);
  const input={type:'input',guardedInput:true,text:'sample text',selector};
  const support={runAdb:async()=>({ok:true,stdout:'ui'}),parseUiNodes:()=>[node]};
  assert.equal(await resolveRecording(task,'demo',input,support),input);
  assert.equal(await resolveRecording(task,'demo',{...input,text:'123456'},support),undefined);
  assert.equal(await resolveRecording(task,'demo',input,{...support,parseUiNodes:()=>[]}),undefined);
});
test('generated unique controls still receive just one explicit wait, bound to the package',()=>{
  const action={type:'tap',requireUnique:true,...selector};
  const result=addUiConditions([action]);
  assert.equal(result.changes,1);
  assert.equal(result.steps[0].type,'waitText');
  assert.equal(result.steps[0].packageName,selector.packageName);
  assert.equal(addUiConditions(result.steps).changes,0);
});
