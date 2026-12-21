import test from 'node:test';
import assert from 'node:assert/strict';
import { button, copy, flush, modeOptions, mount, nodes, readyFile, text } from './helpers/firmware-direct-ui-harness.mjs';

const mode='download-only',firmwareId=readyFile.firmwareId;
const state={ok:true,enabled:true,powerOnOnly:true,modes:modeOptions,mtkFastReview:true,powerBoard:'Panel'};
const reviewed={...readyFile,fileName:'flash.xml',verification:{phase:'review-required',quickReview:true,modes:modeOptions}};
const input=(tree,type)=>nodes(tree).find(n=>n.type==='input'&&n.props.type===type);
const start=tree=>button(tree,'准备上电自动刷机');

test('a disconnected device uses the selected quantity; erasing never inherits a batch',async()=>{
  const calls=[];
  const app=mount({
    firmwareDirectState:async()=>state,
    firmwareDirectArm:async(platform,value)=>{calls.push(copy(value));return {ok:true};},
  });
  await flush();
  const tree=()=>app.render(reviewed).tree;
  input(tree(),'checkbox').props.onChange({target:{checked:true}});
  const count=value=>input(tree(),'number').props.onChange({target:{value}});
  for(const bad of ['',1,2.5,100]){
    count(bad);
    assert(start(tree()).props.disabled);
    await start(tree()).props.onClick();
  }
  count(4);
  assert.equal(start(tree()).props['data-firmware-count'],4);
  await start(tree()).props.onClick();
  assert.deepEqual(calls,[{firmwareId,coldStart:true,mode,batchSize:4}]);
  const choose=value=>nodes(tree()).find(n=>n.type==='selection').props.onChange(value);
  input(tree(),'checkbox').props.onChange({target:{checked:true}});
  choose('format-all-download');
  assert.equal(input(tree(),'checkbox'),undefined);
  assert.equal(start(tree()).props['data-firmware-count'],undefined);
  assert.match(text(tree()),/清除存储/);
  choose(mode);
  assert.equal(input(tree(),'checkbox').props.checked,false);
});

test('a prepared changeover waits for acceptance, retains its sealed review and requires a fresh click',async()=>{
  const calls=[];
  let busy=true;
  const app=mount({
    firmwareDirectState:async()=>({...state,acceptanceBusy:busy,job:{id:'old',firmwareId,phase:'written'},
      batch:{firmwareId,mode,size:4,completed:1,phase:'ready'}}),
    firmwareDirectArm:async(platform,value)=>{calls.push(copy(value));return {ok:true};},
  },{onReviewFirmware:async()=>assert.fail('must not replace the bound receipt')});
  await flush();
  const next=()=>button(app.render().tree,'已换机，等待上电');
  assert(next().props.disabled);
  busy=false;
  app.tick();await flush();
  assert.equal(next().props['data-previous-job-id'],'old');
  assert.deepEqual(calls,[]);
  await next().props.onClick();
  assert.deepEqual(calls,[{firmwareId,mode,coldStart:true,batchSize:4,previousJobId:'old'}]);
});

for(const [code,problem,repair,kind] of [
  ['flash-adapter-unavailable',/检查工具与驱动/,'工具、驱动与厂商工具','tools'],
  ['flash-usb-unavailable',/USB 状态/,'重新检测驱动','detect'],
  ['flash-firmware-missing-files',/缺少配套文件/,'更换固件','file'],
  ['flash-platform-mismatch',/平台不匹配/,'更换固件','file'],
  ['flash-transfer-unconfirmed',/传输结果未确认/,'工具、驱动与厂商工具','tools'],
])test('inline diagnosis never automatically retries '+code,async()=>{
  const calls=[];
  const app=mount({
    firmwareDirectState:async()=>({...state,job:{id:'old',phase:'failed',firmwareId,code}}),
    firmwareDirectArm:async()=>assert.fail('no retry'),
  },{onFix:kind=>calls.push(kind)});
  await flush();
  const {tree}=app.render(reviewed);
  assert.match(text(tree),problem);
  assert.deepEqual(calls,[]);
  button(tree,repair).props.onClick();
  assert.deepEqual(calls,[kind]);
});
