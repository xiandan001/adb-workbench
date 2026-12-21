'use strict';
const {Worker, isMainThread, workerData, parentPort} = require('node:worker_threads');
const {execFile} = require('node:child_process');
const {tr} = require('./localization.cjs');

// On Windows, CreateProcess can block even an asynchronous execFile call.
// Only short, buffered commands belong here. Long-lived streams keep their owner.
function serve(port, standalone=false) {
  const children = new Map();
  const close = () => { for (const proc of children.values()) proc.kill(); };
  let stopping=false;
  const finishStop=()=>{
    if(!children.size&&stopping){
      if(standalone)process.exit(0);
      else port.close();
    }
  };
  process.once('exit', close);
  port.on('message', event => {
    const {id, action, file, args, options}=standalone?event.data:event;
    if (action === 'stop') { stopping=true; close(); finishStop(); return; }
    if (stopping)return;
    if (action === 'cancel') { children.get(id)?.kill(); return; }
    const finish = (error, stdout='', stderr='') => {
      children.delete(id);
      if(stopping){finishStop();return;}
      port.postMessage({id,stdout,stderr,error:error && {
        message:error.message,code:error.code,killed:error.killed,signal:error.signal
      }});
    };
    try {
      const proc = execFile(file,args,{...options,windowsHide:true},finish);
      children.set(id,proc);
      proc.stdin?.end();
      port.postMessage({id,started:true});
    } catch (error) { finish(error); }
  });
  if(standalone)port.postMessage({ready:true});
}

function createRunner() {
  let worker, sequence=0, launching=null, ready=false, drain;
  const active=new Map(), queue=new Map();
  const complete=(job,result)=>{
    job.signal?.removeEventListener('abort',job.cancel);
    active.delete(job.id);queue.delete(job.id);
    if(launching===job.id)launching=null;
    if(!active.size&&!queue.size)worker?.unref?.();
    job.resolve(result);
  };
  const fail=(job,error)=>complete(job,{error,stdout:'',stderr:''});
  function pump(){
    if(!ready||launching!==null)return;
    for(const job of queue.values()){
      try{
        // Check binding and cancellation *after* waiting for the launch slot.
        job.check?.();
        worker.postMessage(job.request);
        launching=job.id;
        queue.delete(job.id);active.set(job.id,job);
        return;
      }catch(error){fail(job,error);}
    }
  }
  function reset(source,error){
    if(worker!==source)return;
    worker=null;ready=false;launching=null;
    // An interrupted operation must never be replayed on a replacement worker.
    for(const job of [...active.values(),...queue.values()])fail(job,error);
  }
  function launch(){
    const file=__filename.replace('app.asar\\','app.asar.unpacked\\');
    const isolated=process.platform==='win32'&&process.type==='browser'&&isMainThread;
    // A native failure during process creation must not take down the UI.
    const source=isolated?require('electron').utilityProcess.fork(file,['workbench-device-exec'],
      {serviceName:'Device commands',stdio:'ignore'}):new Worker(file,{workerData:{deviceExec:true}});
    worker=source;
    const unavailable=()=>new Error(tr('设备命令返回失败，请检查应用日志中的控制阶段。'));
    const startup=setTimeout(()=>{
      if(worker!==source||ready)return;
      reset(source,unavailable());
      if(isolated)source.kill();else void source.terminate();
    },10000);
    const online=()=>{
      clearTimeout(startup);
      if(worker===source){ready=true;pump();}
    };
    if(!isolated)source.once('online',online);
    source.on('message', result=>{
      if(worker!==source)return;
      if(isolated&&result.ready){online();return;}
      const job=active.get(result.id);
      if(!job)return;
      if(result.started){if(launching===job.id)launching=null;}
      else complete(job,result);
      pump();
    });
    const failed=()=>{clearTimeout(startup);reset(source,unavailable());};
    source.once('error',failed);
    source.once('exit',failed);
    source.unref?.();
  }
  function run(file,args,options,check,signal){
    return new Promise(resolve=>{
      const id=++sequence;
      if(drain){resolve({cancelled:true,stdout:'',stderr:''});return;}
      if(!worker)launch();
      worker.ref?.();
      const job={id,request:{id,action:'run',file,args,options},check,signal,resolve};
      job.cancel=()=>{
        if(active.has(id))worker.postMessage({id,action:'cancel'});
        else complete(job,{cancelled:true,stdout:'',stderr:''});
      };
      if(signal?.aborted){job.cancel();return;}
      signal?.addEventListener('abort',job.cancel,{once:true});
      queue.set(id,job);pump();
    });
  }
  function shutdown(){
    if(drain)return drain;
    if(!worker)return drain=Promise.resolve();
    const source=worker;
    drain=new Promise(resolve=>{
      const timeout=setTimeout(()=>{
        if(source.kill)source.kill();
        else void source.terminate();
      },1500);
      source.once('exit',()=>{clearTimeout(timeout);resolve();});
    });
    source.postMessage({action:'stop'});
    reset(source,Object.assign(new Error(tr('操作已取消')),{code:'DEVICE_WORKER_STOPPED'}));
    return drain;
  }
  return {run,shutdown};
}
if(process.type==='utility'&&process.argv.includes('workbench-device-exec'))serve(process.parentPort,true);
else if(!isMainThread&&workerData?.deviceExec)serve(parentPort);
module.exports={createRunner,...createRunner()};
