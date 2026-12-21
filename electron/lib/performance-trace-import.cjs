'use strict';
const path=require('node:path');
const {Worker}=require('node:worker_threads');

const extensions=['pftrace','perfetto-trace','perfetto','trace','gz'];
const fail=code=>{throw Object.assign(Error(code),{code});};
function displayName(value) {
  return path.win32.basename(value).replace(/[\p{Cc}\p{Cf}]/gu,'').trim();
}

function importName(file) {
  if(typeof file!=='string'||!path.isAbsolute(file)||/^[\\/]{2}/.test(file)||file.includes('\0')||
    file.slice(path.parse(file).root.length).includes(':'))fail('import_invalid');
  const ext=path.extname(file).slice(1).toLowerCase();
  if(!extensions.includes(ext))fail('import_invalid');
  return displayName(file);
}

// One short-lived worker owns file I/O, decompression, hashing and parsing.
// Reset the watchdog on progress rather than imposing a total duration limit.
function runTraceFile(task,work) {
  const priority=work.operation==='upgrade'||work.operation==='index'?'index':'report';
  return require('./workbench-resources.cjs').schedule(priority,async signal=>{
    const cancel=()=>Atomics.store(work.abort,0,1);
    if(Atomics.load(work.abort,0))fail('cancelled');
    signal.addEventListener('abort',cancel,{once:true});
    try {return await runFileWorker(task,work);}
    finally{signal.removeEventListener('abort',cancel);}
  },{source:'trace',signal:work.controller?.signal,interruptible:true,allowCancel:true}).catch(error=>{
    if(error.code==='CANCELLED')fail('cancelled');
    throw error;
  });
}
function runFileWorker(task,work) {
  const filename=path.join(__dirname,'performance-trace-file-worker.cjs')
    .replace(path.sep+'app.asar'+path.sep,path.sep+'app.asar.unpacked'+path.sep);
  return new Promise((resolve,reject)=>{
    const worker=new Worker(filename,{workerData:{...task,abort:work.abort.buffer},
      resourceLimits:{maxOldGenerationSizeMb:192}});
    let reply;
    const timeout=setTimeout(()=>{void worker.terminate();},60000);
    worker.on('message',message=>{
      if(message.progress){
        timeout.refresh();
        Object.assign(work.info,message.progress);
      } else reply=message;
    });
    worker.once('error',()=>{reply=null;});
    worker.once('exit',code=>{
      clearTimeout(timeout);
      if(Atomics.load(work.abort,0))return reject(Object.assign(Error('cancelled'),{code:'cancelled'}));
      if(code===0&&reply?.result)return resolve(reply.result);
      const reason=reply?.error||(task.output?'import_failed':'unreadable_trace');
      reject(Object.assign(Error(reason),{code:reason}));
    });
  });
}

module.exports={importName,runTraceFile,extensions,displayName};
