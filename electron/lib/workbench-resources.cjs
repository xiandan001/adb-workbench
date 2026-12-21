'use strict';
const os=require('node:os');
const {performance}=require('node:perf_hooks');
const {AsyncLocalStorage}=require('node:async_hooks');

const priorities={interactive:0,live:1,report:2,index:3};
const sources=new Set(['search','logs','ai','trace','device','artifact','replay','quality','ide','preview']);
const cancelled=()=>Object.assign(new Error('CANCELLED'),{name:'AbortError',code:'CANCELLED'});
const busy=()=>Object.assign(new Error('BUSY'),{code:'AI_WORKER_BUSY'});

// Probe only at admission/completion or explicit inspection. There is no
// background polling timer or per-job process enumeration.
function pressureProbe(){
  let last=-Infinity,prior=performance.eventLoopUtilization(),value=false;
  const parallelism=os.availableParallelism?.()||4;
  let previousCpu=process.cpuUsage();
  return ()=>{
    const t=performance.now();
    if(t-last<1500)return value;
    const cpu=process.cpuUsage(),delta=cpu.user-previousCpu.user+cpu.system-previousCpu.system;
    const usageRatio=delta/((t-last)*1000*parallelism);
    previousCpu=cpu;
    last=t;
    const usage=performance.eventLoopUtilization(prior);
    prior=performance.eventLoopUtilization();
    value=usageRatio>.7||os.freemem()<Math.min(768*1024*1024,os.totalmem()*.1)
      || (usage.active>900&&usage.utilization>.85);
    return value;
  };
}

// Admit bounded leaf computations only. Do not wrap approval dialogs, device
// writes, media streams, firmware work or stop/cleanup commands in this pool.
function createResourceQueue({slots=3,now=Date.now,pressure=()=>false,maxWaiting=64}={}){
  if(!Number.isSafeInteger(slots)||slots<1)throw new RangeError();
  const waiting=[],active=new Set(),exclusive=new Set(),recent=[];
  const scope=new AsyncLocalStorage();
  let sequence=0,completed=0,cancelledCount=0,failed=0,peak=0,closing=false,drain;
  let critical=()=>false,recheck;
  const rank=item=>Math.max(0,priorities[item.priority]-Math.floor(Math.max(0,now()-item.queued)/5000));
  function mode(){
    if(closing)return 'closing';
    if(critical())return 'critical';
    return pressure()?'reduced':'normal';
  }
  const capacity=status=>status==='normal'?slots:Math.min(slots,2);
  function describe(item,state){
    const at=now();
    return {id:item.id,source:item.source,priority:item.priority,state,
      cancelable:!closing&&!item.controller.signal.aborted&&item.allowCancel&&(state==='waiting'||state==='running'&&item.interruptible),
      at:item.queued,waitMs:Math.max(0,(item.started??at)-item.queued),elapsedMs:item.started==null?0:Math.max(0,at-item.started)};
  }
  function finish(item,state,reason,value){
    if(item.done)return;
    item.done=true;
    item.signal?.removeEventListener('abort',item.abort);
    if(active.delete(item)){
      if(item.key)exclusive.delete(item.key);
    }else{
      const index=waiting.indexOf(item);
      if(index!==-1)waiting.splice(index,1);
    }
    if(state==='cancelled')cancelledCount++;
    else if(state==='failed')failed++;
    else completed++;
    recent.unshift(describe(item,state));
    if(recent.length>20)recent.pop();
    if(state==='completed')item.resolve(value);
    else item.reject(reason);
    pump();
  }
  function start(item){
    waiting.splice(waiting.indexOf(item),1);
    if(item.key)exclusive.add(item.key);
    active.add(item);peak=Math.max(peak,active.size);item.started=now();
    const signal=item.controller.signal;
    item.completion=Promise.resolve().then(()=>{
      if(signal.aborted)throw cancelled();
      item.executing=true;
      return scope.run(item.id,()=>item.run(signal));
    }).then(value=>{
      if(signal.aborted)finish(item,'cancelled',cancelled());
      else finish(item,'completed',null,value);
    },error=>finish(item,signal.aborted||error?.name==='AbortError'?'cancelled':'failed',error));
  }
  function pump(){
    if(closing||!waiting.length)return;
    const limit=capacity(mode());
    while(active.size<slots){
      const eligible=waiting.filter(item=>{
        if(item.key&&exclusive.has(item.key))return false;
        if(item.priority==='interactive')return true;
        if(item.priority==='live')return active.size<limit;
        return active.size<Math.max(1,limit-1);
      });
      if(!eligible.length){
        if(waiting.length&&limit<slots&&!recheck){
          recheck=setTimeout(()=>{recheck=null;pump();},1700);
          recheck.unref?.();
        }
        return;
      }
      const next=eligible.sort((a,b)=>rank(a)-rank(b)||a.id-b.id)[0];
      start(next);
    }
  }
  function schedule(priority,run,{signal,key,source,interruptible=false,allowCancel=false}={}){
    if(closing||signal?.aborted)return Promise.reject(cancelled());
    if(!Object.hasOwn(priorities,priority)||typeof run!=='function')return Promise.reject(new TypeError());
    const parentId=scope.getStore();
    const parent=parentId&&Array.from(active).find(item=>item.id===parentId);
    if(parent){
      // Re-entrant helpers inherit their caller's permit. Never wait on a
      // second key owned by another worker: that could create a lock cycle.
      if(key&&key!==parent.key)return Promise.reject(busy());
      const inherited=signal?AbortSignal.any([signal,parent.controller.signal]):parent.controller.signal;
      return Promise.resolve().then(()=>{
        if(inherited.aborted)throw cancelled();
        return run(inherited);
      });
    }
    if(waiting.length>=maxWaiting&&!(priority==='interactive'&&active.size<slots&&!exclusive.has(key)))return Promise.reject(busy());
    return new Promise((resolve,reject)=>{
      const item={id:++sequence,source:sources.has(source)?source:'other',priority,key,run,signal,resolve,reject,
        controller:new AbortController(),queued:now(),interruptible,allowCancel};
      item.abort=()=>{
        if(item.done||item.controller.signal.aborted)return;
        if(!item.executing||item.interruptible)item.controller.abort();
        if(waiting.includes(item))finish(item,'cancelled',cancelled());
      };
      signal?.addEventListener('abort',item.abort,{once:true});
      waiting.push(item);pump();
    });
  }
  function cancel(id){
    const item=[...active,...waiting].find(row=>row.id===id);
    if(!item||!item.allowCancel||item.controller.signal.aborted||active.has(item)&&!item.interruptible)return false;
    item.abort();return true;
  }
  function shutdown(){
    if(drain)return drain;
    closing=true;
    clearTimeout(recheck);
    for(const item of [...waiting,...active])item.abort();
    drain=Promise.allSettled(Array.from(active,item=>item.completion));
    return drain;
  }
  function stats(){
    const state=mode();
    return {active:active.size,waiting:waiting.length,completed,cancelled:cancelledCount,failed,peak,slots,
      mode:state,capacity:capacity(state),
      tasks:[...Array.from(active,item=>describe(item,item.controller.signal.aborted?'stopping':'running')),
        ...waiting.map(item=>describe(item,'waiting'))],recent:recent.map(item=>({...item}))};
  }
  function setCriticalProbe(check){critical=check;pump();}
  return {schedule,stats,cancel,shutdown,setCriticalProbe};
}

const cpu=os.availableParallelism?.()||4;
module.exports={createResourceQueue,...createResourceQueue({slots:Math.min(4,Math.max(2,Math.floor(cpu/2))),pressure:pressureProbe()})};
