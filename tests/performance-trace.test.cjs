const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {sample}=require('./helpers/perfetto-sample.cjs');
const {parseTrace}=require('../electron/lib/performance-trace-parser.cjs');
const {createTraceService, probeResult, traceConfig}=require('../electron/lib/performance-trace.cjs');

test('AC-21-1: native binary fixture tracks first launches, main-thread waits, scheduler delay, I/O, dropped frame and RSS change',t=>{
  const raw=sample(), report=parseTrace(raw,{scene:'launch'});
  const item=kind=>report.events.find(row=>row.kind===kind);
  assert.equal(report.clock,'device-boot');
  assert.equal(item('launch').startMs,100);assert.equal(item('launch').durationMs,2100);
  assert.equal(item('boot').durationMs,800);
  assert.equal(item('main-wait').durationMs,250);
  assert.equal(item('cpu-delay').durationMs,50);
  assert.equal(item('io').count,9);
  assert.equal(item('drop').durationMs,50);
  assert.equal(item('memory').deltaKiB,32768);
  assert.equal(item('frame').durationMs,60);
  assert.equal(report.events.every(e=>e.offset>=0&&e.offset<raw.length&&e.pid===11),true);
  const context=parseTrace(raw,{scene:'frames',focus:item('drop')});
  assert.ok(context.events.some(e=>e.kind==='drop'&&e.startMs===4000));
  t.diagnostic(JSON.stringify({bytes:raw.length,events:report.events}));
});
const good={sdk:34,sources:'linux.ftrace linux.process_stats android.surfaceflinger.frametimeline',writable:true,bootWritable:true,
  freeKiB:512*1024,hostFreeKiB:512*1024,load:0.4,cores:8};
const busyBoard={...good,sdk:37,freeKiB:211430*1024,load:17.12,cores:7};
const hardFailures=[[{sdk:24},'unsupported'],[{sources:''},'sources'],[{writable:false},'permission'],
  [{freeKiB:1},'storage'],[{hostFreeKiB:1},'storage']];
test('AC-21-2: load only recommends a duration; missing load or CPU count does not block Perfetto',()=>{
  for(const [load,cores,level,seconds] of [
    [0,8,'low',30],[5.99,8,'low',30],[6,8,'normal',10],[11.99,8,'normal',10],
    [12,8,'high',5],[17.12,7,'high',5],[NaN,7,'unknown',10],[1,0,'unknown',10],[-1,8,'unknown',10]
  ]) {
    const status=probeResult({...good,load,cores},'frames');
    assert.deepEqual([status.ready,status.issues,status.loadLevel,status.recommendedSeconds],
      [true,[],level,seconds],load+' / '+cores);
  }
  assert.equal(probeResult(busyBoard,'boot').recommendedSeconds,10);
});
test('AC-21-2: OS, permission, sources, storage and time limits still apply under high load',()=>{
  for(const [patch,code] of hardFailures) {
    const status=probeResult({...busyBoard,...patch},'launch');
    assert.equal(status.ready,false);assert.deepEqual(status.issues,[code]);
  }
  assert.equal(probeResult(good,'launch').ready,true);
  for(const scene of ['boot','launch','ui','frames','memory','anr']){
    const config=traceConfig(scene,10,good.sources);
    assert.match(config,/duration_ms: 10000/);assert.match(config,/linux\.ftrace/);
    assert.doesNotMatch(config,/logcat|heapprofd/);
  }
  assert.throws(()=>traceConfig('launch',10000,good.sources));
});
async function make(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'perfetto-review-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const state={generation:1,probe:good,actions:[],offline:false};
  const device={
    bind:()=>({id:'A',generation:state.generation,transport:'adb',transportId:'1'}),
    probe:async()=>state.probe, begin:async job=>state.actions.push('begin:'+job.scene),
    stop:async()=>state.actions.push('stop'), read:async(_job,offset)=>{if(state.offline)throw Error('offline');return sample().subarray(offset);},
    release:async()=>state.actions.push('release')
  };
  const service=createTraceService({device,root,parse:async(data,options)=>parseTrace(data,options),autoPoll:false});
  t.after(()=>service.cleanup());
  return {state,service,root};
}
test('AC-21-2: high-load frame tracing still requires consent and keeps the chosen 10 seconds',async t=>{
  const {service,state}=await make(t);
  const request={deviceId:'A',scene:'frames',seconds:10};
  state.probe=busyBoard;
  const inspected=await service.check(request);
  assert.equal(inspected.ready,true);
  assert.equal(inspected.recommendedSeconds,5);
  assert.ok(inspected.token);
  await assert.rejects(service.start({token:inspected.token,accepted:false}),{code:'consent'});
  const {token}=await service.check(request);
  assert.deepEqual(state.actions,[]);
  const job=await service.start({token,accepted:true});
  assert.equal(job.status,'recording');
  assert.equal(job.seconds,10);
  assert.deepEqual(state.actions,['begin:frames']);
});
test('AC-21-2: a load spike between check and start is allowed but hard failures are rechecked',async t=>{
  const {service,state}=await make(t);
  const request={deviceId:'A',scene:'ui',seconds:20};
  for(const [patch,code] of hardFailures){
    state.probe=good;
    const {token}=await service.check(request);
    state.probe={...busyBoard,...patch};
    await assert.rejects(service.start({token,accepted:true}),{code});
  }
  assert.deepEqual(state.actions,[]);
  state.probe=good;
  const {token}=await service.check(request);
  state.probe=busyBoard;
  const job=await service.start({token,accepted:true});
  assert.equal(job.seconds,20);
  assert.deepEqual(state.actions,['begin:ui']);
});
test('AC-21-2/3: no start before consent, no reboot on refusal, stale bindings blocked, interrupted capture retains verified prefix',async t=>{
  const {service,state}=await make(t);
  const request={deviceId:'A',scene:'boot',seconds:10};
  const boot=await service.check(request);
  await assert.rejects(service.start({token:boot.token,accepted:true}));
  assert.equal(state.actions.length,0);
  const check=await service.check({...request,scene:'launch'});
  state.generation++;
  await assert.rejects(service.start({token:check.token,accepted:true}));
  assert.equal(state.actions.length,0);
  const next=await service.check({...request,scene:'frames'});
  const job=await service.start({token:next.token,accepted:true});
  await service.poll(job.id);
  state.offline=true;
  const result=await service.poll(job.id);
  assert.equal(result.status,'interrupted');
  assert.ok(result.summary.events.length);
  assert.equal(result.bytes,sample().length);
  assert.equal((await service.list())[0].id,job.id);
  const replay=await service.detail({id:job.id,event:0});
  assert.ok(replay.events.length);
  assert.equal(state.actions.some(value=>value.includes('reboot')),false);
});

