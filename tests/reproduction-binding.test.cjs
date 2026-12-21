const test = require('node:test');
const assert = require('node:assert/strict');
const { createReproductionService } = require('../electron/lib/reproduction-session.cjs');
const { compareConditions } = require('../electron/lib/reproduction-insights.cjs');
const { bindTarget, currentTarget, readAppVersion } = require('../electron/lib/reproduction-target.cjs');
const { registerDiscoveredDevices } = require('../electron/lib/device-registry.cjs');

const id='192.0.2.5:5555';
test('unconfirmed discovery expires once, marking the start of the gap rather than the retry deadline',async()=>{
  const {trackCapture}=require('../electron/lib/reproduction-segments.cjs');
  let calls=0,stamp=42;
  const session={deviceId:id};
  const tracker=trackCapture(session,ref(0),{offset:()=>stamp,warn:()=>calls++,currentTarget:()=>{
    throw Object.assign(Error(),{code:'DEVICE_UNCONFIRMED'});
  }});
  const first=tracker.check(),second=tracker.check();
  stamp=1300;
  assert.equal(first,second);
  assert.equal(await first,false);
  assert.equal(session.segments[0].endMs,42);
  assert.equal(session.segments[0].gap,'unknown');
  assert.equal(calls,1);
});
test('a temporary discovery retry pauses input, preserving only the exact same transport', async t=>{
  const {trackCapture}=require('../electron/lib/reproduction-segments.cjs');
  const {startRecordingLog}=require('../electron/lib/recording-log.cjs');
  const {PassThrough}=require('node:stream');
  const {EventEmitter}=require('node:events');
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'capture-guard-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  for(const swapped of [false,true]){
    let target=ref(0),warnings=0;
    const session={deviceId:id};
    const tracker=trackCapture(session,target,{offset:()=>75,warn:()=>warnings++,currentTarget:()=>{
      if(!target)throw Object.assign(Error(),{code:'DEVICE_UNCONFIRMED'});
      return target;
    }});
    const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
    child.kill=()=>child.emit('close',0);
    const log=await startRecordingLog({deviceId:id,videoPath:path.join(dir,String(swapped)+'.mp4'),
      deviceRef:target,isCurrent:tracker.current,recheck:tracker.check},{spawnAdb:()=>child});
    child.stdout.write('line 1');
    target=null;
    child.stdout.write('line 2');
    child.stdout.write('line 3');
    assert.equal(log.info().bytes,6);
    const checking=tracker.check();
    target=swapped?ref(1):ref(0);
    assert.equal(await checking,!swapped);
    await new Promise(r=>setImmediate(r));
    const result=await log.stop();
    assert.equal(await fs.readFile(result.path,'utf8'),swapped?'line 1':'line 1line 2line 3');
    assert.equal(warnings,Number(swapped));
  }
});
const args={deviceId:id,title:'QA',durationMs:60000,selection:{performance:true},packageName:'com.demo'};
const ref=generation=>({id,transport:'adb',generation,serverSession:'main',transportId:String(generation+1),targetKey:id,status:'device'});
const meta=(assetKey='a',firmware='v1')=>({assetKey,firmware,packageName:'com.demo',appVersion:'11'});
const snapshot=packageName=>({fps:{foreground:{packageName}}});

function harness(options={}) {
  const rows=[], sessions=new Map();
  let tick=0, timer, current=ref(0), conditions=meta();
  const store={list:async()=>({sessions:[]}),load:async id=>sessions.get(id),
    save:async s=>sessions.set(s.id,structuredClone(s)),create:async()=>{},
    append:async(id,name,row)=>{rows.push(row);return {bytes:row.offsetMs};}};
  const service=createReproductionService({store,now:()=>10000+tick,monotonic:()=>tick,
    sourceSnapshots:async()=>({items:[],cursors:{}}),
    verifyDevice:async()=>({ref:current,conditions}),currentTarget:()=>current,
    samplePerformance:async (_,target)=>({generation:target.generation}),
    setTimer:callback=>{timer=callback;return {unref(){}};},clearTimer(){},...options});
  return {service,rows,sessions,change:(next,metadata)=>{current=next;conditions=metadata;},
    async advance(delta=6000){tick+=delta;timer();await new Promise(resolve=>setImmediate(resolve));}};
}

test('IDE retest revalidates app and project at capture time and preserves the project label',async()=>{
  const h=harness();
  const initial=await h.service.start({...args,projectName:'Alpha'});
  const {session}=await h.service.stop({id:initial.session.id});
  assert.equal(session.projectName,'Alpha');
  const plan={...args,ideRetest:true,retestOf:session.id,projectName:'Alpha'};
  for(const overrides of [{projectName:'Beta'},{packageName:'com.other'},{packageName:''}])
    assert.equal((await h.service.start({...plan,...overrides})).ok,false);
  const retest=await h.service.start(plan);
  assert.equal(retest.session.projectName,'Alpha');
  await h.service.stop({id:retest.session.id});
});

