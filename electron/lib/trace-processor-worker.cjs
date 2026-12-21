'use strict';
const {parentPort,workerData}=require('node:worker_threads');
const {createReadStream}=require('node:fs');
const {createHash}=require('node:crypto');
const {connect}=require('./trace-processor-rpc.cjs');
const {checkSql}=require('./trace-processor-query.cjs');
const {sha256}=require('./trace-processor-version.cjs');
const {executable}=workerData;
let rpc,current,job,closing=false;
async function reset(){
  const previous=rpc;
  current=null;
  if(!previous)return;
  await previous.close();
  if(rpc===previous)rpc=null;
}
async function load(file,signal,progress){
  if(current===file.key&&!rpc?.closed)return;
  await reset();
  signal.throwIfAborted();
  {
    const hash=createHash('sha256');
    for await(const chunk of createReadStream(executable,{signal}))hash.update(chunk);
    if(hash.digest('hex')!==sha256)throw Error('engine');
  }
  signal.throwIfAborted();
  rpc=connect(executable);
  const hash=createHash('sha256');
  let read=0,last=0;
  try{
    for await(const chunk of createReadStream(file.path,{highWaterMark:1024*1024,signal})){
      hash.update(chunk);
      await rpc.call(1,chunk);
      read+=chunk.length;
      if(Date.now()-last>200){last=Date.now();progress({stage:'loading',completed:read,total:file.bytes});}
    }
    if(hash.digest('hex')!==file.digest||read!==file.bytes)throw Error('changed');
    await rpc.call(2);
    current=file.key;
  }catch(e){await reset();throw e;}
}
// These two evidence views are also queried before a deep analysis has
// initialized the standard library. Never accept a module name from IPC.
function evidenceQuery(input){
  const sql=checkSql(input);
  const tokens=sql.replace(/'(?:[^']|'')*'/g,"''");
  let prefix='';
  if(/\b(?:from|join)\s+android_binder_txns\b/i.test(tokens))prefix+='INCLUDE PERFETTO MODULE android.binder;\n';
  if(/\b(?:from|join)\s+android_input_events\b/i.test(tokens))prefix+='INCLUDE PERFETTO MODULE android.input;\n';
  return prefix+sql;
}
async function run({file,action,args,requestId},signal){
  const progress=info=>parentPort.postMessage({requestId,progress:info});
  const sql=action==='query'?evidenceQuery(args.sql):null;
  await load(file,signal,progress);
  signal.throwIfAborted();
  const query=async statement=>{
    signal.throwIfAborted();
    return (await rpc.call(3,statement)).rows;
  };
  if(action==='query'){
    const result=await rpc.call(3,sql,1000);
    if(result.columns.length>100||JSON.stringify(result).length>2000000)throw Error('limit');
    return result;
  }
  if(action==='timeline')return require('./trace-processor-tracks.cjs').timeline(query,args);
  if(action==='deep'){
    return require('./trace-insights.cjs').analyzeTrace(query,{...args,signal,onProgress:progress});
  }
  throw Error('invalid');
}
async function execute(input,signal){
  const {requestId}=input;
  try{
    const result=await run(input,signal);
    if(!signal.aborted)parentPort.postMessage({requestId,result});
  }catch(e){
    if(rpc?.closed)await reset();
    if(!signal.aborted)parentPort.postMessage({requestId,error:e.message,detail:e.detail});
  }
}
async function drain(){
  const active=job;
  active?.controller.abort();
  await Promise.all([reset(),active?.done]);
}
parentPort.on('message',async input=>{
  if(closing)return;
  if(input.action==='shutdown'){
    closing=true;
    await drain();
    parentPort.postMessage({stopped:true});
    parentPort.close();
    return;
  }
  if(input.action==='abort'){
    if(job&&job.id!==input.requestId)return;
    await drain();
    if(!closing)parentPort.postMessage({requestId:input.requestId,aborted:true});
    return;
  }
  const controller=new AbortController();
  job={id:input.requestId,controller,done:execute(input,controller.signal)};
  await job.done;
  job=null;
});
process.once('exit',()=>rpc?.close(Error('cancelled')));
