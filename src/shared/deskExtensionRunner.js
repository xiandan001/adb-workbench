import { allowedAction } from './deskExtension.js';

export async function evaluateExtension(row,index,input,{signal,progress=()=>{},storage,
  spawn=()=>new Worker(new URL('./deskExtensionWorker.js',import.meta.url),{type:'module'}),timeout=12000}){
  const action=await allowedAction(row,index,storage);
  if(!['diagnose','report'].includes(action.kind)||signal.aborted)throw Error('cancelled');
  const result=await new Promise((resolve,reject)=>{
    const worker=spawn();
    let timer,settled=false;
    function finish(error,value){
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
      worker.terminate();
      if(error)reject(error);
      else resolve(value);
    }
    const cancel=()=>finish(Error('cancelled'));
    const watchdog=()=>{
      clearTimeout(timer);
      timer=setTimeout(()=>finish(Error('timeout')),timeout);
    };
    signal.addEventListener('abort',cancel,{once:true});
    worker.onerror=worker.onmessageerror=()=>finish(Error('worker'));
    worker.onmessage=({data})=>{
      if(settled)return;
      if(data.error)finish(Error(data.error));
      else if(data.result)finish(null,data.result);
      else if(Number.isInteger(data.percent)){watchdog();progress(data.percent);}
    };
    watchdog();
    try{worker.postMessage({source:row.source,index,input});}
    catch(error){finish(error);}
  });
  await allowedAction(row,index,storage);
  if(signal.aborted)throw Error('cancelled');
  return result;
}
