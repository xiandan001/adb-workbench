'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {Worker}=require('node:worker_threads');
const {createReadStream}=require('node:fs');
const {createHash}=require('node:crypto');
const {signatures}=require('./desk-ide-library-signatures.cjs');
const {tr}=require('./localization.cjs');

const fail=code=>{throw Object.assign(Error(code),{code});};
const pageSize=30;
const fingerprint=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)?value:'';

function* jobArtifacts(job){
  const {id}=job;
  for(const [index,row] of (job.items||[job]).entries()){
    const result=row.result;
    if(!result?.apk||!fingerprint(result.sha256))continue;
    const {apk,size,sha256,version,packageName,signerValidFrom,signerValidTo}=result;
    yield {id:id+':'+index,root:job.root,module:job.module,variant:row.variant,
      channel:row.flavor||row.variant,signingConfig:row.signingConfig||'',externalAlias:row.externalAlias||'',
      fingerprint:fingerprint(result.signerSha256)||fingerprint(row.externalFingerprint),
      validFrom:signerValidFrom,validTo:signerValidTo,
      date:job.ended||job.started,apk,size,sha256,version:version||'',packageName};
  }
}

function* artifacts(jobs){
  for(const {id} of jobs.list()){
    const job=jobs.get(id);
    if(job?.root)yield* jobArtifacts(job);
  }
  yield* jobs.detached?.()||[];
}
async function resolveFile({root,apk,size,sha256}){
  if(!path.isAbsolute(root)||/^[\\/]{2}/.test(root)||path.dirname(root)===root||
    (process.platform==='win32'&&!/^[a-z]:[\\/][^:]*$/i.test(root))||
    /[:\p{Cc}]/u.test(apk)||path.isAbsolute(apk)||!apk.toLowerCase().endsWith('.apk')||
    apk.split(/[\\/]/).includes('..')||!Number.isSafeInteger(size)||size<1||size>0xffffffff)fail('APK_CHANGED');
  const file=path.resolve(root,apk);
  if(!file.startsWith(root+path.sep))fail('APK_CHANGED');
  const stat=await fs.lstat(file).catch(error=>fail(error.code==='ENOENT'?'APK_MISSING':'APK_CHANGED'));
  if(!stat.isFile()||stat.nlink!==1||stat.size!==size||await fs.realpath(file).catch(()=>null)!==file)fail('APK_CHANGED');
  return {file,size,sha256,stamp:[stat.dev,stat.ino,stat.mtimeMs,stat.ctimeMs].join(':')};
}

// Revealing a file needs its verified identity, not APK parsing or a Blob
// across a worker lifetime. Close the read handle before invoking Explorer.
async function verifyForReveal({file,sha256,size},signal){
  const hash=createHash('sha256');
  try{
    const stream=createReadStream(file,{signal,end:size-1,highWaterMark:256*1024});
    for await(const chunk of stream)hash.update(chunk);
  }catch(error){
    if(signal.aborted)fail('STALE');
    fail(error.code==='ENOENT'?'APK_MISSING':'APK_CHANGED');
  }
  if(hash.digest('hex')!==sha256)fail('APK_CHANGED');
  return {};
}

function inspectFiles(files,signal){
  return new Promise((resolve,reject)=>{
    if(signal.aborted)fail('STALE');
    const name=path.join(__dirname,'desk-ide-library-worker.cjs')
      .replace(path.sep+'app.asar'+path.sep,path.sep+'app.asar.unpacked'+path.sep);
    const worker=new Worker(name,{workerData:files,resourceLimits:{maxOldGenerationSizeMb:192}});
    const stop=()=>{void worker.terminate();};
    const timeout=setTimeout(stop,90000);
    const error=code=>reject(Object.assign(Error(code),{code}));
    signal.addEventListener('abort',stop,{once:true});
    worker.once('message',value=>value.code?error(value.code):resolve(value));
    worker.once('error',()=>error('APK'));
    worker.once('exit',()=>{
      clearTimeout(timeout);
      signal.removeEventListener('abort',stop);
      error(signal.aborted?'STALE':'TIMEOUT');
    });
  });
}

