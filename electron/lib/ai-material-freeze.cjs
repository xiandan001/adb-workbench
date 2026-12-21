'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {Worker}=require('node:worker_threads');
const {tr,getLocale}=require('./localization.cjs');
const {normalizeSelection}=require('./ai-workspace-selection.cjs');
const {discardTextSpool}=require('./ai-material-spool.cjs');

const inlineBytes=1024*1024;
const token=()=>randomBytes(32).toString('hex');
const failure=(code,message)=>Object.assign(Error(message),{code,safe:true});
const cancelled=()=>failure('CANCELLED',tr('操作已取消'));
function materialRoot(){
  return process.versions.electron
    ? path.join(require('electron').app.getPath('userData'),'ai-workspace-materials')
    : process.env.VEYLO_AI_TEST_MATERIALS||path.join(require('node:os').tmpdir(),'awb-materials-'+process.pid);
}
function materialDir(binding){
  if(!/^[a-f0-9]{64}$/.test(binding))throw Error('invalid');
  return path.join(materialRoot(),binding);
}
async function discardMaterial(entry){
  if(entry?.provenance?.origin==='workspace-batches')await discardTextSpool(materialDir(entry.provenance.binding));
}

const running=new Set();
async function stopMaterialWorkers(){
  await Promise.allSettled([...running].map(stop=>stop()));
}

// Wait for each acknowledgement before reading the next piece. The worker
// never receives an unbounded array of strings via structured clone.
async function startWriter(kind,selection,dir,signal){
  const flag=new Int32Array(new SharedArrayBuffer(4));
  const file=path.join(__dirname,'ai-material-worker.cjs').replace(path.sep+'app.asar'+path.sep,path.sep+'app.asar.unpacked'+path.sep);
  const worker=new Worker(file,{workerData:{dir,kind,selection,flag,locale:getLocale()}});
  let pending,stopping,broken;
  const reject=error=>{broken=error;pending?.reject(error);pending=null;};
  const failed=()=>failure('AI_WORKER_FAILED',tr('AI 本机后台操作未完成，请重试。'));
  worker.on('error',()=>reject(failed()));
  worker.on('exit',()=>{if(pending)reject(failed());});
  worker.on('message',result=>{
    if(result?.failed)reject(failed());
    else {pending?.resolve(result);pending=null;}
  });
  function stop(){
    if(!stopping){
      Atomics.store(flag,0,1);reject(cancelled());
      signal?.removeEventListener('abort',stop);
      stopping=worker.terminate().finally(()=>running.delete(stop));
    }
    return stopping;
  }
  signal?.addEventListener('abort',stop,{once:true});
  running.add(stop);
  return {stop,send(chunk){
    if(signal?.aborted)throw cancelled();
    if(broken)throw broken;
    return new Promise((resolve,reject)=>{pending={resolve,reject};worker.postMessage(chunk);});
  }};
}

async function freezeSource(raw,index,selection,now,processor,signal,allowance,lineBudget){
  const {text,textChunks,...source}=raw;
  const prefix=[];
  let size=0,lines=0,run=0,writer,binding,dir,created=false,committed=false;
  async function send(value){
    if(writer)return writer.send(value);
    size+=Buffer.byteLength(value);
    // Neither a single model-sized line nor many tiny lines should force
    // the inline planner to split an atom or clone a large line-number array.
    for(let i=0;i<value.length;i++){
      if(value[i]==='\r'||value[i]==='\n'){lines++;run=0;}
      else if(++run>131072)break;
    }
    if(size<=allowance&&lines<lineBudget&&run<=131072){prefix.push(value);return;}
    binding=token();dir=materialDir(binding);
    await fs.mkdir(materialRoot(),{recursive:true,mode:0o700});
    if(await fs.realpath(materialRoot())!==materialRoot())throw Error('invalid');
    await fs.mkdir(dir,{mode:0o700});
    created=true;
    writer=await startWriter(source.kind,selection,dir,signal);
    for(const piece of prefix)await writer.send(piece);
    prefix.length=0;
    await writer.send(value);
  }
  try {
    for await(const value of textChunks?textChunks():[text]){
      if(signal?.aborted)throw cancelled();
      if(typeof value!=='string')throw failure('AI_EVIDENCE_INPUT',tr('证据选择无效或内容过长。'));
      for(let at=0;at<value.length;at+=131072)await send(value.slice(at,at+131072));
    }
    const frozen=await processor('freeze',{sources:[{...source,text:writer?'material':prefix.join('')}],
      selection:writer?{}:selection,now},{signal,locale:getLocale()});
    const entry={...frozen.entries[0],id:'E'+(index+1)};
    if(!writer)return entry;
    const {manifest,original,matched,redactions}=await writer.send(null);
    if(signal?.aborted)throw cancelled();
    delete entry.originalLineNumbers;
    entry.events=[];entry.originalLineCount=original;entry.selectedLineCount=matched;entry.redactions=redactions;
    if(!manifest)return {...entry,text:'',lineCount:0,retainedLineCount:0};
    const {ranges,...meta}=manifest;
    const outline=[JSON.stringify({scope:'workspace-batches',...meta}),...ranges];
    entry.text=outline.map((row,i)=>'[L'+(i+1)+'] '+row).join('\n');
    entry.lineCount=entry.retainedLineCount=outline.length;
    entry.truncated=!!entry.truncated||manifest.lines<matched;
    entry.provenance={origin:'workspace-batches',trust:'server-snapshot',binding};
    committed=true;
    return entry;
  } finally {
    if(writer)await writer.stop();
    if(created&&!committed)await discardTextSpool(dir);
  }
}

async function freezeMaterials(raw,requested,now,{processor,signal,filterTextChunksOnly=false}){
  const selection=normalizeSelection(requested),entries=[];
  try {
    let remaining=inlineBytes*2,lineBudget=30000;
    for(const source of raw){
      const filter=filterTextChunksOnly&&!source.textChunks?normalizeSelection():selection;
      const item=await freezeSource(source,entries.length,filter,now,processor,signal,Math.min(remaining,inlineBytes),lineBudget);
      entries.push(item);
      remaining=Math.max(0,remaining-Buffer.byteLength(item.text));
      lineBudget-=item.lineCount;
    }
    const data=await processor('bundle',{entries},{signal,locale:getLocale()});
    return {...data,selection};
  } catch(error) {
    await Promise.allSettled(entries.map(discardMaterial));
    if(signal?.aborted)throw cancelled();
    if(error.safe||error.code?.startsWith('AI_'))throw error;
    throw failure('AI_WORKER_FAILED',tr('AI 本机后台操作未完成，请重试。'));
  }
}
module.exports={freezeMaterials,discardMaterial,materialDir,stopMaterialWorkers};
