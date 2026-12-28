'use strict';
const {randomUUID}=require('node:crypto');
const {tr}=require('./localization.cjs');
const {planBatch,describe,runBatch,snapshot}=require('./desk-ide-batch.cjs');
const {createHistory,diagnostic,errorCode,updateDetails}=require('./desk-ide-history.cjs');

function itemInfo(item){
  return {...describe(item),packageName:item.packageName,flavor:item.flavor,
    externalFingerprint:item.externalSigning?.fingerprint,lines:[],
    steps:{build:'queued',sign:item.externalSigning||item.signingConfig?'queued':'skipped',
      install:item.deploy?'queued':'skipped',launch:item.deploy?'queued':'skipped'}};
}

function advance(row,stage){
  if(row.steps[stage]==='running')return;
  for(const name of Object.keys(row.steps)){
    if(row.steps[name]==='running')row.steps[name]='completed';
  }
  row.steps[stage]='running';
}

function settle(row){
  delete row.sourceWarning;
  const {steps,stage}=row;
  if(stage==='failed'&&steps.sign==='queued'&&/^(?:SIGNING|EXTERNAL_)/.test(row.code)){
    steps.sign='failed';
    if(row.code.startsWith('EXTERNAL_'))steps.build='skipped';
  }
  if(stage==='failed'&&steps.sign==='running'&&['APK','PACKAGE_MISMATCH','SPLIT'].includes(row.code)){
    steps.build='failed';
    steps.sign='skipped';
  }
  for(const name of Object.keys(steps)){
    if(steps[name]==='running')steps[name]=stage;
    if(steps[name]==='queued')steps[name]=stage==='cancelled'?'cancelled':'skipped';
  }
  if(row.result?.noLauncher)steps.launch='skipped';
}

function appendLog(row,line,key,limit){
  const text=diagnostic(line,key);
  if(!text)return;
  if(row.lines.at(-1)===text)return;
  row.lines.push(text);
  // Keep the first useful cause even after a long Gradle help / task tail.
  if(row.lines.length>limit){
    const cause=/^e:|\berror\b|failure:|failed for task|^> (?!Task |Run with |Get more help)|JAVA_HOME/i;
    row.lines.splice(cause.test(row.lines[0])?1:0,1);
  }
}

function stageLabel(stage){
  return ({
    queued:tr('等待编译'),build:tr('正在编译'),sign:tr('正在签名'), install:tr('正在安装'), launch:tr('正在启动应用'),
    completed:tr('已完成'), failed:tr('执行失败'), cancelled:tr('已取消'),
  })[stage];
}

