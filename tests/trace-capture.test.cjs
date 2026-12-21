'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {targetProfile}=require('../electron/lib/performance-trace-target.cjs');
const {probeResult,traceConfig,createTraceService}=require('../electron/lib/performance-trace.cjs');
const {parseTrace}=require('../electron/lib/performance-trace-parser.cjs');
const {sample}=require('./helpers/perfetto-sample.cjs');
const {startJoint}=require('../electron/lib/performance-trace-joint.cjs');
const {watchTrigger,triggerSignal}=require('../electron/lib/performance-trace-trigger.cjs');

const profile=['AOSP TV','platform/board:15/build','__display','8333333','Physical size: 3840x2160','__focus',
  'mCurrentFocus=Window{fab u0 com.fixture/.Main}','__process',' PID NAME','11 com.fixture','12 com.fixture:service','13 other.package'];
const raw={sdk:34,target:targetProfile(profile),proof:{assetKey:'A'},sources:'linux.ftrace linux.perf android.heapprofd android.surfaceflinger.frametimeline',
  freeKiB:200000,hostFreeKiB:200000,writable:true,load:2,cores:8};
const request={scene:'ui',seconds:10,deviceId:'A'};
async function setup(t,extras={}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'trace-capture-'));
  const state={now:500000,raw,actions:[],config:''};
  const device={bind:id=>({id,transport:'adb',generation:5,transportId:23,serverSession:'one'}),
    probe:async()=>state.raw,version:async()=>'721',begin:async job=>{state.actions.push('begin');state.config=job.config;},
    stop:async()=>state.actions.push('stop'),read:async(job,offset)=>sample().subarray(offset),release:async()=>state.actions.push('release')};
  const service=createTraceService({root,device,parse:parseTrace,autoPoll:false,now:()=>state.now,...extras});
  t.after(async()=>{await service.cleanup();await fs.rm(root,{recursive:true,force:true});});
  return {state,device,service};
}
test('02 detect package, unambiguous process and screen mode, not a fabricated fallback',()=>{
  assert.deepEqual(raw.target,{model:'AOSP TV',firmware:'platform/board:15/build',packageName:'com.fixture',
    foregroundPackage:'com.fixture',targetPid:11,resolution:'3840x2160',refreshHz:120});
  assert.equal(targetProfile(profile,'other.package').targetPid,13);
  assert.equal(targetProfile([...profile,'17 com.fixture']).targetPid,undefined);
  assert.equal(targetProfile(profile,'',true).packageName,'');
  assert.deepEqual(targetProfile([]),{});
});
test('02 scope app tags, Binder, CPU and optional profile sources, reject shell text',()=>{
  const options={packageName:'com.fixture',stacks:true,heap:true};
  assert.throws(()=>traceConfig('ui',10,raw.sources,{packageName:'abc";id'}),{code:'invalid'});
  assert.equal(probeResult({...raw,sources:'linux.ftrace'},'ui',options).ready,false);
  const config=traceConfig('ui',10,raw.sources,options);
  for(const key of ['atrace_apps: "com.fixture"','binder_transaction','cpu_frequency','linux.perf','android.heapprofd','frametimeline'])assert.ok(config.includes(key));
  assert.doesNotMatch(traceConfig('ui',10,raw.sources),/linux\.perf|android\.heapprofd/);
});
test('02 recheck auto target after consent and preserve observed fields on disk',async t=>{
  const {state,service}=await setup(t);
  const inspected=await service.check(request);
  state.raw={...raw,target:targetProfile(profile,'other.package')};
  await assert.rejects(service.start({token:inspected.token,accepted:true}),{code:'changed'});
  assert.deepEqual(state.actions,[]);
  state.raw=raw;
  const {token}=await service.check(request);
  const job=await service.start({token,accepted:true});
  state.now+=12000;
  await service.poll(job.id);
  const stored=await service.detail({id:job.id});
  assert.deepEqual([stored.packageName,stored.targetPid,stored.refreshHz,stored.sdk,stored.appVersion],['com.fixture',11,120,34,'721']);
  assert.match(state.config,/atrace_apps: "com.fixture"/);
});
test('02 automatic duration is part of consent; manual and retest duration survive changing load',async t=>{
  const {state,service}=await setup(t);
  const checked=await service.check({...request,autoSeconds:true});
  assert.equal(checked.seconds,30);
  state.raw={...raw,load:100};
  const initial=await service.start({...checked,accepted:true});
  assert.equal(initial.seconds,30);
  state.now+=32000;
  const report=await service.poll(initial.id);
  const fresh=await service.check({...request,autoSeconds:true});
  assert.equal(fresh.seconds,5);
  const manual=await service.check({...request,seconds:20});
  assert.equal(manual.seconds,20);
  const repeat=await service.start({...await service.retest(report),accepted:true});
  assert.equal(repeat.seconds,30);
});
test('23 joint capture requires consent, shares the exact binding, stops and links only its own recording',async t=>{
  const log=[];
  const provider={hasActive:()=>false,getService:()=>({
    async start(args,origin){log.push({args,origin});return {ok:true,session:{id:'mine'}};},
    async stop({id}){log.push(id);return {ok:true,session:{status:'completed'}};}
  })};
  const {service,state}=await setup(t,{startJoint:job=>startJoint(job,provider)});
  const joint={...request,options:{joint:true}};
  await assert.rejects(service.start({token:(await service.check(joint)).token,accepted:false}),{code:'consent'});
  assert.deepEqual(log,[]);
  const job=await service.start({token:(await service.check(joint)).token,accepted:true});
  assert.deepEqual(log[0].args.selection,{video:true,logs:true,performance:true});
  assert.equal(log[0].args.binding.generation,5);
  assert.equal(log[0].origin.traceId,job.id);
  state.now+=12000;
  await service.poll(job.id);
  const row=await service.detail({id:job.id});
  assert.equal(row.reproductionId,'mine');
  assert.equal(row.jointPartial,false);
  assert.deepEqual(log.slice(1),['mine']);
});
test('23 failed startup rolls back joint session and never interrupts an unrelated recorder',async t=>{
  const stops=[];
  const {service,device}=await setup(t,{startJoint:async()=>({id:'mine',stop:async()=>stops.push('mine')})});
  await assert.rejects(startJoint({}, {hasActive:()=>true}),{code:'busy'});
  device.begin=async()=>{throw Error('detached');};
  await assert.rejects(service.start({token:(await service.check({...request,options:{joint:true}})).token,accepted:true}));
  assert.deepEqual(stops,['mine']);
  assert.equal(service.state(),null);
});
test('25 opt-in trigger saves a single incident after 2s, not log text, unrelated or stale events',async t=>{
  const log=[];
  const open=(deviceId,handlers,ref)=>{
    assert.equal(ref.id,deviceId);
    log.push(handlers);
    return {stop(){log.push('stop');}};
  };
  const {service,state}=await setup(t,{watchTrigger:(job,fire)=>watchTrigger(job,fire,open)});
  const job=await service.start({token:(await service.check(request)).token,accepted:true});
  assert.deepEqual(log,[]);
  await service.poll(job.id,true);
  state.actions=[];
  const {token}=await service.check({...request,options:{trigger:true}});
  const recording=await service.start({token,accepted:true});
  log[0].onLog({text:'fake Choreographer: Skipped 90 frames!'});
  assert.equal(service.state().trigger,undefined);
  log[0].onLog({kind:'anr',text:'private'});
  log[0].onLog({kind:'crash'});
  state.now+=1999;
  assert.equal((await service.poll(recording.id)).status,'recording');
  state.now++;
  const row=await service.poll(recording.id);
  assert.deepEqual(row.trigger,{kind:'anr',at:500000});
  assert.equal(row.status,'completed');
  assert.equal(log[1],'stop');
  assert.deepEqual(state.actions,['begin','stop','release']);
  assert.doesNotMatch(JSON.stringify(row),/private/);
  const line='12-01 15:01:02.777 123 124 I Choreographer: Skipped 30 frames!';
  assert.equal(triggerSignal({text:line}),'jank');
  assert.equal(triggerSignal({text:line.replace('30','29')}),undefined);
});
test('26 simulate 2 hours: bounded ring, no repeated reads and stop retrieves the tail once',async t=>{
  const {service,state,device}=await setup(t);
  const options={rolling:true};
  assert.throws(()=>traceConfig('ui',7201,raw.sources,options),{code:'invalid'});
  for(const other of ['joint','heap','stacks'])assert.throws(()=>traceConfig('ui',60,raw.sources,{...options,[other]:true}),{code:'invalid'});
  let reads=0;
  device.read=async()=>{reads++;return sample();};
  const {token}=await service.check({...request,seconds:7200,options});
  const job=await service.start({token,accepted:true});
  assert.match(state.config,/size_kb: 12288 fill_policy: RING_BUFFER/);
  assert.match(state.config,/max_file_size_bytes: 33554432/);
  assert.match(state.config,/clear_period_ms: 5000/);
  for(let i=0;i<2400;i++){
    state.now+=3000;
    await service.poll(job.id);
  }
  assert.equal(reads,0);
  state.now+=1400;
  const result=await service.poll(job.id);
  assert.equal(result.status,'completed');
  assert.equal(reads,1);
  assert.equal(result.bytes,sample().length);
});
test('26 rolling sessions can be saved manually or via a one-shot signal',async t=>{
  let fire;
  const {service,state}=await setup(t,{watchTrigger:(_job,trigger)=>{fire=trigger;return {stop(){}};}});
  for(const trigger of [true,false]){
    state.actions=[];
    const {token}=await service.check({...request,seconds:300,options:{rolling:true,trigger}});
    const job=await service.start({token,accepted:true});
    if(trigger)fire('jank');
    state.now+=2000;
    const row=await service.poll(job.id,!trigger);
    assert.equal(row.status,trigger?'completed':'stopped');
    assert.ok(row.summary.eventCount);
    assert.deepEqual(state.actions,['begin','stop','release']);
  }
});
test('27 retest verifies original device, source, package and configuration before recreating a session',async t=>{
  const {service,state,device}=await setup(t);
  const {token}=await service.check({...request,options:{heap:true}});
  const job=await service.start({token,accepted:true});
  state.now+=11000;
  const row=await service.poll(job.id);
  const config=state.config;
  assert.equal(row.canRetest,true);
  assert.equal(row.proof,undefined);
  for(const change of [{deviceId:'B'},{packageName:'other.package'},{digest:'changed'},{binding:{...device.bind('A'),generation:8}}])
    await assert.rejects(service.retest({...row,...change}),{code:'changed'});
  const retry=async()=>service.start({...await service.retest(row),accepted:true});
  state.raw={...raw,proof:{assetKey:'B'}};
  await assert.rejects(retry(),{code:'changed'});
  state.raw={...raw,sources:raw.sources+' linux.process_stats'};
  await assert.rejects(retry(),{code:'changed'});
  state.raw=raw;
  await assert.rejects(service.start({...await service.retest(row),accepted:false}),{code:'consent'});
  const after=await retry();
  assert.equal(after.baselineId,row.id);
  assert.equal(state.config,config);
  assert.equal(after.capture.heap,true);
  assert.equal(state.actions.filter(action=>action==='begin').length,2);
});
test('26 shutdown closes the trigger reader and owned long trace even when launch is still pending',async t=>{
  let reads=0;
  const {service,state,device}=await setup(t,{watchTrigger:()=>({stop(){reads++;}})});
  const requestLong={...request,seconds:7200,options:{rolling:true,trigger:true}};
  await service.start({token:(await service.check(requestLong)).token,accepted:true});
  await service.cleanup();
  assert.deepEqual(state.actions,['begin','stop']);
  assert.equal(reads,1);
  const gate=Promise.withResolvers(),entered=Promise.withResolvers();
  device.begin=async()=>{entered.resolve();await gate.promise;};
  const start=service.start({token:(await service.check(requestLong)).token,accepted:true});
  await entered.promise;
  const drain=service.cleanup();
  gate.resolve();
  await assert.rejects(start,{code:'changed'});
  await drain;
  assert.deepEqual(state.actions,['begin','stop','stop']);
  assert.equal(reads,1);
});


