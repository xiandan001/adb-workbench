'use strict';
const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {scenarios}=require('./performance-trace-parser.cjs');
const {needsTraceUpgrade,anomalyPageSize}=require('./performance-trace-anomaly.mjs');
const {createTracePages,anomalyTotal}=require('./performance-trace-pages.cjs');
const {stageMaterial,removeMaterial}=require('./performance-trace-material.cjs');
const {tr,getLocale}=require('./localization.cjs');
const {importName,runTraceFile,displayName}=require('./performance-trace-import.cjs');
const {captureOptions,publicTarget}=require('./performance-trace-target.cjs');
const MIB=1024*1024;
// The service stops before a whole packet would cross the limit. Allocate
// enough for a busy panel, leaving room for the system on both hosts.
function captureBudget(seconds,rolling,storage){
  if(rolling)return 32*MIB;
  const available=Math.min(storage?.freeKiB??Infinity,storage?.hostFreeKiB??Infinity);
  const max=Math.max(32,Math.floor(available/1024/16)*16-32);
  return Math.min(max,Math.ceil(seconds/5)*32)*MIB;
}
function shortCapture(job){
  if(job.bytes>=job.limitBytes)return true;
  if(job.capture.rolling||job.trigger||job.stop||!job.summary||job.limitBytes-job.bytes>256*1024)return false;
  const span=job.summary.endMs-job.summary.startMs;
  return Number.isFinite(span)&&span>=0&&span<job.seconds*900&&job.seconds*1000-span>1000;
}
const validId=id=>typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const fail=code=>{throw Object.assign(Error(code),{code});};
const sha=buffer=>createHash('sha256').update(buffer).digest('hex');
const validScene=scene=>Object.hasOwn(scenarios,scene);
const maxSeconds=(scene,options)=>scene==='boot'?60:options?.rolling?7200:30;
function probeResult(value,scene,options={}) {
  const issues=[];
  const sources=['linux.ftrace','linux.process_stats','linux.sys_stats','android.surfaceflinger.frametimeline','linux.perf','android.heapprofd','android.input.inputevent'].filter(name=>value.sources?.includes(name));
  if(!Number.isInteger(value.sdk)||value.sdk<(scene==='boot'?30:29))issues.push('unsupported');
  if(!sources.includes('linux.ftrace') || scene==='memory'&&!sources.includes('linux.process_stats'))issues.push('sources');
  const target=value.target?.packageName||options.packageName;
  if((options.stacks&&(!target||value.sdk<31||!sources.includes('linux.perf')))||
      (options.heap&&(!target||!sources.includes('android.heapprofd'))))issues.push('sources');
  if(!value.writable || scene==='boot'&&!value.bootWritable)issues.push('permission');
  if(!(value.freeKiB>=65536 && value.hostFreeKiB>=65536))issues.push('storage');
  // Load is a symptom we want to capture, not a prerequisite for recording.
  const ratio=Number.isFinite(value.load)&&value.load>=0&&Number.isInteger(value.cores)&&value.cores>0
    ? value.load/value.cores : null;
  const loadLevel=ratio===null?'unknown':ratio>=1.5?'high':ratio<0.75?'low':'normal';
  const recommendedSeconds=loadLevel==='low'?30:loadLevel==='high'&&scene!=='boot'?5:10;
  return {...value.target,scene,sdk:value.sdk,sources,issues,ready:issues.length===0,freeKiB:value.freeKiB,
    load:value.load,cores:value.cores,loadLevel,recommendedSeconds:options.rolling?300:recommendedSeconds,maxSeconds:maxSeconds(scene,options)};
}
function traceConfig(scene,seconds,sources,input) {
  const {packageName,stacks,heap,rolling}=captureOptions(input,scene);
  if(!validScene(scene)||!Number.isInteger(seconds)||seconds<(rolling?60:5)||seconds>maxSeconds(scene,{rolling}))fail('invalid');
  const categories=['am','wm','view','gfx','dalvik','input','hal','binder_driver','sync','freq','idle',...(scene==='boot'?['res','pm','ss']:[])];
  // Detached sessions require write_into_file. Perfetto aligns writes to clock
  // boundaries; at most one periodic and one final 12 MiB drain fit in 32 MiB.
  const lines=['buffers { size_kb: '+(rolling?12288:16384)+' fill_policy: RING_BUFFER }','duration_ms: '+seconds*1000,
    'write_into_file: true',...(rolling?['file_write_period_ms: 86400000','incremental_state_config { clear_period_ms: 5000 }']:
      ['file_write_period_ms: 1000','flush_period_ms: 1000']),'max_file_size_bytes: '+captureBudget(seconds,rolling,input?.storage),
    'data_sources { config { name: "linux.ftrace" ftrace_config {',
    'ftrace_events: "sched/sched_switch"','ftrace_events: "sched/sched_waking"','ftrace_events: "ftrace/print"',
    ...['block/block_rq_issue','block/block_rq_complete','sched/sched_wakeup','power/cpu_frequency','power/cpu_idle',
      'binder/binder_transaction','binder/binder_transaction_received','power/gpu_frequency','thermal/thermal_temperature']
      .map(name=>'ftrace_events: "'+name+'"'),
    ...categories.map(name=>'atrace_categories: "'+name+'"'),...(packageName?['atrace_apps: "'+packageName+'"']:[]),'} } }'];
  // Only request dispatcher timing for the selected target. No raw input,
  // pointer coordinates, key codes, secure windows or active IME sessions.
  if(packageName&&input?.sdk>=35&&sources.includes('android.input.inputevent')){
    lines.push('data_sources { config { name: "android.input.inputevent" android_input_event_config {',
      'mode: TRACE_MODE_USE_RULES',
      'rules { match_any_packages: "'+packageName+'" match_secure: false match_ime_connection_active: false trace_level: TRACE_LEVEL_REDACTED }',
      'trace_dispatcher_input_events: true trace_dispatcher_window_dispatch: true',
      '} } }');
  }
  if(stacks&&packageName&&sources.includes('linux.perf'))lines.push('data_sources { config { name: "linux.perf" perf_event_config { timebase { counter: SW_CPU_CLOCK frequency: 49 } callstack_sampling { scope { target_cmdline: "'+packageName+'" } } } } }');
  if(heap&&packageName&&sources.includes('android.heapprofd'))lines.push('data_sources { config { name: "android.heapprofd" heapprofd_config { sampling_interval_bytes: 4096 process_cmdline: "'+packageName+'" } } }');
  if (sources.includes('linux.process_stats'))lines.push('data_sources { config { name: "linux.process_stats" process_stats_config { scan_all_processes_on_start: true proc_stats_poll_ms: 1000 } } }');
  if(sources.includes('linux.sys_stats')&&input?.sdk>=35)lines.push('data_sources { config { name: "linux.sys_stats" sys_stats_config { cpufreq_period_ms: 1000 thermal_period_ms: 2000 meminfo_period_ms: 2000 } } }');
  if (sources.includes('android.surfaceflinger.frametimeline'))lines.push('data_sources { config { name: "android.surfaceflinger.frametimeline" } }');
  return lines.join('\n');
}