// The activity remains owned by the main process even when the workspace closes.
// Only bounded, scrubbed log tails are read back, never a stream of IPC per line.
function createBuildJobs({activity=require('./workbench-activity.cjs'),build,buildGroup,approveBuild,resolve,adb,settings,onFinish,trash}){
  let running,trusted,approving=false,closed=false;
  const history=createHistory(settings);
  const maintenance=require('./desk-ide-cleanup.cjs').createCleanup({history,trash});
  let pruning,manual;
  const due=new Set();
  async function manage(request,context){
    if(closed||running||approving||manual)throw Object.assign(Error('BUSY'),{code:'BUSY'});
    manual=(async()=>{
      await history.load();
      await pruning?.done;
      context.guard();
      return maintenance.run(request,context);
    })();
    try{return await manual;}finally{manual=null;}
  }
  function prune(){
    if(closed||running||pruning||approving||manual||!due.size)return;
    const control=new AbortController();
    const {signal}=control;
    const guard=()=>signal.throwIfAborted();
    const done=(async()=>{
      await history.flush();
      for(const root of due){
        guard();
        due.delete(root);
        await maintenance.prune(root,{signal,guard});
      }
    })().catch(()=>{ /* A failed recycle never fails the build or falls back to unlink. */ })
      .finally(()=>{pruning=null;});
    pruning={control,done};
  }
  const queue=[];
  const canQueue=()=>!closed&&!approving&&!manual&&queue.length<8;
  function positions(){
    queue.forEach(({job},index)=>{
      if(job.position===index+1)return;
      job.position=index+1;
      job.revision++;
      activity.update(job.id,{stage:stageLabel('queued'),detail:job.position+' · '+job.planName});
    });
  }
  function pump(){
    if(closed||running||!queue.length)return;
    running=queue.shift();
    const {job}=running;
    if(job.stage==='queued'){
      delete job.position;
      job.stage='build';
      job.revision++;
      activity.update(job.id,{stage:stageLabel('build'),detail:job.planName});
      positions();
    }
    job.startedAt=Date.now();
    running.done=running.execute();
  }
  function cancel(id){
    if(running&&running.job.id===id){
      running.control.abort();
      return true;
    }
    const index=queue.findIndex(entry=>entry.job.id===id);
    if(index<0)return false;
    const [entry]=queue.splice(index,1);
    entry.finish('cancelled','');
    positions();
    return true;
  }
  async function start(target,current,verifyFiles,batch,consent){
    if(closed)throw Object.assign(Error('STALE'),{code:'STALE'});
    if(!canQueue()||running&&(!batch||!consent||!target.planId||!target.planRevision||target.root!==running.job.root))
      throw Object.assign(Error('BUSY'),{code:'BUSY'});
    approving=true;
    try{
      pruning?.control.abort();
      await pruning?.done;
      maintenance.invalidate();
      await history.load();
      if(closed)throw Object.assign(Error('STALE'),{code:'STALE'});
      if(batch){
        const {root,studio,module,moduleDir,planId,planRevision,planName,autoPull}=target;
        target={root,studio,module,moduleDir,planId,planRevision,planName,autoPull,items:planBatch(target.items),deploy:false,deviceId:''};
      }
      return await authorize(target,current,verifyFiles,batch,consent);
    }finally{approving=false;prune();}
  }
  async function authorize(target,current,verifyFiles,batch,consent){
    const {root,module,variant,packageName,deviceId,deploy,signingConfig}=target;
    const externalAlias=target.externalSigning?.alias;
    const deviceRef=deploy?resolve(deviceId):null;
    if(deploy&&(deviceRef.transport!=='adb'||!deviceRef.transportId||!deviceRef.serverSession))
      throw Object.assign(Error('OFFLINE'),{code:'OFFLINE'});
    const signature=JSON.stringify([root,module,target.moduleDir,variant,signingConfig,target.externalSigning?.fingerprint,packageName,deviceId,
      deviceRef?.serverSession,deviceRef?.transportId,deviceRef?.generation,deploy]);
    const approval=batch?{root,module,items:target.items.map(describe)}
      :{root,module,variant,packageName,deviceId,deploy,signingConfig,externalAlias};
    if(consent)approval.planName=consent.name;
    const guard=()=>{if(closed||!current())throw Object.assign(Error('STALE'),{code:'STALE'});};
    if((batch?!consent?.approved:trusted!==signature)&&!await approveBuild(approval))return {cancelled:true};
    guard();
    await verifyFiles();
    if(consent&&!consent.approved){
      await consent.verify();
      await consent.remember(guard);
    }
    guard();
    if(deploy)resolve(deviceId,{deviceRef,requireBinding:true});
    const id=randomUUID(),control=new AbortController();
    const queued=!!running;
    const job={id,root,module,deviceId,deploy,stage:queued?'queued':'build',progress:0,started:Date.now(),revision:1};
    if(batch){
      const {planId,planRevision,planName}=target;
      if(planId)Object.assign(job,{planId,planRevision,planName:consent?.name||planName});
      if(target.autoPull)job.autoPull=true;
      job.index=0;
      job.items=target.items.map(item=>({...itemInfo(item),stage:'queued',progress:0}));
      Object.assign(job,itemInfo(target.items[0]),{steps:job.items[0].steps});
    }else{
      Object.assign(job,itemInfo(target));
      advance(job,'build');
    }
    activity.begin({id,kind:'ide',title:batch?tr('批量编译'):deploy?tr('编译并部署'):tr('仅编译'),deviceId,
      stage:stageLabel(job.stage),target:{page:'ide',id,deviceId},cancel:()=>cancel(id)});
    trusted=batch||deploy&&!packageName?null:signature;
    history.add(job);
    const limit=batch?Math.min(100,Math.max(3,Math.floor(2000/job.items.length))):100;
    let published=0,checkpoint=0;
    const progress=event=>{
      const {stage,line,percent,installed,task,phase,problem,toolchain}=event;
      if(control.signal.aborted||job.ended)return;
      if(!batch)advance(job,stage);
      if(installed&&job.result)job.result.installed=true;
      const key=batch?target.items[job.index].externalSigning:target.externalSigning;
      const row=batch?job.items[job.index]:job;
      updateDetails(row,event,key);
      if(phase==='wrapper'&&event.sourceWarning===true)row.sourceWarning=true;
      else if(phase==='environment'||phase==='inspect'||stage!=='build'||problem)delete row.sourceWarning;
      if(line||task||phase||problem||toolchain||event.activityOnly)row.lastActivityAt=Date.now();
      if(line)appendLog(job,line,key,limit);
      const previous=job.progress;
      if(Number.isFinite(percent))job.progress=Math.min(99,Math.max(job.progress,percent));
      if(line||phase||task||problem||toolchain||event.activityOnly||previous!==job.progress||stage!==job.stage)job.revision++;
      if(job.stage===stage&&Date.now()-published<400)return;
      if(job.stage!==stage||Date.now()-checkpoint>=2000){checkpoint=Date.now();void history.save();}
      job.stage=stage;published=Date.now();
      activity.update(id,{stage:stageLabel(stage),progress:job.progress,
        ...(batch&&{detail:(job.index+1)+'/'+job.items.length+' · '+job.variant})});
    };
    const finish=(stage,code)=>{
      job.stage=stage;job.code=code;job.ended=Date.now();
      delete job.position;
      if(!batch)settle(job);
      else for(const row of job.items)if(row.stage==='queued'){
        row.stage='cancelled';
        settle(row);
      }
      job.revision++;
      if(stage==='completed')job.progress=100;
      if(running?.job===job)running=null;
      const summary=batch?job.items.filter(row=>row.stage==='completed').length+'/'+job.items.length:variant;
      activity.finish(id,{status:stage,stage:stageLabel(stage),detail:[module,summary,code].filter(Boolean).join(' · ')});
      void history.save();
      if(stage==='completed'&&history.retention(job.root)&&(job.items||[job]).some(row=>row.result?.apk))due.add(job.root);
      pump();
      prune();
      if(onFinish)void Promise.resolve().then(()=>onFinish(job)).catch(()=>{ /* Optional desktop notification. */ });
    };
    const context={signal:control.signal,verifyFiles,progress};
    const preserve=async result=>{
      const copy=await snapshot({...target,items:[target]},{...job,index:0},result,control.signal);
      control.signal.throwIfAborted();
      job.result=copy;
      job.revision++;
      await history.save();
      return copy;
    };
    const execute=()=>history.save().then(async()=>{
      control.signal.throwIfAborted();
      if(queued){
        await verifyFiles();
        await consent.verify();
        control.signal.throwIfAborted();
      }
      return batch?runBatch(target,job,{...context,build,buildGroup,checkpoint:history.save,advance,settle})
        :build({...target,deviceRef,resolve,adb,...context,preserve});
    }).then(result=>{
      if(control.signal.aborted)return finish('cancelled','');
      if(!batch)job.result=result;
      finish('completed');
    },error=>finish(control.signal.aborted?'cancelled':'failed',control.signal.aborted?'':errorCode(error?.code)));
    queue.push({job,control,execute,finish});
    if(queued){positions();void history.save();}
    else pump();
    return {job};
  }
  return {begin:(target,current,verifyFiles)=>start(target,current,verifyFiles,false),
    beginBatch:(target,current,verifyFiles,consent)=>start(target,current,verifyFiles,true,consent),
    manage,detached:history.detached,retention:history.retention,
    get:history.get,list:history.list,load:history.load,cancel,busy:()=>!!running||approving,
    canQueue,maintaining:()=>!!pruning||!!manual,
    forget:()=>{trusted=null;},
    async close(){
      closed=true;
      pruning?.control.abort();
      await Promise.allSettled([manual,pruning?.done]);
      for(const entry of queue.splice(0))entry.finish('cancelled','');
      running?.control.abort();
      await running?.done;
      await history.flush();
    }};
}

module.exports={createBuildJobs};
