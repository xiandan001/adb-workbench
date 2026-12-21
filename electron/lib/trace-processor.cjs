'use strict';
const {Worker}=require('node:worker_threads');
const fs=require('node:fs/promises');
const path=require('node:path');
const {name,version}=require('./trace-processor-version.cjs');
const allowed=new Set(['cancelDeep','deep','query','timeline','deepState']);
const fail=code=>Object.assign(Error(code),{code});
const workerPath=path.join(__dirname,'trace-processor-worker.cjs').replace(/([\\/])app\.asar([\\/])/,'$1app.asar.unpacked$2');
function createProcessor({root,executable,idleMs=75000}){
  const cache=new Map(),queue=[],resolving=new Set();
  let worker,idle,active,stopping,closing,requestId=0;
  async function resolveFile(trace,id,token){
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw fail('invalid');
    const report=await trace.summary(id);
    if(token.cancelled)return null;
    if(!report?.digest||!report.bytes)throw fail('changed');
    const file=path.join(root,id+'.pftrace'),stat=await fs.lstat(file);
    if(!stat.isFile()||stat.nlink!==1||stat.size!==report.bytes||await fs.realpath(file)!==file)throw fail('changed');
    return {report,file:{path:file,key:[report.digest,stat.ino,stat.ctimeMs,stat.mtimeMs].join(':'),bytes:stat.size,digest:report.digest}};
  }
  function stop(){
    clearTimeout(idle);
    if(stopping)return stopping;
    const old=worker;worker=null;
    if(!old)return Promise.resolve();
    // Normal shutdown drains the stdio child first. Wait for the worker's
    // final exit too, so a new request cannot overlap an idle teardown.
    stopping=new Promise(resolve=>{
      const guard=setTimeout(()=>{void old.terminate();},2000);
      old.once('exit',()=>{clearTimeout(guard);resolve();});
      old.postMessage({action:'shutdown'});
    }).finally(()=>{stopping=null;next();});
    return stopping;
  }
  function finish(data){
    const item=active;
    if(!item)return;
    if(data.progress){item.progress=data.progress;return;}
    clearTimeout(item.timer);clearTimeout(item.kill);
    active=null;
    if(item.cancelled)data={error:item.cancelled};
    if(!data.error&&item.action==='deep'){
      cache.set(item.key,data.result);
      while(cache.size>4)cache.delete(cache.keys().next().value);
    }
    for(const done of item.waiters)done(data.error?
      {ok:false,code:['limit','changed','invalid','unreadable_trace','cancelled','timeout','sql'].includes(data.error)?data.error:'engine',
        detail:data.error==='sql'?data.detail:undefined}:{ok:true,result:data.result});
    next();
  }
  function cancel(item,code){
    if(item!==active||item.cancelled)return item.drained;
    item.cancelled=code;
    item.drained=new Promise(resolve=>item.waiters.push(resolve));
    worker?.postMessage({action:'abort',requestId:item.requestId});
    item.kill=setTimeout(async()=>{
      if(item!==active)return;
      await stop();
      if(item===active)finish({error:code});
    },1500);
    return item.drained;
  }
  function next(){
    clearTimeout(idle);
    if(active||closing||stopping)return;
    if(!worker&&!queue.length)return;
    if(!queue.length){idle=setTimeout(stop,idleMs);idle.unref();return;}
    const item=active=queue.shift();
    item.requestId=++requestId;
    if(!worker){
      const owner=worker=new Worker(workerPath,{workerData:{executable},resourceLimits:{maxOldGenerationSizeMb:192}});
      owner.on('message',data=>{
        if(owner!==worker||!active||active.requestId!==data.requestId)return;
        // The result may have been sent before our abort reached the worker.
        // Wait for the explicit drain acknowledgement instead of reusing it.
        if(active.cancelled&&!data.aborted)return;
        finish(data);
      });
      owner.on('error',async()=>{
        if(owner!==worker)return;
        const failed=active;
        await stop();
        if(failed&&failed===active)finish({error:'engine'});
      });
      owner.on('exit',()=>{if(owner===worker){worker=null;finish({error:'engine'});}});
    }
    item.timer=setTimeout(()=>cancel(item,'timeout'),item.action==='query'?45000:180000);
    worker.postMessage({action:item.action,args:item.args,file:item.file,requestId:item.requestId});
  }
  async function handle(trace,input){
    const {action,id}=input;
    if(!allowed.has(action)||closing)return {ok:false,code:'invalid'};
    if(action==='cancelDeep'){
      for(const token of resolving)if(token.id===id)token.cancel();
      const drained=active&&active.id===id?cancel(active,'cancelled'):null;
      for(let i=queue.length-1;i>=0;i--)if(queue[i].id===id){
        for(const done of queue.splice(i,1)[0].waiters)done({ok:false,code:'cancelled'});
      }
      await drained;
      return {ok:true};
    }
    if(action==='deepState')return {ok:true,result:active&&active.id===id?active.progress:null};
    const token={id};
    const cancelled=new Promise(resolve=>{token.cancel=()=>{token.cancelled=true;resolve(null);};});
    resolving.add(token);
    const source=await Promise.race([resolveFile(trace,id,token),cancelled]).finally(()=>resolving.delete(token));
    if(!source||token.cancelled||closing)return {ok:false,code:'cancelled'};
    const {report,file}=source;
    const args=action==='deep'?{
      packageName:report.scene==='boot'?'':report.packageName||report.foregroundPackage||'',scene:report.scene,refreshHz:report.refreshHz
    }:action==='timeline'?{startMs:input.startMs,endMs:input.endMs,pid:input.pid,filter:input.filter,mode:input.mode,tid:input.tid}:
      {sql:input.sql};
    const key=JSON.stringify([action,file.key,args]);
    if(cache.has(key))return {ok:true,result:cache.get(key)};
    if(queue.length>=10)return {ok:false,code:'busy'};
    return new Promise(resolve=>{
      const match=[active,...queue].find(item=>item&&!item.cancelled&&item.key===key);
      if(match){match.waiters.push(resolve);return;}
      queue.push({action,id,key,args,file,waiters:[resolve]});
      next();
    });
  }
  function close(){
    if(closing)return closing;
    for(const token of resolving)token.cancel();
    for(const item of queue.splice(0))for(const done of item.waiters)done({ok:false,code:'cancelled'});
    if(active){clearTimeout(active.timer);clearTimeout(active.kill);}
    cache.clear();
    closing=stop().then(()=>{if(active)finish({error:'cancelled'});});
    return closing;
  }
  return {handle,close,version};
}
function forApp(app){
  const dir=app.isPackaged?path.join(process.resourcesPath,'perfetto'):path.join(__dirname,'../../build/perfetto');
  return createProcessor({root:path.join(app.getPath('userData'),'performance-monitor','deep-traces'),executable:path.join(dir,name)});
}
module.exports={createProcessor,forApp};
