'use strict';
// File data never crosses the worker boundary. Only progress and the bounded
// event summary go to Electron's main process.
const {parentPort,workerData}=require('node:worker_threads');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createGunzip}=require('node:zlib');
const {pipeline}=require('node:stream/promises');
const {createHash}=require('node:crypto');
const {createTraceParser}=require('./performance-trace-parser.cjs');

const CHUNK=256*1024;
const DISK_RESERVE=64*1024*1024;
const fail=code=>{throw Object.assign(Error(code),{code});};

async function available(directory) {
  const disk=await fs.statfs(directory);
  return Math.max(0,disk.bavail*disk.bsize-DISK_RESERVE);
}
async function run({source,output,expected,options,abort,indexDir,ai}) {
  const cancelled=new Int32Array(abort);
  const check=()=>{if(Atomics.load(cancelled,0))fail('cancelled');};
  const before=await fs.lstat(source).catch(()=>fail(output?'import_failed':'missing'));
  if(!before.isFile()||before.nlink!==1||!Number.isSafeInteger(before.size)||!before.size||
     path.resolve(await fs.realpath(source))!==path.resolve(source))fail(output?'import_invalid':'missing');
  if(expected && before.size!==expected.bytes)fail('missing');
  const unchanged=stat=>stat.isFile()&&stat.nlink===1&&stat.dev===before.dev&&stat.ino===before.ino&&
    stat.size===before.size&&stat.mtimeMs===before.mtimeMs&&stat.ctimeMs===before.ctimeMs;
  const file=await fs.open(source,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  const digest=createHash('sha256');
  let bytes=0,last=0,remaining=0,lastDiskCheck=0,destination,index,evidence;
  const progress=(stage,processed,force=false)=>{
    const now=Date.now();
    if(force||now-last>=200) {
      parentPort.postMessage({progress:{stage,processed,total:before.size,bytes}});
      last=now;
    }
  };
  try {
    check();
    if(!unchanged(await file.stat()))fail('changed');
    const magic=Buffer.alloc(2);
    await file.read(magic,0,2,0);
    const gzip=output&&(path.extname(source).toLowerCase()==='.gz'||magic.readUInt16BE(0)===0x1f8b);
    if(output){
      remaining=await available(path.dirname(output));
      if(!gzip&&before.size>remaining)fail('storage');
      destination=await fs.open(output,'wx+',0o600);
    }
    if(indexDir&&options&&!options.focus)index=require('./performance-trace-index.cjs').createIndexWriter(indexDir);
    const format=ai&&require('./performance-trace-ai.cjs');
    if(ai&&!ai.dir)evidence=format.createAnomalyEvidence(ai,check);
    const sink=index||evidence;
    const parser=options?createTraceParser(sink?{...options,onAnomaly:sink.add}:options):null;
    let parseFailed=false;
    let read=0;
    // The uncompressed consumer completes the write before requesting another
    // chunk. zlib, by contrast, can still own its input while pulling ahead.
    const reusable=gzip?null:Buffer.allocUnsafe(CHUNK);
    async function* chunks(){
      while(read<before.size){
        check();
        const length=Math.min(CHUNK,before.size-read);
        const buffer=reusable||Buffer.allocUnsafe(length);
        const {bytesRead}=await file.read(buffer,0,length,read);
        if(!bytesRead)fail('changed');
        read+=bytesRead;
        yield buffer.subarray(0,bytesRead);
      }
    }
    const stage=output?'reading':parser?'parsing':'verifying';
    progress(stage,0,true);
    async function consume(stream){
      for await(const buffer of stream){
        check();
        if(parser&&!parseFailed){
          try {parser.write(buffer);}
          catch(error) {
            if(['cancelled','storage','ENOSPC','EDQUOT','EFBIG'].includes(error.code))throw error;
            if(output)fail('import_invalid');
            // Verify the digest even when a replaced file is no longer a trace.
            parseFailed=true;
          }
        }
        if(destination){
          if(bytes-lastDiskCheck>=16*1024*1024) {
            remaining=await available(path.dirname(output));
            lastDiskCheck=bytes;
          }
          if(buffer.length>remaining)fail('storage');
          remaining-=buffer.length;
          for(let at=0;at<buffer.length;){
            const {bytesWritten}=await destination.write(buffer,at,buffer.length-at);
            if(!bytesWritten)fail('storage');
            at+=bytesWritten;
          }
        }
        digest.update(buffer);
        bytes+=buffer.length;
        progress(stage,read);
      }
    }
    if(gzip)await pipeline(chunks(),createGunzip({chunkSize:CHUNK}),consume);
    else await consume(chunks());
    check();
    if(!unchanged(await file.stat())||!unchanged(await fs.lstat(source)))fail('changed');
    const hash=digest.digest('hex');
    if(expected&&hash!==expected.digest)fail('changed');
    if(parseFailed)fail('unreadable_trace');
    if(!bytes)fail('import_invalid');
    if(parser)progress('parsing',read,true);
    const summary=parser&&!ai&&!options.focus?await require('./trace-processor-preview.cjs').finishPreview(
      parser,destination||file,{bytes,digest:hash,scene:options.scene,check,progress:()=>progress('parsing',read)}
    ):parser?.finish();
    check();
    if(!unchanged(await file.stat())||!unchanged(await fs.lstat(source)))fail('changed');
    if(ai){
      const result=evidence?evidence.finish(summary):
        await format.indexedEvidence(ai.dir,ai.summary,ai,check,()=>progress('parsing',read));
      check();
      if(!unchanged(await fs.lstat(source)))fail('changed');
      return typeof result==='string'?{text:result}:result;
    }
    return {bytes,digest:hash,summary,...(index&&{indexed:index.finish(summary)})};
  } finally {
    index?.close();
    evidence?.close();
    await Promise.all([file.close(),destination?.close()]);
  }
}

run(workerData).then(result=>parentPort.postMessage({result}),async error=>{
  if(workerData.ai?.spoolDir)await require('./performance-trace-spool.cjs').discardSpool(workerData.ai.spoolDir);
  let code=workerData.output?'import_failed':'unreadable_trace';
  if(['storage','changed','missing','cancelled','import_failed','import_invalid'].includes(error.code))code=error.code;
  else if(['ENOSPC','EDQUOT','EFBIG'].includes(error.code))code='storage';
  else if(workerData.output&&(error.code?.startsWith('Z_')||['unreadable_trace','invalid_trace'].includes(error.message)))code='import_invalid';
  parentPort.postMessage({error:code});
});