function createTraceService({root,device,parse,autoPoll=true,now=Date.now,startJoint=require('./performance-trace-joint.cjs').startJoint,
  watchTrigger=require('./performance-trace-trigger.cjs').watchTrigger}) {
  const pages=createTracePages(root);
  let active=null,probe=null,last=null,timer,checking=0,editing=false,preparing;
  const filename=(id,ext)=>{if(!validId(id))fail('invalid');return path.join(root,id+ext);};
  const same=(a,b)=>a.id===b.id&&a.generation===b.generation&&a.transportId===b.transportId&&a.serverSession===b.serverSession;
  async function stopOwned(job) {
    if(!same(job.ref,device.bind(job.deviceId)))fail('changed');
    return job.stopping||=device.stop(job);
  }
  const publicJob=job=>job&&({id:job.id,deviceId:job.deviceId,scene:job.scene,seconds:job.seconds,status:job.status,
    ...publicTarget(job),
    ...(job.correlation&&job.source!=='import'&&job.summary?.clock==='device-boot'&&{correlation:job.correlation}),
    ...(job.source==='import'&&{source:'import',fileName:displayName(job.fileName)}),
    startedAt:job.startedAt,bytes:job.bytes,...(job.reason&&{reason:job.reason}),...(job.summary&&{summary:job.summary}),...(job.digest&&{digest:job.digest})});
  async function directory() {
    await fs.mkdir(root,{recursive:true});
    const stat=await fs.lstat(root);
    if(!stat.isDirectory()||stat.isSymbolicLink()||path.resolve(await fs.realpath(root))!==path.resolve(root))fail('storage');
  }
  async function check({deviceId,scene,seconds,options,autoSeconds=false}) {
    if(typeof deviceId!=='string'||!deviceId||deviceId.length>512||deviceId.startsWith('hdc:'))fail('unsupported');
    const capture=captureOptions(options,scene);
    traceConfig(scene,seconds,[],capture);
    const ticket=++checking;
    probe=null;
    const ref=device.bind(deviceId);
    if(ref.transport!=='adb')fail('unsupported');
    const raw=await device.probe(ref,scene,capture);
    if(ticket!==checking||!same(ref,device.bind(deviceId)))fail('changed');
    const result=probeResult(raw,scene,capture);
    if(autoSeconds===true&&!capture.rolling)seconds=result.recommendedSeconds;
    result.seconds=seconds;
    if(result.ready) {
      probe={storage:{freeKiB:raw.freeKiB,hostFreeKiB:raw.hostFreeKiB},token:randomUUID(),deviceId,scene,seconds,ref,capture,proof:raw.proof,packageName:capture.packageName||result.packageName||'',expires:now()+30000};
      result.token=probe.token;
      result.expiresAt=probe.expires;
    }
    return result;
  }
  async function start({token,accepted,bootApproved}) {
    const item=probe;
    if(active||editing)fail('busy');
    if(!item||item.token!==token||now()>=item.expires)fail('changed');
    probe=null;
    if(accepted!==true||item.scene==='boot'&&bootApproved!==true)fail('consent');
    if(!same(item.ref,device.bind(item.deviceId)))fail('changed');
    const job=active={...item,id:randomUUID(),status:'preparing',startedAt:now(),bytes:0};
    let done;
    preparing=new Promise(resolve=>{done=resolve;});
    try {
      if(background)await stopUpgrade();
      await directory();
      const raw=await device.probe(item.ref,item.scene,item.capture);
      const verified=probeResult(raw,item.scene,item.capture);
      if(!verified.ready)fail(verified.issues[0]);
      if(active!==job||!same(item.ref,device.bind(item.deviceId)))fail('changed');
      if(!item.capture.packageName&&(verified.packageName||'')!==item.packageName)fail('changed');
      Object.assign(job,raw.target,{sdk:verified.sdk});
      job.proof=raw.proof;
      job.bootIdentity=raw.bootIdentity;
      job.limitBytes=captureBudget(item.seconds,item.capture.rolling,raw);
      job.config=traceConfig(item.scene,item.seconds,verified.sources,{...item.capture,packageName:job.packageName,sdk:verified.sdk,storage:raw});
      if(item.baselineId){
        const source=await loadReport(item.baselineId);
        const {identityRelation}=require('./reproduction-target.cjs');
        if(source.digest!==item.baselineDigest||identityRelation(source.proof,raw.proof)!=='same'||
          source.config!==job.config||source.packageName!==job.packageName)fail('changed');
      }
      if(device.version&&job.packageName)job.appVersion=await device.version(job.ref,job.packageName).catch(()=>'');
      if(job.capture.joint){
        if(active!==job||!same(item.ref,device.bind(item.deviceId)))fail('changed');
        job.joint=await startJoint(job);
        job.reproductionId=job.joint.id;
      }
      if(device.clock&&item.scene!=='boot'){
        job.startClock=await device.clock(job.ref).catch(()=>null);
      }
      if(active!==job||!same(item.ref,device.bind(item.deviceId)))fail('changed');
      await device.begin(job);
      if(active!==job){
        if(job.scene!=='boot')await stopOwned(job).catch(()=>{});
        fail('changed');
      }
      job.startedAt=now();
      job.status=item.scene==='boot'?'waiting-reboot':'recording';
      if(job.capture.trigger){
        try {job.watcher=watchTrigger(job,kind=>{
          if(active!==job||job.status!=='recording'||job.trigger)return;
          job.trigger={kind,at:now()};
          schedule(job);
        });}catch{job.triggerLoss=true;}
      }
      if(job.status==='recording')schedule(job);
      return publicJob(job);
    } catch(error){await job.joint?.stop();if(active===job)active=null;throw error;}
    finally {preparing=null;done();}
  }
  function schedule(job) {
    if(!autoPoll||active!==job)return;
    clearTimeout(timer);
    const deadline=Math.min(job.startedAt+job.seconds*1000+1200,job.trigger?job.trigger.at+2000:Infinity);
    timer=setTimeout(()=>{void poll(job.id).catch(()=>{});},Math.max(100,Math.min(3000,deadline-now())));
    timer.unref?.();
  }
  let work,background,closing;
  function cancel(id) {
    if(!work?.info.cancelable||id!==work.info.id)return {cancelled:false};
    Atomics.store(work.abort,0,1);
    work.controller.abort();
    work.info.cancelable=false;
    return {cancelled:true};
  }
  async function processFile(operation,task) {
    if(closing)fail('cancelled');
    const info={id:randomUUID(),operation,stage:task.output?'reading':'verifying',processed:0,total:0,bytes:0,cancelable:true};
    work={info,abort:new Int32Array(new SharedArrayBuffer(4)),controller:new AbortController()};
    try {return await runTraceFile(task,work);}
    finally {work=null;}
  }
  async function processReport(job,operation,focus,upgrade,indexDir) {
    const options=['detail','reparse'].includes(operation)?{scene:job.scene,focus}:null;
    const task={source:filename(job.id,'.pftrace'),options,indexDir,expected:{bytes:job.bytes,digest:job.digest}};
    return upgrade?runTraceFile(task,upgrade):processFile(operation,task);
  }
  async function saveReport(result) {
    const temporary=filename(randomUUID(),'.tmp');
    await fs.writeFile(temporary,JSON.stringify(result),{flag:'wx',mode:0o600});
    await fs.rename(temporary,filename(result.id,'.json'));
  }
  async function finish(job,status,reason) {
    clearTimeout(timer);
    job.status='processing';
    job.watcher?.stop();
    const joint=job.joint?.stop();
    try {
      if (job.bytes) {
        if(job.startClock&&device.clock&&status!=='interrupted'){
          const clock=await device.clock(job.ref).catch(()=>null);
          job.correlation=require('./reproduction-clock.cjs').calibrate(job.startClock,clock);
        }
        try {
          if(job.bytes>8*MIB){
            // Hash and decode large captures in the same streaming worker as imports.
            const data=await processFile('capture',{source:filename(job.id,'.pftrace'),options:{scene:job.scene}});
            job.digest=data.digest;
            job.summary=data.summary;
          }else{
            const bytes=await fs.readFile(filename(job.id,'.pftrace'));
            job.digest=sha(bytes);
            job.summary=await parse(bytes,{scene:job.scene});
          }
          if(status==='completed'&&shortCapture(job)){status='interrupted';reason='limit';}
          if(job.summary.clipped&&status==='completed'){status='interrupted';reason='incomplete';}
          if(job.summary.eventCount===0&&!job.summary.nativeOnly&&status==='completed'){status='unverified';reason='no_events';}
        } catch {
          if(!job.digest)job.digest=(await processFile('capture',{source:filename(job.id,'.pftrace')})).digest;
          status='unverified';reason='unreadable_trace';
        }
      } else if (status==='completed') {status='unverified';reason='empty';}
      if(joint)job.jointPartial=!(await joint);
      // A terminal state is a promise that detail, deep and retest can open it.
      // Keep state() at processing through the atomic write and owned cleanup.
      const completed=publicJob({...job,status,reason});
      const result={schemaVersion:1,...completed,proof:job.proof,config:job.config,endedAt:now()};
      await saveReport(result);
      if (job.bytes&&(status==='completed'||job.capture.rolling&&status==='stopped'))await device.release(job).catch(()=>{});
      job.status=status;job.reason=reason;
      last=completed;return last;
    } finally {if(active===job)active=null;}
  }
  async function step(job) {
    try {
      const boot=job.scene==='boot';
      if(boot) {
        if(job.stop){await device.stop(job);return finish(job,'stopped');}
        const ref=device.bind(job.deviceId);
        await device.recover(job,ref);
        job.ref=ref;
      } else if(!same(job.ref,device.bind(job.deviceId)))return finish(job,'interrupted','changed');
      const done=boot||now()>=job.startedAt+job.seconds*1000+1000;
      const triggered=job.trigger&&now()>=job.trigger.at+2000;
      if(job.capture.rolling&&!job.stop&&!triggered&&!done){schedule(job);return publicJob(job);}
      let stopFailed=false;
      if((job.stop||triggered)&&!done)try {await stopOwned(job);} catch {stopFailed=true;}
      let size;
      do{
        const bytes=await device.read(job,job.bytes);
        size=bytes.length;
        if(size){
          if(job.bytes+size>job.limitBytes)fail('storage');
          await fs.writeFile(filename(job.id,'.pftrace'),bytes,{flag:job.bytes?'a':'wx',mode:0o600});
          job.bytes+=size;
        }
      }while((done||job.stop||triggered)&&device.chunkSize&&size===device.chunkSize&&job.bytes<job.limitBytes);
      if(stopFailed)return finish(job,'interrupted','interrupted');
      if(job.stop||triggered||done||job.bytes>=job.limitBytes)return finish(job,job.stop?'stopped':job.bytes>=job.limitBytes?'interrupted':'completed',job.bytes>=job.limitBytes?'limit':undefined);
      schedule(job);
      return publicJob(job);
    } catch(error) {
      if (job.scene==='boot' && job.status==='waiting-reboot')throw error;
      return finish(job,'interrupted',error.code==='storage'?'storage':'disconnected');
    }
  }
  async function poll(id,stop=false) {
    const job=active;
    if(!job||job.id!==id||job.status==='preparing')fail('changed');
    if(job.flight) {
      await job.flight;
      if(active!==job||!stop)return publicJob(job);
    }
    clearTimeout(timer);
    job.stop=stop;
    job.flight=step(job).finally(()=>{job.flight=null;});
    return job.flight;
  }
  async function loadReport(id) {
    const file=filename(id,'.json'), stat=await fs.lstat(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>512*1024)fail('invalid');
    const result=JSON.parse(await fs.readFile(file,'utf8'));
    if(result.schemaVersion!==1||result.id!==id||!validScene(result.scene)||!Number.isFinite(result.startedAt)||
      result.summary && (!Array.isArray(result.summary.events)||result.summary.events.length>80))fail('invalid');
    return result;
  }
  const load=async id=>publicJob(await loadReport(id));
  async function retest({id,digest,deviceId,packageName,binding}) {
    if(active||editing||closing)fail('busy');
    const source=await loadReport(id);
    if(!publicJob(source).canRetest||digest!==source.digest||source.deviceId!==deviceId||source.packageName!==packageName||
      binding&&!same(binding,device.bind(deviceId)))fail('changed');
    const {scene,seconds,capture}=source;
    const result=await check({scene,seconds,deviceId,options:{...capture,packageName}});
    if(!result.ready)fail(result.issues[0]);
    if(!probe||probe.token!==result.token||binding&&!same(binding,probe.ref))fail('changed');
    if(require('./reproduction-target.cjs').identityRelation(source.proof,probe.proof)!=='same'||
      traceConfig(scene,seconds,result.sources,{...capture,packageName,sdk:result.sdk,storage:probe.storage})!==source.config)fail('changed');
    Object.assign(probe,{baselineId:id,baselineDigest:digest});
    return {...probe.capture,token:probe.token,deviceId,scene,seconds,target:packageName};
  }
  async function list() {
    await directory();
    const files=(await fs.readdir(root)).filter(file=>file.endsWith('.json')&&validId(file.slice(0,-5)));
    const rows=[];
    for(const file of files){try {const {summary:_summary,...item}=await load(file.slice(0,-5)); rows.push(item);}catch{/* Never repair an old report implicitly. */}}
    return rows.sort((a,b)=>b.startedAt-a.startedAt);
  }
  function readAnomalies(job,kind,offset,limit) {
    const source=filename(job.id,'.pftrace');
    return pages.read(job,kind,offset,limit,()=>runBackground(job.id,'index',task=>
      pages.build(job,source,task,indexDir=>runTraceFile({
        source,indexDir,options:{scene:job.scene},expected:{bytes:job.bytes,digest:job.digest}
      },task))));
  }
  async function anomalies({id,page=1,kind=''}) {
    if(!Number.isSafeInteger(page)||page<1)fail('invalid');
    await directory();
    const job=await load(id);
    const total=anomalyTotal(job.summary,kind);
    const offset=(page-1)*anomalyPageSize;
    if(offset&&offset>=total)fail('invalid');
    const events=total?await readAnomalies(job,kind,offset,anomalyPageSize):[];
    return {id,digest:job.digest,kind,page,total,events};
  }
  async function aiContext({id,digest},{signal}={}) {
    if(!validId(id)||typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))fail('invalid');
    if(signal?.aborted)fail('cancelled');
    if(background?.id===id&&background.operation==='index')await background.result;
    const data=await runBackground(id,'ai',async task=>{
      const cancel=()=>{Atomics.store(task.abort,0,1);task.controller.abort();};
      signal?.addEventListener('abort',cancel,{once:true});
      try {
        await directory();
        const job=await load(id);
        if(job.digest!==digest)fail('changed');
        const {summary}=job;
        const total=anomalyTotal(summary,'');
        if(!total)fail('no_events');
        const dir=await pages.verifiedIndex(job);
        if(signal?.aborted||Atomics.load(task.abort,0))fail('cancelled');
        const result=await stageMaterial(root,job,signal,spoolDir=>runTraceFile({source:filename(id,'.pftrace'),expected:{bytes:job.bytes,digest},
          options:dir?null:{scene:job.scene},ai:{dir,spoolDir,total,counts:summary.anomalyCounts,startMs:summary.startMs,
            summary:{endMs:summary.endMs,clock:summary.clock,clipped:summary.clipped,
              eventCount:summary.eventCount,unverified:summary.unverified}}},task));
        if(signal?.aborted||Atomics.load(task.abort,0))fail('cancelled');
        return {origin:'perfetto',title:tr('Perfetto · 全部异常 · {0} 条',{0:total.toLocaleString(getLocale())}),
          deviceId:'',text:result.text,...(result.spool&&{spool:result.spool}),truncated:!!summary.clipped||job.reason==='incomplete',
          timeBasis:tr('每条格式：A序号,指标,相对起点(ms),持续时间(ms),PID,文件偏移(byte),触发原因。memory 另附净增 KiB 和样本数，io 另附请求次数。分号分隔，时间相对跟踪首个采样点。'),
          question:tr('分析 Perfetto 全部 {0} 条异常。逐批检查所附异常，汇总时按影响和频次排序，引用异常编号、证据行、时间和文件偏移，给出验证步骤。I/O 跨度不是单次延迟，内存增长不等于泄漏。不把阈值或重叠事件当作根因，不跨缺口推断。',{0:total})};
      } finally {signal?.removeEventListener('abort',cancel);}
    });
    if(data.cancelled)fail('cancelled');
    return data;
  }
  async function detail({id,event,anchor,anomalyIndex,kind=''}) {
    if(anomalyIndex!==undefined){
      await directory();
      const report=await load(id);
      const [focus]=await readAnomalies(report,kind,anomalyIndex,1);
      return editReport(id,async job=>{
        if(job.digest!==report.digest)fail('changed');
        const result=await processReport(job,'detail',focus);
        return {...result.summary,focus};
      });
    }
    if(event===undefined){
      await directory();
      return load(id);
    }
    return editReport(id,async job=>{
      if(!Number.isInteger(event)||event<0||event>=80)fail('invalid');
      // The background refresh can reorder the top events between click and IPC.
      const focus=anchor?job.summary?.events.find(row=>row.kind===anchor.kind&&row.offset===anchor.offset&&
        row.startMs===anchor.startMs&&row.pid===anchor.pid):job.summary?.events[event];
      if(!focus)fail(anchor?'changed':'invalid');
      return (await processReport(job,'detail',focus)).summary;
    });
  }
  async function reveal(id) {
    await directory();
    const job=await load(id);
    return withEditLock(async()=>{
      await processReport(job,'reveal');
      return filename(id,'.pftrace');
    });
  }
  async function withEditLock(action) {
    if(active||editing||closing)fail('busy');
    let done;
    editing=new Promise(resolve=>{done=resolve;});
    try {
      if(background)await stopUpgrade();
      return await action();
    }
    catch(error){if(error.code==='cancelled')return {cancelled:true};throw error;}
    finally {editing=false;done();}
  }
  function editReport(id,action) {
    return withEditLock(async()=>{
      await directory();
      return action(await loadReport(id));
    });
  }
  function importTrace(scene,choose,ownerCurrent=()=>true) {
    return withEditLock(async()=>{
      if(typeof scene!=='string'||!validScene(scene))fail('invalid');
      const file=await choose();
      if(!ownerCurrent())fail('changed');
      if(!file)return {cancelled:true};
      const fileName=importName(file),id=randomUUID(),raw=filename(id,'.pftrace');
      await directory();
      return pages.staging((indexDir,keep)=>storeImport({file,fileName,id,raw,scene,ownerCurrent,indexDir,keep}));
    });
  }
  async function storeImport({file,fileName,id,raw,scene,ownerCurrent,indexDir,keep}) {
      // Stage on the library volume. Never publish a partial trace.
      const staging=await fs.mkdtemp(path.join(root,'.import-')).catch(()=>fail('storage'));
      const output=path.join(staging,'trace.part');
      let moved=false;
      try {
        const {bytes,digest,summary,indexed}=await processFile('import',{source:file,output,indexDir,options:{scene}});
        if(!ownerCurrent())fail('changed');
        const job={id,source:'import',fileName,deviceId:'',scene,seconds:null,startedAt:now(),
          bytes,digest,summary,status:'completed'};
        if(!summary.eventCount&&!summary.nativeOnly){job.status='unverified';job.reason='no_events';}
        else if(summary.clipped){job.status='interrupted';job.reason='incomplete';}
        await fs.rename(output,raw);
        moved=true;
        await saveReport({schemaVersion:1,...job});
        await keep(job,raw,indexed);
        last=publicJob(job);
        return last;
      } catch(error) {
        if(moved)await fs.unlink(raw).catch(()=>{});
        if(['import_failed','import_invalid','changed','cancelled'].includes(error.code))throw error;
        fail('storage');
      } finally {
        if(!moved)await fs.unlink(output).catch(()=>{});
        await fs.rmdir(staging).catch(()=>{});
      }
  }
  function refreshSummary(job,task) {
    return pages.staging((dir,keep)=>rebuild(job,task,dir,keep));
  }
  async function rebuild(job,task,dir,keep) {
    if(!job.bytes)fail('empty');
    const {summary,indexed}=await processReport(job,'reparse',undefined,task,dir);
    // A readable old trace with no events still gets a completed count map.
    // Never replace a usable report with an empty result.
    if(!summary.eventCount&&(!task&&!summary.nativeOnly||job.summary?.eventCount||job.summary?.events.length))fail('no_events');
    if(task){
      const current=await loadReport(job.id);
      if(Atomics.load(task.abort,0))return {cancelled:true};
      if(current.digest!==job.digest||current.startedAt!==job.startedAt||current.scene!==job.scene)fail('changed');
      if(!needsTraceUpgrade(current))return publicJob(current);
      job=current;
    }
    job.summary=summary;
    if(job.status==='unverified'||job.status==='completed'){
      const empty=!summary.eventCount&&!summary.nativeOnly;
      job.status=empty?'unverified':summary.clipped?'interrupted':'completed';
      job.reason=empty?'no_events':summary.clipped?'incomplete':undefined;
    }
    await saveReport(job);
    await keep(job,filename(job.id,'.pftrace'),indexed);
    if(last?.id===job.id)last=publicJob(job);
    return publicJob(job);
  }
  function reparse(id) {
    return editReport(id,job=>refreshSummary(job));
  }
  function stopUpgrade() {
    if(!background)return;
    Atomics.store(background.abort,0,1);
    background.controller.abort();
    return background.result.catch(()=>{});
  }
  // One preemptible worker. Do not expose it as the active file operation:
  // opening another summary stays cheap and foreground actions have priority.
  function upgrade(id) {
    return runBackground(id,'upgrade',async task=>{
      await directory();
      const job=await loadReport(id);
      if(Atomics.load(task.abort,0))return {cancelled:true};
      return needsTraceUpgrade(job)?refreshSummary(job,task):publicJob(job);
    });
  }
  async function runBackground(id,operation,run) {
    if(!validId(id))fail('invalid');
    if(active||editing||closing)return {cancelled:true};
    if(background?.id===id&&background.operation===operation&&!Atomics.load(background.abort,0))return background.result;
    const previous=stopUpgrade();
    const task={id,operation,info:{},abort:new Int32Array(new SharedArrayBuffer(4)),controller:new AbortController()};
    background=task;
    task.result=(async()=>{
      if(previous)await previous;
      if(Atomics.load(task.abort,0))return {cancelled:true};
      return run(task);
    })().catch(error=>{
      if(error.code==='cancelled')return {cancelled:true};
      throw error;
    }).finally(()=>{if(background===task)background=null;});
    return task.result;
  }
  function remove(id,confirm,trash) {
    return editReport(id,async job=>{
      const raw=filename(id,'.pftrace'), report=filename(id,'.json');
      const stat=await fs.lstat(raw).catch(error=>{if(error.code!=='ENOENT')fail('remove_failed');});
      if(stat && (!stat.isFile()||stat.isSymbolicLink()))fail('changed');
      if(!await confirm(Boolean(stat),job.source==='import'))return {removed:false};
      const current=await loadReport(id);
      if(current.digest!==job.digest||current.startedAt!==job.startedAt)fail('changed');
      if(stat)await processReport(job,'remove');
      try {
        if(stat)await trash(raw);
        await trash(report);
      } catch {fail('remove_failed');}
      await pages.clear(id);
      await removeMaterial(root,job);
      if(last?.id===id)last=null;
      return {removed:true};
    });
  }
  return {check,start,retest,poll,list,detail,anomalies,aiContext,reveal,importTrace,reparse,upgrade,remove,state:()=>publicJob(active)||last,
    async summary(id) { await directory(); return load(id); },
    progress:()=>work?{...work.info}:null,cancel,
    cleanup(){
      if(closing)return closing;
      const stopped=stopUpgrade();
      if(work)cancel(work.info.id);
      const joint=active?.joint?.stop();
      active?.watcher?.stop();
      const stopCapture=active?.status==='recording'?stopOwned(active):null;
      clearTimeout(timer);checking++;probe=null;active=null;
      closing=Promise.allSettled([stopped,editing,joint,stopCapture,preparing]).then(()=>pages.clear()).finally(()=>{closing=null;});
      return closing;
    }};
}
module.exports={createTraceService,probeResult,traceConfig,captureBudget,shortCapture};