test('hand capture discards a cross-generation sample and resumes only after identifying the original device',async()=>{
  let replace;
  const h=harness({samplePerformance:async(_,target)=>{replace?.();return {generation:target.generation};}});
  const {session}=await h.service.start(args);
  replace=()=>h.change(ref(1),meta('b'));
  await h.advance();
  replace=undefined;
  await h.advance();
  assert.deepEqual(h.rows.map(r=>r.snapshot.generation),[0]);
  assert.equal(h.sessions.get(session.id).segments[0].gap,'different');
  h.change(ref(2),{});
  await h.advance();
  assert.equal(h.sessions.get(session.id).segments[0].gap,'unknown');
  h.change(ref(3),meta());
  await h.advance();
  const stopped=await h.service.stop({id:session.id});
  assert.deepEqual(h.rows.map(r=>[r.segment,r.snapshot.generation]),[[1,0],[2,3]]);
  assert.equal(stopped.session.status,'partial');
  assert.equal(stopped.session.segments[0].endMs,6000);
  assert.equal(stopped.session.segments[1].startMs,24000);
  assert.ok(stopped.session.warnings.length);
});

test('unavailable identity never permits stitching even if an address is reused',async()=>{
  const h=harness();h.change(ref(0),{});
  const {session}=await h.service.start(args);
  h.change(ref(1),{});
  await h.advance();
  const stopped=await h.service.stop({id:session.id});
  assert.equal(stopped.session.status,'partial');
  assert.equal(stopped.session.segments[0].gap,'unknown');
  assert.equal(h.rows.length,1);
});

test('retaking rejects a different asset, preserves an upgrade and labels missing conditions without guessing',async()=>{
  const h=harness({samplePerformance:async()=>snapshot('com.demo')});
  const {session}=await h.service.start(args);
  const {session:before}=await h.service.stop({id:session.id});
  h.change(ref(2),meta('b'));
  assert.equal((await h.service.start({...args,retestOf:session.id})).ok,false);
  h.change(ref(3),{...meta('a','v2'),appVersion:'12'});
  const repeat=await h.service.start({...args,retestOf:session.id});
  assert.ok(repeat.ok);
  const {session:after}=await h.service.stop({id:repeat.session.id});
  const result=compareConditions(before,after);
  assert.equal(result.comparable,true);
  assert.deepEqual([result.before.firmware,result.after.firmware,result.before.appVersion,result.after.appVersion],['v1','v2','11','12']);
  assert.equal(compareConditions({},after).comparable,false);
  assert.equal(compareConditions({conditions:meta()},after).comparable,false);
  assert.equal(compareConditions(before,{conditions:{...after.conditions,foregroundPackage:''}}).comparable,false);
  assert.equal(compareConditions(before,{conditions:{...after.conditions,appVersion:''}}).comparable,true);
  assert.equal(compareConditions(before,{conditions:{...meta(),packageName:'com.other'}}).comparable,false);
  assert.equal(JSON.stringify(result).includes('assetKey'),false);
});

test('first observed foreground is versioned once; retest retains that target and detects a switch even after returning',async()=>{
  const targets=[],reads=[];
  let foreground='com.demo';
  const h=harness({
    verifyDevice:async(_id,_binding,packageName='')=>{
      targets.push(packageName);
      return {ref:ref(0),conditions:{...meta(),packageName,appVersion:packageName?'12':''}};
    },
    samplePerformance:async()=>snapshot(foreground),
    readAppVersion:async(...values)=>{reads.push(values);return '11';}
  });
  const initial=await h.service.start({...args,packageName:undefined});
  await h.advance();
  const {session:before}=await h.service.stop({id:initial.session.id});
  assert.equal(before.conditions.packageName,'com.demo');
  assert.equal(before.conditions.appVersion,'11');
  foreground='com.other';
  const repeat=await h.service.start({...args,retestOf:before.id,packageName:'com.unrelated'});
  assert.equal(repeat.session.conditions.foregroundPackage,'com.other');
  foreground='com.demo';
  await h.advance();
  const {session:after}=await h.service.stop({id:repeat.session.id});
  assert.deepEqual(targets,['','com.demo']);
  assert.deepEqual(reads,[[id,ref(0),'com.demo']]);
  assert.equal(after.conditions.foregroundPackage,'com.demo');
  assert.equal(after.conditions.foregroundMismatch,'com.other');
  assert.equal(after.conditions.appVersion,'12');
  assert.equal(compareConditions(before,after).comparable,false);
  assert.equal(compareConditions(after,before).comparable,false);
});

test('unknown foreground defers identification, failed version read retains evidence without retrying',async()=>{
  let reads=0,foreground='';
  const h=harness({
    samplePerformance:async()=>snapshot(foreground),
    readAppVersion:async()=>{reads++;throw Error('optional lookup failed');}
  });
  h.change(ref(0),{assetKey:'a'});
  const {session}=await h.service.start({...args,packageName:undefined});
  assert.equal(reads,0);
  foreground='com.demo';
  await h.advance();
  await h.advance();
  const {session:after}=await h.service.stop({id:session.id});
  assert.equal(reads,1);
  assert.equal(h.rows.length,3);
  assert.equal(after.conditions.packageName,'com.demo');
  assert.equal(after.conditions.appVersion,'');
  assert.equal(after.conditions.foregroundUnverified,true);
  assert.equal(compareConditions({conditions:{...meta(),foregroundPackage:'com.demo'}},after).comparable,false);
});