function matchArtifact(filter={}){
  if(!filter||typeof filter!=='object'||Array.isArray(filter)||
    filter.root!==undefined&&typeof filter.root!=='string'||
    [filter.channel,filter.version,filter.signing].some(term=>term!==undefined&&(typeof term!=='string'||term.length>128))||
    [filter.from,filter.to].some(time=>time!==undefined&&!Number.isSafeInteger(time)))fail('INVALID');
  const {channel,version,signing}=Object.fromEntries(['channel','version','signing'].map(
    key=>[key,filter[key]?.trim().toLowerCase()||'']));
  const projectDefault=tr('项目默认签名');
  return row=>!(filter.root&&filter.root!==row.root||filter.from&&row.date<filter.from||filter.to&&row.date>=filter.to||
      channel&&!(row.channel+' '+row.variant).toLowerCase().includes(channel)||
      version&&!row.version.toLowerCase().includes(version)||
      signing&&![row.externalAlias||row.signingConfig||projectDefault,row.fingerprint].join(' ').toLowerCase().includes(signing));
}

async function list(rows,{filter={},offset=0},guard){
  if(!Number.isSafeInteger(offset)||offset<0)fail('INVALID');
  const matches=matchArtifact(filter),projects=new Set(),available=[],batch=[];
  let bytes=0,missing=0;
  // A missing APK is not usable. Keep its history until explicit cleanup so
  // a temporarily disconnected drive or a restored file can reappear.
  async function collect(){
    guard();
    const checked=await Promise.all(batch.splice(0).map(async row=>{
      try{await resolveFile(row);}
      catch(error){
        if(error.code==='APK_MISSING')return null;
        return {...row,issue:error.code};
      }
      return row;
    }));
    for(const row of checked){
      if(!row){missing++;continue;}
      available.push(row);
      bytes+=row.size;
    }
  }
  for(const row of rows){
    projects.add(row.root);
    if(!matches(row))continue;
    batch.push(row);
    if(batch.length===16)await collect();
  }
  if(batch.length)await collect();
  guard();
  const count=available.length;
  if(offset>=count)offset=Math.max(0,Math.ceil(count/pageSize)-1)*pageSize;
  return {items:available.slice(offset,offset+pageSize),projects:[...projects],count,offset,pageSize,bytes,missing};
}

async function transferSource(row,{signal,guard},file){
  file??=await resolveFile(row);
  const verify=async stage=>{
    if(stage){
      const check=await fs.lstat(stage);
      if(!check.isFile()||check.nlink!==1||check.size!==file.size||await fs.realpath(stage)!==stage)fail('APK_CHANGED');
    }
    await verifyForReveal({...file,file:stage||file.file},signal);
    if((await resolveFile(row)).stamp!==file.stamp)fail('APK_CHANGED');
    guard();
  };
  return {file,verify};
}

function createLibrary(options){
  const {jobs,reveal}=options;
  let svn,batch;
  return async function library(request,context){
    const {signal,guard}=context;
    const {op,ids}=request;
    await jobs.load();
    guard();
    const rows=artifacts(jobs);
    if(op==='svnBatchPrepare'||op==='svnBatchRun'){
      batch??=require('./desk-ide-svn-batch.cjs').createBatch(options.svn,transferSource);
      return batch(request,context,new Map(Array.from(rows,row=>[row.id,row])));
    }
    if(op==='fscpDiscard'){
      svn?.discard(request.draft);
      return {};
    }
    if(op==='artifacts'){
      const data=await list(rows,request,guard);
      if(context.config?.root?.file)data.keep=jobs.retention?.(context.config.root.file)||0;
      return data;
    }
    const transfer=['svnPrepare','svnUpload','fscpPrepare','fscpPublish'].includes(op);
    if(!transfer&&op!=='reveal'&&op!=='compare')return signatures(options,context,request,rows);
    const count=op==='compare'?2:1;
    if(!Array.isArray(ids)||ids.length!==count||new Set(ids).size!==count)fail('INVALID');
    // Resolve opaque history references afresh; no renderer-supplied file path.
    const selected=new Map();
    for(const row of rows)if(ids.includes(row.id))selected.set(row.id,row);
    if(selected.size!==count)fail('STALE');
    const files=await Promise.all(ids.map(id=>resolveFile(selected.get(id))));
    guard();
    if(transfer){
      svn??=require('./desk-ide-svn.cjs').createSvn(options.svn);
      const row=selected.get(ids[0]);
      const {file,verify}=await transferSource(row,context,files[0]);
      return svn(request,context,row,file,verify);
    }
    const data=op==='reveal'?await verifyForReveal(files[0],signal):await inspectFiles(files,signal);
    for(const [index,id] of ids.entries()){
      if((await resolveFile(selected.get(id))).stamp!==files[index].stamp)fail('APK_CHANGED');
    }
    guard();
    if(op==='reveal')await reveal(files[0].file);
    return data;
  };
}
module.exports={createLibrary,artifacts,jobArtifacts,matchArtifact};
