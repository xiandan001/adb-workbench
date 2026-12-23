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
test('a landscape touchscreen viewport gives current input pixels, not physical panel or external display pixels',async()=>{
  const screen={width:1920,height:1080};
  const info='Physical size: 2160x3840\nSurfaceOrientation: 0\n'+
    'Viewport EXTERNAL: displayId=20, orientation=0, logicalFrame=[0, 0, 640, 480]\n'+
    'Viewport INTERNAL: displayId=0, orientation=1, logicalFrame=[0, 0, 1920, 1080], physicalFrame=[0, 0, 3840, 2160]';
  assert.deepEqual(readDisplay(info),screen);
  assert.deepEqual(readDisplay('DisplayViewport{type=INTERNAL, valid=true, isActive=true, displayId=0, orientation=1, logicalFrame=Rect(0, 0 - 1920, 1080)}'),screen);
  assert.equal(readDisplay('Viewport INTERNAL: displayId=1, logicalFrame=[0, 0, 1920, 1080]'),undefined);
  assert.equal(readDisplay('Viewport INTERNAL: displayId=0, logicalFrame=[0, 50, 1920, 1080]'),undefined);
  assert.equal(readDisplay('DisplayViewport{valid=false, displayId=0, logicalFrame=Rect(0, 0 - 1920, 1080)}'),undefined);
  assert.equal(readDisplay(info+'\nViewport INTERNAL: displayId=0, logicalFrame=[0, 0, 1080, 1920]'),undefined);
  assert.equal(readDisplay('displayId=1, logicalFrame=[0, 0, 720, 1280], displayId=0, logicalFrame=[0, 0, 1920, 1080]'),undefined);
  const calls=[];
  const value=await resolveRecording(task,'demo',landscape,{runAdb:async(_,args)=>{
    calls.push(args.at(-1));
    return {ok:true,stdout:info};
  }});
  assert.deepEqual(value.points,[{x:1919,y:1079},{x:960,y:0},{x:0,y:1079}]);
  assert.equal(calls.length,1);
  assert.match(calls[0],/logicalFrame/);
});

const landscape={type:'swipe',gestureSource:{width:3840,height:2160},x:3839,y:2159,endX:0,endY:2159,
  points:[{x:3839,y:2159},{x:1920,y:0},{x:0,y:2159}]};
const windowInfo='Display: mDisplayId=2\n init=480x800 cur=480x800 app=480x736\n'+
  'Display: mDisplayId=0 (organized)\n init=2160x3840 320dpi cur=3840x2160 app=3840x2064';
test('missing SurfaceOrientation falls back to the default window display once and never to the app area',async()=>{
  for (const ok of [false,true]) {
    const calls=[];
    const result=await resolveRecording(task,'demo',landscape,{runAdb:async(_,args)=>{
      calls.push(args.at(-1));
      return calls.length===1?{ok,stdout:'Physical size: 2160x3840'}:{ok:true,stdout:windowInfo};
    }});
    assert.deepEqual(result,landscape);
    assert.equal(calls.length,2);
    assert.match(calls[1],/^dumpsys window displays/);
  }
});

test('ignore secondary screens, invalid metadata and stale frames; cancellation stops a second probe',async()=>{
  const probe=stdout=>resolveRecording(task,'demo',landscape,{runAdb:async(_,args)=>({
    ok:true,stdout:args.at(-1).startsWith('wm size')?'Physical size: 3840x2160':stdout,
  })});
  assert.equal(await probe('Display: mDisplayId=0\nDisplay: mDisplayId=10\n cur=3840x2160'),undefined);
  assert.equal(await probe('Display: mDisplayId=0\n init=3840x2160 app=3840x2160'),undefined);
  assert.equal(await probe('Display: mDisplayId=0\n cur=2160x3840'),null);
  assert.equal(await probe('Display: mDisplayId=0\n cur=100000x56000'),undefined);
  assert.deepEqual(await probe('mDisplayInfo=DisplayInfo{"panel", displayId 0, real 3840 x 2160, rotation 1}'),landscape);
  const pending={...task};
  let calls=0;
  assert.equal(await resolveRecording(pending,'demo',landscape,{runAdb:async()=>{
    calls++;pending.cancelled=true;return {ok:false};
  }}),undefined);
  assert.equal(calls,1);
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