test('completion never races the atomic report write or device cleanup',async t=>{
  const {state,device,service}=await setup(t);
  const {token}=await service.check(request);
  const job=await service.start({token,accepted:true});
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  device.release=async()=>{started.resolve();await resume.promise;};
  state.now+=13000;
  const pending=service.poll(job.id);
  await started.promise;
  const current=service.state();
  resume.resolve();
  const end=await pending;
  assert.equal(current.status,'processing');
  assert.equal(end.status,'completed');
  assert.equal((await service.summary(job.id)).digest,end.digest);
});


test('captures over 32 MiB drain in bounded pieces and use the file parser rather than the main buffer',async t=>{
  const {state,device,service}=await setup(t,{parse:()=>assert.fail('large capture must stream')});
  const {field,packet}=require('./helpers/perfetto-sample.cjs');
  const padding=packet(4055,999,Buffer.alloc(128*1024));
  const content=Buffer.concat([sample(),...Array(264).fill(padding),packet(9980,2,field(1,field(1,11)))]);
  const offsets=[];
  device.chunkSize=8*1024*1024;
  device.read=async(job,offset)=>{
    offsets.push(offset);
    return content.subarray(offset,offset+device.chunkSize);
  };
  const {token}=await service.check(request);
  const job=await service.start({token,accepted:true});
  state.now+=12000;
  const end=await service.poll(job.id);
  assert.equal(end.status,'completed');
  assert.equal(end.bytes,content.length);
  assert.equal(end.digest,require('node:crypto').createHash('sha256').update(content).digest('hex'));
  assert.deepEqual(offsets,[0,1,2,3,4].map(i=>i*device.chunkSize));
  assert(end.summary.eventCount>0);
});
