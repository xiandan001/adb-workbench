'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');
const {sanitize}=require('./ai-workspace-evidence.cjs');

const maxJobs=50,maxBytes=24*1024*1024;
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const text=(value,max)=>typeof value==='string'&&value.length<=max&&!/\p{Cc}/u.test(value);
const stages=['queued','build','sign','install','launch','completed','failed','cancelled'];
const terminal=['completed','failed','cancelled'];
const codes=new Set(['INVALID','STALE','INTERRUPTED','TIMEOUT','WRAPPER','JAVA','BUILD','APK','SPLIT','PACKAGE_MISMATCH',
  'SIGNING','SIGNING_V1','EXTERNAL_CHANGED','EXTERNAL_TOOLS','EXTERNAL_SIGN','EXTERNAL_OUTPUT',
  'DEVICE_CHANGED','OFFLINE','INSTALL','LAUNCH','PLAN_STALE']);
const errorCode=code=>codes.has(code)?code:'BUILD';

function diagnostic(line,key){
  if(typeof line!=='string'||!line)return;
  if(key&&[key.file,key.identity,key.storePassword,key.keyPassword].some(value=>value&&line.includes(value)))return;
  // Scrub before clipping: cutting off the "password=" prefix first can expose its value.
  return sanitize(line.slice(0,2048)).replace(/(?:\S*(?:password|passwd|token|secret|storeFile|api[_-]?key)|--(?:ks|key)-pass)["']?\s*(?:[=:]|\s).*/i,'[REDACTED]')
    .replace(/[\r\n]+/g,' ').slice(0,450);
}

function artifact(result){
  const apk=result?.apk;
  if(!text(apk,1024)||!apk.endsWith('.apk')||path.isAbsolute(apk)||apk.includes(':')||
      apk.split(/[\\/]/).some(part=>!part||part==='..'||part==='.')||
      !Number.isSafeInteger(result.size)||result.size<=0||!sha(result.sha256))return;
  const value={apk,size:result.size,sha256:result.sha256};
  if(sha(result.signerSha256))value.signerSha256=result.signerSha256;
  for(const key of ['signerValidFrom','signerValidTo'])if(Number.isSafeInteger(result[key]))value[key]=result[key];
  for(const [name,max] of Object.entries({packageName:200,version:80,signingConfig:64,activity:300})){
    if(text(result[name],max))value[name]=diagnostic(result[name])||'';
  }
  for(const key of ['installed','noLauncher'])if(result[key]===true)value[key]=true;
  return value;
}

// History is evidence, never a build capability. Project inputs, picker handles,
// credentials and arbitrary error/result objects must not cross this boundary.
function record(row,interrupted){
  if(!text(row?.variant,100)||!/^[A-Za-z]\w*$/.test(row.variant)||!stages.includes(row.stage))throw Error('INVALID');
  const value={variant:row.variant,stage:row.stage,progress:Number.isFinite(row.progress)?Math.min(100,Math.max(0,row.progress)):0};
  if(row.code)value.code=errorCode(row.code);
  if(row.grouped===true)value.grouped=true;
  if(interrupted&&!terminal.includes(row.stage))Object.assign(value,{stage:'cancelled',code:'INTERRUPTED'});
  if(sha(row.externalFingerprint))value.externalFingerprint=row.externalFingerprint;
  for(const [name,max] of Object.entries({flavor:100,packageName:200,signingConfig:64,externalAlias:1024})){
    if(text(row[name],max))value[name]=row[name];
  }
  if(row.steps){
    value.steps={};
    for(const step of ['build','sign','install','launch']){
      const state=row.steps[step];
      if(['queued','running','skipped',...terminal].includes(state))
        value.steps[step]=interrupted&&['queued','running'].includes(state)?'cancelled':state;
    }
  }
  value.lines=Array.isArray(row.lines)?row.lines.slice(-100).map(line=>diagnostic(line)).filter(Boolean):[];
  if(row.result)value.result=artifact(row.result);
  return value;
}

function project(job,restore=false){
  const {id,root,module,started,ended,revision,planId,planRevision}=job;
  if(!uuid(id)||!text(root,32767)||!path.isAbsolute(root)||/^[\\/]{2}/.test(root)||path.resolve(root)!==root||
      !text(module,241)||!/^:(?:[\w.-]+(?::[\w.-]+)*)?$/.test(module)||!Number.isSafeInteger(started)||
      !Number.isSafeInteger(revision))throw Error('INVALID');
  const interrupted=restore&&!terminal.includes(job.stage);
  const value={...record(job,interrupted),id,root,module,started,revision:revision+Number(interrupted),
    deploy:job.deploy===true,deviceId:text(job.deviceId,256)?job.deviceId:''};
  if(interrupted)value.ended=Date.now();
  else if(Number.isSafeInteger(ended))value.ended=ended;
  if(uuid(planId)&&uuid(planRevision)){
    Object.assign(value,{planId,planRevision});
    if(text(job.planName,64))value.planName=job.planName;
  }
  if(job.items){
    if(!Array.isArray(job.items)||!job.items.length||job.items.length>1024)throw Error('INVALID');
    value.items=job.items.map(item=>record(item,interrupted));
    value.index=Number.isInteger(job.index)&&job.items[job.index]?job.index:0;
    value.lines=value.items[value.index].lines;
  }
  return value;
}

function summary(job){
  const {id,root,module,variant,stage,code,started,ended,progress,planId,planRevision,planName,position,deploy,deviceId}=job;
  const rows=job.items||[job];
  return {id,root,module,variant,stage,code,started,ended,progress,planId,planRevision,planName,position,deploy,deviceId,
    count:rows.length,completed:rows.filter(row=>row.stage==='completed').length,
    failed:rows.filter(row=>row.stage==='failed').length};
}

function createHistory(settings){
  const file=settings&&settings+'.builds.json',jobs=new Map(),encoded=new Map();
  let loading,pending=Promise.resolve(),writable=true;
  async function read(){
    if(!file)return;
    if(await fs.realpath(path.dirname(file))!==path.dirname(file))throw Error('INVALID');
    const stat=await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error;});
    if(!stat)return;
    if(!stat.isFile()||stat.nlink!==1||stat.size>maxBytes||await fs.realpath(file)!==file)throw Error('INVALID');
    const handle=await fs.open(file,'r');
    let data;
    try{
      const opened=await handle.stat();
      if(opened.ino!==stat.ino||opened.dev!==stat.dev||opened.size!==stat.size)throw Error('INVALID');
      const bytes=Buffer.alloc(stat.size+1);
      if((await handle.read(bytes)).bytesRead!==stat.size)throw Error('INVALID');
      data=JSON.parse(bytes.subarray(0,stat.size).toString('utf8'));
    }finally{await handle.close();}
    if(data?.version!==1||!Array.isArray(data.jobs)||data.jobs.length>maxJobs)throw Error('INVALID');
    for(const entry of data.jobs){
      try{
        const job=project(entry,true);
        jobs.set(job.id,job);
      }catch{ /* A corrupt entry must not hide the remaining builds. */ }
    }
    if(data.jobs.some(job=>!terminal.includes(job?.stage)))await save();
  }
  const load=()=>loading??=read().catch(()=>{writable=false;});
  const drop=id=>{jobs.delete(id);encoded.delete(id);};
  function add(job){
    jobs.set(job.id,job);
    if(jobs.size>maxJobs)drop([...jobs.values()].find(row=>row.ended)?.id);
  }
  function save(){
    if(!file||!writable)return pending;
    const write=async()=>{
      if(await fs.realpath(path.dirname(file))!==path.dirname(file))throw Error('INVALID');
      let total=100;
      for(const job of jobs.values()){
        if(encoded.get(job.id)?.revision!==job.revision){
          const json=JSON.stringify(project(job));
          encoded.set(job.id,{revision:job.revision,json,bytes:Buffer.byteLength(json)+1});
        }
        total+=encoded.get(job.id).bytes;
      }
      for(const job of jobs.values()){
        if(total<=maxBytes)break;
        if(job.ended&&jobs.size>1){total-=encoded.get(job.id).bytes;drop(job.id);}
      }
      if(total>maxBytes)throw Error('LIMIT');
      const entries=[...jobs.keys()].map(id=>encoded.get(id).json);
      await atomicWriteAsync(file,'{"version":1,"jobs":['+entries.join(',')+']}');
    };
    pending=pending.then(write).catch(()=>{ /* Keep live jobs and retry on the next checkpoint. */ });
    return pending;
  }
  function list(root,module){
    return [...jobs.values()].reverse().filter(job=>(!root||root===job.root)&&(!module||module===job.module)).map(summary);
  }
  return {load,list,add,save,get:id=>id?jobs.get(id):[...jobs.values()].at(-1),flush:()=>pending};
}

module.exports={createHistory,errorCode,diagnostic};
