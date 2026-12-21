const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { mkdtemp, unlink, writeFile, rmdir, stat } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createStudio } = require('../electron/lib/device-studio.cjs');
const { validateAction, mapPoints, matchControl, execute } = require('../electron/lib/device-studio-actions.cjs');
const { decodeProbe, publicLayout } = require('../electron/lib/device-studio-probe.cjs');
const { createVideoSessions, previewSize } = require('../electron/lib/device-studio-video.cjs');

const android={id:'lab-a',generation:4,transport:'adb',transportId:'1',platform:'android',serverSession:'session',status:'device'};
const other={...android,id:'lab-b',transportId:'2'};
const harmony={id:'hdc:other',generation:2,transport:'hdc',platform:'harmony',status:'device'};
const ok=()=>true;
function testApi(options={}){
  const operations=[];
  const resolve=(id,{deviceRef,requireBinding})=>{
    assert.equal(requireBinding,true);
    assert.equal(deviceRef.id,id);
    return deviceRef;
  };
  const adb=async(args,options)=>{
    operations.push({args,options});
    return {ok:true,stdout:''};
  };
  return {operations,...createStudio({adb,resolve,membership:()=>({activated:true,scope:'vip'}),approve:ok,...options})};
}
test('snapshot parses fixed fields without returning raw event, SSID or memory dumps',()=>{
  const data=decodeProbe([
    '==AWB:cpu==','cpu 20 0 0 40 0 0 0 0','==AWB:memory==','MemTotal: 4096 kB\nMemAvailable: 1024 kB',
    '==AWB:uptime==','123.42 0.09','==AWB:zone==','cpu0','==AWB:thermal==','48000',
    '==AWB:temperature==','present: false\ntemperature: 330','==AWB:disk==','/dev/vol 34 22 12 64% /data',
    '==AWB:packages==','package:com.example.app versionCode:45','==AWB:services==','13\tmedia.audio: [stuff]',
    '==AWB:incidents==','I/am_crash(24): confidential\nI/am_anr(99): blocked','==AWB:wifi==','SSID secret RSSI: -76',
    '==AWB:screen_brightness==','155','==AWB:model==','T13','==AWB:resolution==','Physical size: 100x100\nOverride size: 120x120',
    '==AWB:end==','cpu 35 0 0 45 0 0 0 0',
  ].join('\r\n'),true);
  assert.deepEqual(data.metrics,{cpu:75,memory:75,ramMiB:4,storage:64,temperature:null,thermal:48,zone:'cpu0',uptime:123});
  assert.equal(data.info.model,'T13');
  assert.equal(data.info.resolution,'120x120');
  assert.equal(data.settings.screen_brightness,155);
  assert.deepEqual(data.packages,[['com.example.app','45']]);
  assert.deepEqual(data.services,['media.audio']);
  assert.deepEqual(data.incidents,{anr:1,crash:1});
  assert.equal(data.wifiDbm,-76);
  assert.doesNotMatch(JSON.stringify(data),/confidential|blocked|secret/);
  assert.equal(decodeProbe('').metrics.memory,null);
});
test('read rejects stale responses, unbound channels and parallel duplicate probes',async()=>{
  let release,valid=true;
  const api=testApi({resolve:(_,{deviceRef})=>{if(!valid)throw Error();return deviceRef;},capture:()=>new Promise(r=>{release=r;})});
  await assert.rejects(api.read({binding:{...android,serverSession:null}},'frame'),{code:'CHANGED'});
  const pending=api.read({binding:android},'frame');
  await assert.rejects(api.read({binding:android},'frame'),{code:'BUSY'});
  valid=false;
  release({data:Buffer.from('hidden')});
  await assert.rejects(pending,{code:'CHANGED'});
  valid=true;
  const again=api.read({binding:android},'frame');
  release({width:40,height:55});
  assert.equal((await again).height,55);
});
test('no action before approval; membership, duplicates and owner rechecked',async()=>{
  const request={targets:[android,other],action:{type:'home'}};
  const denied=testApi({approve:()=>false});
  assert.equal((await denied.apply(request,ok)).cancelled,true);
  assert.equal(denied.operations.length,0);
  const revoked=testApi({membership:()=>({activated:false})});
  await assert.rejects(revoked.apply(request,ok),{code:'MEMBERSHIP'});
  await assert.rejects(revoked.apply({...request,targets:[android,android]},ok),{code:'INPUT'});
  let current=true;
  const stale=testApi({approve:()=>{current=false;return true;}});
  await assert.rejects(stale.apply(request,()=>current),{code:'CHANGED'});
  assert.equal(stale.operations.length,0);
  assert.equal(revoked.operations.length,0);
});
test('multi-target sync maps touch to each device with an immutable binding',async()=>{
  const api=testApi({capture:async ref=>ref.id===android.id?{width:201,height:201}:{width:401,height:101}});
  const response=await api.apply({targets:[android,other],action:{type:'swipe',points:[.5,.25,1,0]}},ok);
  assert.deepEqual(response.results.map(r=>r.ok),[true,true]);
  assert.equal(api.operations.length,2);
  assert.deepEqual(api.operations[0].args,['-s',android.id,'shell','input','swipe','100','50','200','0','350']);
  assert.deepEqual(api.operations[1].args.slice(5),['200','25','400','0','350']);
  assert.equal(api.operations[1].options.deviceRef,other);
  assert.throws(()=>mapPoints([0,1],0,20));
});
test('unsupported actions and malformed arguments never reach a transport',async()=>{
  for(const action of [{type:'reboot'},{type:'__proto__'},{type:'text',text:'bad; echo x'},{type:'text',text:'%s'},
    {type:'launch',packageName:'x.y&&exit'},{type:'tap',points:[Infinity,0]},{type:'tap',points:[1,-.5]},
    {type:'control',resourceId:'space id'},{type:'environment',settings:{adb_enabled:1},product:{model:'a'}},
    {type:'environment',settings:{font_scale:10},product:{model:'a'}},{type:'environment',settings:{font_scale:1}}]){
    assert.throws(()=>validateAction(action),{code:'INPUT'});
  }
  const api=testApi();
  await assert.rejects(api.apply({targets:[harmony],action:{type:'push'}},ok),{code:'UNSUPPORTED'});
  assert.equal(api.operations.length,0);
});
test('environment checks product before writing and reports only confirmed settings',async()=>{
  const action=validateAction({type:'environment',settings:{screen_brightness:180,font_scale:1.1},product:{model:'T13'}});
  let installed=false,product='wrong';
  const runAdb=async(args)=>{
    if(args[3]==='getprop')return {ok:true,stdout:product};
    if(args[4]==='put')installed=true;
    return {ok:true,stdout:args[6]==='screen_brightness'?'180':'1.0'};
  };
  await assert.rejects(execute(android,action,{runAdb,assertCurrent:ok}));
  assert.equal(installed,false);
  product='T13';
  const result=await execute(android,action,{runAdb,assertCurrent:ok});
  assert.equal(result.ok,false);
  assert.deepEqual(result.applied,['screen_brightness']);
});
test('native control lookup is unique, geometry export omits text and password fields',()=>{
  const line='<node resource-id="lab:id/action" text="hello…" bounds="[20,80][60,120]" enabled="true"/>';
  assert.deepEqual(matchControl(line,'lab:id/action'),[40,100]);
  assert.throws(()=>matchControl(line+line,'lab:id/action'));
  assert.throws(()=>matchControl(line.replace('true','false'),'lab:id/action'));
  const layout=publicLayout(line+line.replace('enabled','password'),200,200);
  assert.deepEqual(layout,[{id:'lab:id/action',x:.2,y:.5,length:6,truncated:true}]);
});
test('APK batch asks once, stops on the first failure, and refuses a file changed during review',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'studio-batch-'));
  const names=['one','two','three'].map(name=>join(directory,name+'.apk'));
  t.after(async()=>{for(const name of names)await unlink(name);await rmdir(directory);});
  const packages=[];
  for(const path of names){
    await writeFile(path,'fixture');
    const file=await stat(path);
    packages.push({path,size:file.size,modified:file.mtimeMs});
  }
  const request={targets:[android],action:{type:'install'},packages};
  let calls=0,approvals=0;
  const api=testApi({approve:()=>{approvals++;return true;},install:async()=>({ok:++calls===1})});
  const output=await api.apply(request,ok);
  assert.equal(approvals,1);assert.equal(calls,2);
  assert.deepEqual(output.results[0].applied,[0]);
  const stale=testApi({approve:async()=>{await writeFile(names[0],'changed fixture');return true;},install:()=>{calls++;}});
  const after=await stale.apply(request,ok);
  assert.equal(after.results[0].ok,false);assert.equal(calls,2);
});
test('wall stream handles rotation, caller ownership, backpressure, teardown and oversized output',async()=>{
  assert.equal(previewSize('Physical size: 1080x1920\nSurfaceOrientation: 1',false),'640x368');
  let child,disconnect,kills=0;
  const manager=createVideoSessions({
    resolve:()=>android,adb:async()=>({stdout:'Physical size: 1920x1080'}),
    change:handler=>{disconnect=handler;return ()=>{};},
    spawn:(_args,options)=>{
      assert.equal(options.deviceRef,android);
      child=new EventEmitter();child.stdout=new PassThrough();child.kill=()=>{kills++;};
      return child;
    },
  });
  const owner={},open=()=>manager.handle(owner,ok,{method:'start',binding:android});
  const first=await open();
  const next={method:'next',id:first.id};
  assert.equal((await manager.handle({},ok,next)).ok,false);
  const reading=manager.handle(owner,ok,next);
  child.stdout.write(Buffer.from('abc'));
  assert.equal((await reading).data.toString(),'abc');
  const waiting=manager.handle(owner,ok,next);
  disconnect(android);
  assert.equal((await waiting).ok,false);
  assert.equal(kills,1);
  const second=await open();
  child.stdout.write(Buffer.alloc(640*1024));
  assert.equal((await manager.handle(owner,ok,{...next,id:second.id})).ok,false);
  manager.cleanup();
  assert.equal(kills,2);
});