test('actual dedicated performance worker decodes native packets, unknown clocks and corrupt trailing fragments without blocking normal sampling',async t=>{
  const {parseInWorker}=require('../electron/lib/performance-trace-ipc.cjs');
  const {field}=require('./helpers/perfetto-sample.cjs');
  const file=require.resolve('../electron/lib/performance-worker.cjs');
  const raw=Buffer.concat([sample(),field(1,field(58,128)),Buffer.from([10,255])]);
  const start=performance.now();
  let ticks=0;const timer=setInterval(()=>ticks++,5);t.after(()=>clearInterval(timer));
  const result=await parseInWorker(file,raw,{scene:'frames'});
  assert.equal(result.clipped,true);
  assert.equal(result.clock,'unknown');
  assert.equal(result.alignedToHost,false);
  assert.ok(result.events.find(row=>row.kind==='drop'));
  assert.ok(ticks>0);
  t.diagnostic(JSON.stringify({workerMs:performance.now()-start,heartbeat:ticks}));
  await assert.rejects(parseInWorker(file,Buffer.from('not a trace'),{scene:'ui'}));
});

test('AC-21-2: stop is id-bound; persisted event links reject altered raw material and arbitrary names',async t=>{
  const {service,state,root}=await make(t);
  const {token}=await service.check({deviceId:'A',scene:'ui',seconds:10});
  const job=await service.start({token,accepted:true});
  await assert.rejects(service.poll('different',true));
  const result=await service.poll(job.id,true);
  assert.equal(result.status,'stopped');
  assert.equal(result.bytes,sample().length);
  assert.deepEqual(state.actions,['begin:ui','stop']);
  assert.equal(await service.reveal(job.id),path.join(root,job.id+'.pftrace'));
  await fs.appendFile(await service.reveal(job.id),'changed');
  await assert.rejects(service.detail({id:job.id,event:0}));
  await assert.rejects(service.reveal('../other'));
  assert.equal((await service.detail({id:job.id})).summary.scene,'ui');
});