test('transport change during the version read discards the sample and target metadata together',async()=>{
  const h=harness({
    samplePerformance:async()=>snapshot('com.demo'),
    readAppVersion:async()=>{h.change(ref(2),meta('b'));return '99';}
  });
  h.change(ref(0),{assetKey:'a'});
  const {session}=await h.service.start({...args,packageName:undefined});
  assert.deepEqual(session.conditions,{assetKey:'a'});
  assert.equal(h.rows.length,0);
  assert.ok(session.segments[0].gap);
  await h.service.stop({id:session.id});
});

test('optional version lookup accepts only the exact package and rechecks the bound transport',async()=>{
  const target=ref(4),calls=[];
  const resolve=(deviceId,binding)=>{calls.push([deviceId,binding]);return target;};
  const adb=async(command,options)=>{
    assert.deepEqual(command,['-s',id,'shell','cmd package list packages --show-versioncode com.demo']);
    assert.equal(options.deviceRef,target);
    return {ok:true,stdout:'package:com.demo.other versionCode:98\r\npackage:com.demo versionCode:123\r\n'};
  };
  assert.equal(await readAppVersion(id,target,'com.demo',{resolve,adb}),'123');
  assert.deepEqual(calls,[[id,target],[id,target]]);
  assert.equal(await readAppVersion(id,target,'bad;name',{resolve,adb:assert.fail}),'');
  assert.equal(await readAppVersion(id,null,'com.demo',{resolve,adb:assert.fail}),'');
  assert.equal(await readAppVersion(id,target,'com.demo',{resolve,adb:async()=>({ok:true,stdout:'package:com.demo.extra versionCode:99'})}),'');
  const harmony={...target,transport:'hdc'};
  const hdc=async()=>({ok:true,stdout:JSON.stringify({bundleName:'com.demo',versionCode:456})});
  assert.equal(await readAppVersion(id,harmony,'com.demo',{resolve:()=>harmony,hdc}),'456');
});

test('bound log stops accepting stale bytes and resumes with an explicit boundary after same-device recovery',async t=>{
  const {startRecordingLog}=require('../electron/lib/recording-log.cjs');
  const {PassThrough}=require('node:stream');
  const {EventEmitter}=require('node:events');
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'repro-log-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const processes=[];
  const spawnAdb=(_args,opts)=>{
    const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),ref:opts.deviceRef});
    child.kill=()=>child.emit('close',0);processes.push(child);return child;
  };
  const videoPath=path.join(root,'device.mp4');
  let current=true;
  const first=await startRecordingLog({deviceId:id,videoPath,deviceRef:ref(0),isCurrent:()=>current},{spawnAdb});
  processes[0].stdout.write('first');
  current=false;
  processes[0].stdout.write('foreign');
  const result=await first.stop();
  assert.equal(result.bytes,5);
  const second=await startRecordingLog({deviceId:id,videoPath,deviceRef:ref(2),resumeBytes:result.bytes},{spawnAdb});
  processes[1].stdout.write('last');
  const next=await second.stop();
  const text=await fs.readFile(next.path,'utf8');
  assert.equal(text,'first\n--- DEVICE CONNECTION GAP ---\nlast');
  assert.equal(next.bytes,Buffer.byteLength(text));
  assert.deepEqual(processes.map(p=>p.ref.generation),[0,2]);
});

test('registration rejects stale clicks and collector reads hashed proof and actual build on the pinned transport',async()=>{
  const [device]=registerDiscoveredDevices('adb',[ref(1)]);
  const response=['boot=12345678-1234-1234-1234-123456789abc','android=9876543210abcdeb',
    'serial=TEST-SERIAL','board=TEST-BOARD','version=OTA-20261218','app=package:com.demo versionCode:14'].join('\n');
  const request=async (command,options)=>{
    assert.equal(command[1],id);
    assert.equal(options.deviceRef.generation,device.generation);
    return {ok:true,stdout:response};
  };
  const {conditions}=await bindTarget(id,device,'com.demo',{adb:request});
  assert.equal(conditions.appVersion,'14');assert.equal(conditions.firmware,'OTA-20261218');
  assert.match(conditions.assetKey,/^asset:[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(conditions),/TEST-SERIAL|TEST-BOARD|9876543210abcdeb|123456789abc/);
  registerDiscoveredDevices('adb',[ref(2)]);
  assert.throws(()=>currentTarget(id,device),{code:'DEVICE_CHANGED'});
  await assert.rejects(bindTarget(id,device,'com.demo',{adb:assert.fail}),{code:'DEVICE_CHANGED'});
});
