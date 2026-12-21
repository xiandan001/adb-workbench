'use strict';
const path=require('node:path');
const {createReadStream}=require('node:fs');
const {createHash}=require('node:crypto');
const {connect}=require('./trace-processor-rpc.cjs');
const {name,sha256}=require('./trace-processor-version.cjs');
const {scenarios}=require('./performance-trace-parser.cjs');

// Only the import/reparse worker enters this path. Do not accept an arbitrary
// file just because the native engine recognizes its container or metadata.
const evidenceSql=`SELECT trace_start()/1e6 AS startMs,trace_end()/1e6 AS endMs,
    EXISTS(SELECT 1 FROM heap_profile_allocation) OR EXISTS(SELECT 1 FROM heap_graph_object)
    OR EXISTS(SELECT 1 FROM perf_sample) OR EXISTS(SELECT 1 FROM cpu_profile_stack_sample)
    OR EXISTS(SELECT 1 FROM gpu_slice) OR EXISTS(SELECT 1 FROM actual_frame_timeline_slice)
    OR EXISTS(SELECT 1 FROM sched WHERE dur>0) OR EXISTS(SELECT 1 FROM slice WHERE dur>=0)
    OR EXISTS(SELECT 1 FROM counter LIMIT 1 OFFSET 1) AS supported`;

function executable(){
  const root=path.resolve(__dirname,'../..');
  const dir=path.basename(root)==='app.asar.unpacked'?path.dirname(root):path.join(root,'build');
  return path.join(dir,'perfetto',name);
}

async function nativePreview(file,{bytes,digest,scene,check,progress}) {
  const binary=executable();
  const signature=createHash('sha256');
  for await(const part of createReadStream(binary)){
    check();
    signature.update(part);
  }
  if(signature.digest('hex')!==sha256)throw Error('unavailable');
  check();
  const rpc=connect(binary);
  const close=()=>rpc.close();
  const timer=setInterval(()=>{
    try{check();}catch{close();}
  },100);
  // Exit before the file worker's no-progress watchdog, including a stalled RPC.
  const stalled=setTimeout(close,45000);
  process.once('exit',close);
  try{
    const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(1024*1024);
    for(let at=0;at<bytes;){
      check();
      const {bytesRead}=await file.read(buffer,0,Math.min(bytes-at,buffer.length),at);
      if(!bytesRead)throw Object.assign(Error('changed'),{code:'changed'});
      const chunk=buffer.subarray(0,bytesRead);
      hash.update(chunk);
      await rpc.call(1,chunk);
      at+=bytesRead;
      stalled.refresh();
      progress();
    }
    if(hash.digest('hex')!==digest)throw Object.assign(Error('changed'),{code:'changed'});
    await rpc.call(2);
    const {rows:[row]}=await rpc.call(3,evidenceSql,1);
    check();
    if(!row?.supported||!Number.isFinite(row.startMs)||!Number.isFinite(row.endMs))return null;
    return {schemaVersion:1,scene,nativeOnly:true,clock:'unknown',unit:'ms',alignedToHost:false,
      startMs:row.startMs,endMs:row.endMs,eventCount:0,limited:true,clipped:false,
      events:[],anomalyCounts:{},unverified:scenarios[scene],stats:[]};
  }finally{
    clearInterval(timer);
    clearTimeout(stalled);
    process.off('exit',close);
    await close();
  }
}

async function finishPreview(parser,file,options) {
  let preview;
  try{preview=parser.finish();}
  catch(error){if(!error.nativeCandidate)throw error;}
  if(preview?.eventCount||preview?.clipped||preview?.recoveredLineEndings)return preview;
  try{
    const result=await nativePreview(file,options);
    if(result)return result;
  }catch(error){
    options.check();
    if(error.code==='changed')throw error;
    // A missing engine should not discard a readable legacy preview.
  }
  if(!preview)throw Error('unreadable_trace');
  return {...preview,nativeChecked:true};
}

module.exports={finishPreview};