test('Android binary reads keep byte offsets and native CRLF; unavailable load does not shift disk or permission fields',async()=>{
  const {createTraceDevice}=require('../electron/lib/performance-trace-device.cjs');
  const ref={id:'A',transport:'adb',generation:2,transportId:'13'};
  const trace=Buffer.from([10,13,10,0,255,13,10,10]);
  const dev=createTraceDevice({resolveDeviceRef:()=>ref,userData:os.tmpdir(),runAdb:async(args,opts)=>{
    if(args.at(-1)==='perfetto --query')return {ok:true,stdout:good.sources};
    if(args.at(-1).startsWith('getprop ro.build'))return {ok:true,stdout:'37\n\n\n/dev/data 500000 10000 490000 1% /data\nwritable\n'};
    assert.equal(opts.deviceRef,ref);
    assert.equal(opts.encoding,'buffer');
    assert.equal(args[2],'exec-out');
    const from=Number(args[3].match(/tail -c \+(\d+)/)[1])-1;
    return {ok:true,stdout:trace.subarray(from,from+4)};
  }});
  const checked=probeResult(await dev.probe(ref,'frames'),'frames');
  assert.equal(checked.ready,true);
  assert.equal(checked.loadLevel,'unknown');
  const job={ref,scene:'frames',id:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'};
  const first=await dev.read(job,0);
  assert.deepEqual(Buffer.concat([first,await dev.read(job,first.length)]),trace);
});

test('AC-21-3: Android adapter uses only its own detached session, no root or reboot and no matching arbitrary commands',async t=>{
  const {createTraceDevice}=require('../electron/lib/performance-trace-device.cjs');
  const calls=[];
  const ref={id:'A',transport:'adb',generation:1,transportId:'12'};
  const device=createTraceDevice({resolveDeviceRef:()=>ref,userData:os.tmpdir(),runAdb:async(args,options)=>{
    calls.push(args);
    assert.equal(options.deviceRef,ref);
    let stdout='';const cmd=args.at(-1);
    if(cmd.startsWith('getprop ro.build'))stdout='34\n8\n0.25 0.40 0.20 7/120\n/dev/block/device 1000000 200000 800000 20% /data\nwritable\n';
    if(cmd==='perfetto --query')stdout=good.sources;
    if(cmd.startsWith('tail -c'))stdout=sample();
    return {ok:true,stdout};
  }});
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'trace-adapter-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const service=createTraceService({root,device,parse:parseTrace,autoPoll:false});
  const request={scene:'launch',seconds:5,deviceId:'A'};
  const inspected=await service.check(request);
  assert.equal(inspected.ready,true);
  assert.equal(calls.length,2);
  const job=await service.start({token:inspected.token,accepted:true});
  const stopped=await service.poll(job.id,true);
  assert.equal(stopped.status,'stopped');
  assert.ok(calls.some(call=>call.at(-1).includes('--detach='+job.id)));
  assert.ok(calls.some(call=>call.at(-1).includes('--attach='+job.id+' --stop')));
  assert.ok(!calls.some(call=>/reboot|root|setprop|pkill/.test(call.join(' '))));
  t.diagnostic(JSON.stringify({inspectionCalls:2,totalCalls:calls.length,reboots:0,realDevice:false}));
});
test('AC-21-3: approved boot setup waits for the same board to be manually restarted; no reboot/elevation command is issued',async t=>{
  const {createTraceDevice}=require('../electron/lib/performance-trace-device.cjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'trace-boot-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const calls=[];
  let boot='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',serial='fixture-serial',config='';
  const digest=data=>require('node:crypto').createHash('sha256').update(data).digest('hex');
  const device=createTraceDevice({userData:os.tmpdir(),resolveDeviceRef:()=>({id:'A',transport:'adb',transportId:'12'}),
    runAdb:async args=>{
      const cmd=args.at(-1);calls.push(cmd);
      let stdout='';
      if(cmd.startsWith('getprop ro.build'))stdout='34\n8\n0.25 0.40 0.20 7/120\n/dev/block/device 1000000 200000 800000 20% /data\nwritable\n';
      if(cmd.startsWith('getprop ro.boot'))stdout=serial+'\n'+boot+'\n90.00 45.00';
      if(cmd==='perfetto --query')stdout=good.sources;
      if(cmd.startsWith('set -C'))config=cmd.match(/printf '%s' '([\s\S]+)' >/)[1];
      if(cmd.startsWith('sha256sum'))stdout=digest(cmd.includes('.pbtxt')?config:sample())+'  file';
      if(cmd.startsWith('tail -c'))stdout=sample();
      return {ok:true,stdout};
    }});
  const service=createTraceService({root,device,parse:parseTrace,autoPoll:false});
  const check=await service.check({deviceId:'A',scene:'boot',seconds:10});
  assert.equal(calls.some(call=>call.includes('setprop')),false);
  const job=await service.start({token:check.token,accepted:true,bootApproved:true});
  assert.equal(job.status,'waiting-reboot');
  await assert.rejects(service.poll(job.id),{code:'waiting'});
  boot='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  serial='wrong-serial';
  await assert.rejects(service.poll(job.id),{code:'changed'});
  serial='fixture-serial';
  const result=await service.poll(job.id);
  assert.equal(result.status,'completed');
  assert.equal(result.digest,digest(sample()));
  assert.ok(!calls.some(command=>/reboot|root|su\s/.test(command)));
  t.diagnostic(JSON.stringify({sha256:result.digest,bytes:result.bytes,reboots:0,realDevice:false}));
});
