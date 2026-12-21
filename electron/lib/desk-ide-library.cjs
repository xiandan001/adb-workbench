'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {Worker}=require('node:worker_threads');
const {signatures}=require('./desk-ide-library-signatures.cjs');
const {tr}=require('./localization.cjs');

const fail=code=>{throw Object.assign(Error(code),{code});};
const pageSize=30;
const fingerprint=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)?value:'';

function* artifacts(jobs){
  for(const {id} of jobs.list()){
    const job=jobs.get(id);
    if(!job?.root)continue;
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

async function list(rows,{filter={},offset=0},guard){
  if(!Number.isSafeInteger(offset)||offset<0||!filter||typeof filter!=='object'||
    [filter.channel,filter.version,filter.signing].some(term=>term!==undefined&&(typeof term!=='string'||term.length>128))||
    [filter.from,filter.to].some(time=>time!==undefined&&!Number.isSafeInteger(time)))fail('INVALID');
  const items=[],projects=new Set();
  const {channel,version,signing}=Object.fromEntries(['channel','version','signing'].map(
    key=>[key,filter[key]?.trim().toLowerCase()||'']));
  const projectDefault=tr('项目默认签名');
  let count=0;
  for(const row of rows){
    projects.add(row.root);
    if(filter.root&&filter.root!==row.root||filter.from&&row.date<filter.from||filter.to&&row.date>=filter.to||
      channel&&!(row.channel+' '+row.variant).toLowerCase().includes(channel)||
      version&&!row.version.toLowerCase().includes(version)||
      signing&&![row.externalAlias||row.signingConfig||projectDefault,row.fingerprint].join(' ').toLowerCase().includes(signing))continue;
    if(count++>=offset&&items.length<pageSize)items.push(row);
  }
  await Promise.all(items.map(async row=>{
    try{await resolveFile(row);}
    catch(error){row.issue=error.code;}
  }));
  guard();
  return {items,projects:[...projects],count,offset,pageSize};
}

function createLibrary(options){
  const {jobs,reveal}=options;
  return async function library(request,context){
    const {signal,guard}=context;
    const {op,ids}=request;
    await jobs.load();
    guard();
    const rows=artifacts(jobs);
    if(op==='artifacts')return list(rows,request,guard);
    if(op!=='reveal'&&op!=='compare')return signatures(options,context,request,rows);
    const count=op==='compare'?2:1;
    if(!Array.isArray(ids)||ids.length!==count||new Set(ids).size!==count)fail('INVALID');
    // Resolve opaque history references afresh; no renderer-supplied file path.
    const selected=new Map();
    for(const row of rows)if(ids.includes(row.id))selected.set(row.id,row);
    if(selected.size!==count)fail('STALE');
    const files=await Promise.all(ids.map(id=>resolveFile(selected.get(id))));
    guard();
    const data=await inspectFiles(files,signal);
    for(const [index,id] of ids.entries()){
      if((await resolveFile(selected.get(id))).stamp!==files[index].stamp)fail('APK_CHANGED');
    }
    guard();
    if(op==='reveal')reveal(files[0].file);
    return data;
  };
}
module.exports={createLibrary};
