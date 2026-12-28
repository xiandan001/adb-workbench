'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');
const {sanitize}=require('./ai-workspace-evidence.cjs');

const {normalizeBuildProblem}=require('./desk-ide-build-diagnostics.cjs');

const maxJobs=50,maxBytes=24*1024*1024;
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const text=(value,max)=>typeof value==='string'&&value.length<=max&&!/\p{Cc}/u.test(value);
const projectRoot=root=>text(root,32767)&&path.isAbsolute(root)&&!/^[\\/]{2}/.test(root)&&path.resolve(root)===root;
const projectModule=name=>text(name,241)&&/^:(?:[\w.-]+(?::[\w.-]+)*)?$/.test(name);
const policyValid=entry=>projectRoot(entry?.root)&&Number.isInteger(entry.keep)&&entry.keep>=0&&entry.keep<=maxJobs;
const reject=code=>{throw Object.assign(Error(code),{code});};
const stages=['queued','build','sign','install','launch','completed','failed','cancelled'];
const terminal=['completed','failed','cancelled'];
const codes=new Set(['INVALID','STALE','INTERRUPTED','TIMEOUT','SOURCE_ENCODING','WRAPPER','JAVA','BUILD','APK','SPLIT','PACKAGE_MISMATCH',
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

const phases=new Set(['environment','sources','wrapper','daemon','configure','download','prepare','resources','compile','dex','package','inspect']);
function updateDetails(row,event,key){
  if(phases.has(event.phase))row.phase=event.phase;
  if(text(event.task,320)&&/^(?::[\w.-]+)+$/.test(event.task)&&diagnostic(event.task,key)===event.task)row.task=event.task;
  if(event.toolchain){
    const {javaSource,gradleSource,javaMajor,gradleVersion,daemon}=event.toolchain;
    row.toolchain={
      ...(['auto','reused','started','isolated'].includes(daemon)&&{daemon}),
      javaSource:['studio','environment','fallback'].includes(javaSource)?javaSource:'environment',
      gradleSource:['studio','environment','default'].includes(gradleSource)?gradleSource:'default',
      javaMajor:Number.isInteger(javaMajor)&&javaMajor>=8&&javaMajor<=99?javaMajor:0,
      gradleVersion:typeof gradleVersion==='string'&&/^\d{1,2}(?:\.\d{1,3}){1,2}$/.test(gradleVersion)?gradleVersion:'',
    };
  }
  if(event.problem){
    const problem=normalizeBuildProblem(event.problem);
    if(problem){
      if(problem.file && diagnostic(problem.file,key)!==problem.file){problem.file='';problem.line=0;}
      row.problem=problem;
    }
  }
  if(Number.isSafeInteger(event.lastActivityAt))row.lastActivityAt=event.lastActivityAt;
  if(Number.isSafeInteger(event.startedAt))row.startedAt=event.startedAt;
}

function artifact(result){
  const apk=result?.apk;
  if(!text(apk,1024)||!apk.toLowerCase().endsWith('.apk')||path.isAbsolute(apk)||apk.includes(':')||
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
  updateDetails(value,row);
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
  if(!uuid(id)||!projectRoot(root)||!projectModule(module)||!Number.isSafeInteger(started)||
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

// A retained APK is a library entry, not a hidden job. Store only display
// fields and the public file identity; never retain logs or retry parameters.
function detachedArtifact(row){
  const value=artifact(row);
  if(!value||!text(row.id,41)||!uuid(row.id.slice(0,36))||!/^:(0|[1-9]\d{0,3})$/.test(row.id.slice(36))||
    Number(row.id.slice(37))>=1024||!projectRoot(row.root)||!projectModule(row.module)||
    !text(row.variant,100)||!/^[A-Za-z]\w*$/.test(row.variant)||!Number.isSafeInteger(row.date))return;
  const {id,root,module,variant,date}=row;
  return {id,root,module,variant,date,apk:value.apk,size:value.size,sha256:value.sha256,
    version:value.version||'',packageName:value.packageName,signingConfig:value.signingConfig||'',
    channel:text(row.channel,100)?row.channel:variant,externalAlias:text(row.externalAlias,1024)?row.externalAlias:'',
    fingerprint:sha(row.fingerprint)?row.fingerprint:'',
    validFrom:Number.isSafeInteger(row.validFrom)?row.validFrom:undefined,
    validTo:Number.isSafeInteger(row.validTo)?row.validTo:undefined};
}

function detach(state,job){
  const {jobArtifacts}=require('./desk-ide-library.cjs');
  for(const row of jobArtifacts(job)){
    const value=detachedArtifact(row);
    if(value)state.artifacts.set(value.id,value);
  }
  state.metadata=null;
  state.jobs.delete(job.id);
  state.encoded.delete(job.id);
}

function summary(job){
  const {id,root,module,variant,stage,code,started,ended,progress,planId,planRevision,planName,position,deploy,deviceId}=job;
  const rows=job.items||[job];
  return {id,root,module,variant,stage,code,started,ended,progress,planId,planRevision,planName,position,deploy,deviceId,
    count:rows.length,completed:rows.filter(row=>row.stage==='completed').length,
    failed:rows.filter(row=>row.stage==='failed').length};
}

function cleanup(state,{jobIds=[],artifactIds=[],policy}){
  if(!Array.isArray(jobIds)||!Array.isArray(artifactIds)||policy!==undefined&&!policyValid(policy))reject('INVALID');
  const next={jobs:new Map(state.jobs),encoded:new Map(state.encoded),
    artifacts:new Map(state.artifacts),policies:new Map(state.policies)};
  if(policy){
    if(policy.keep)next.policies.set(policy.root,policy.keep);
    else next.policies.delete(policy.root);
  }
  for(const id of jobIds){
    const job=next.jobs.get(id);
    if(!job)reject('STALE');
    if(!terminal.includes(job.stage))reject('BUSY');
    detach(next,job);
  }
  for(const id of artifactIds){
    if(next.artifacts.delete(id))continue;
    if(!text(id,41))reject('INVALID');
    const jobId=id.slice(0,36),index=Number(id.slice(37));
    let job=next.jobs.get(jobId);
    if(!job||id!==jobId+':'+index||!(job.items||[job])[index]?.result?.apk)reject('STALE');
    if(!terminal.includes(job.stage))reject('BUSY');
    if(job===state.jobs.get(jobId)){
      job={...job,revision:job.revision+1};
      if(job.items)job.items=job.items.slice();
      next.jobs.set(jobId,job);
    }
    if(job.items){
      job.items[index]={...job.items[index]};
      delete job.items[index].result;
    }else delete job.result;
  }
  return next;
}

function metadata(state){
  if(!state.metadata){
    const policies=[...state.policies].map(([root,keep])=>({root,keep}));
    const json='],"artifacts":'+JSON.stringify([...state.artifacts.values()])+',"policies":'+JSON.stringify(policies)+'}';
    state.metadata={json,bytes:Buffer.byteLength(json)};
  }
  return state.metadata;
}

function createHistory(settings){
  const file=settings&&settings+'.builds.json';
  let state={jobs:new Map(),encoded:new Map(),artifacts:new Map(),policies:new Map()};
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
        state.jobs.set(job.id,job);
      }catch{ /* A corrupt entry must not hide the remaining builds. */ }
    }
    if(Array.isArray(data.artifacts))for(const row of data.artifacts){
      const value=detachedArtifact(row);
      if(value&&!state.jobs.has(value.id.slice(0,36)))state.artifacts.set(value.id,value);
    }
    if(Array.isArray(data.policies))for(const policy of data.policies){
      if(policyValid(policy)&&policy.keep)state.policies.set(policy.root,policy.keep);
    }
    if(data.jobs.some(job=>!terminal.includes(job?.stage)))await save();
  }
  const load=()=>loading??=read().catch(()=>{writable=false;});
  function add(job){
    const {jobs}=state;
    jobs.set(job.id,job);
    if(jobs.size>maxJobs){
      const oldest=[...jobs.values()].find(row=>terminal.includes(row.stage));
      if(oldest)detach(state,oldest);
    }
  }
  async function write(next,strict){
    if(!file)return;
    if(await fs.realpath(path.dirname(file))!==path.dirname(file))throw Error('INVALID');
    const {jobs,encoded,artifacts}=next;
    let total=100;
    for(const job of jobs.values()){
      if(encoded.get(job.id)?.revision!==job.revision){
        const json=JSON.stringify(project(job));
        encoded.set(job.id,{revision:job.revision,json,bytes:Buffer.byteLength(json)+1});
      }
      total+=encoded.get(job.id).bytes;
    }
    if(!strict){
      for(const job of jobs.values()){
        if(total<=maxBytes)break;
        if(job.ended&&jobs.size>1){total-=encoded.get(job.id).bytes;detach(next,job);}
      }
      // Only automatic checkpoints may expire old index entries at the
      // existing byte limit. Explicit user edits either fit or fail intact.
      let excess=total+metadata(next).bytes-maxBytes;
      for(const [id,row] of artifacts){
        if(excess<=0)break;
        artifacts.delete(id);
        next.metadata=null;
        excess-=Buffer.byteLength(JSON.stringify(row))+1;
      }
    }
    const tail=metadata(next);
    if(total+tail.bytes>maxBytes)throw Error('LIMIT');
    const entries=[...jobs.keys()].map(id=>encoded.get(id).json);
    await atomicWriteAsync(file,'{"version":1,"jobs":['+entries.join(',')+tail.json);
  }
  function save(){
    if(!file||!writable)return pending;
    pending=pending.then(()=>write(state,false)).catch(()=>{ /* Retry on the next checkpoint. */ });
    return pending;
  }
  async function commitCleanup(change={}){
    await load();
    if(!writable)reject('HISTORY_WRITE');
    const commit=pending.then(async()=>{
      const next=cleanup(state,change);
      try{await write(next,true);}catch{reject('HISTORY_WRITE');}
      state=next;
    });
    pending=commit.catch(()=>{ /* Report to this caller without blocking later writes. */ });
    return commit;
  }
  function list(root,module){
    return [...state.jobs.values()].reverse().filter(job=>(!root||root===job.root)&&(!module||module===job.module)).map(summary);
  }
  return {load,list,add,save,get:id=>id?state.jobs.get(id):[...state.jobs.values()].at(-1),flush:()=>pending,
    detached:()=>[...state.artifacts.values()],retention:root=>state.policies.get(root)||0,writable:()=>writable,commitCleanup};
}

module.exports={createHistory,errorCode,diagnostic,updateDetails};
