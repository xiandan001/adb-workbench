'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {discardSpool,verifySpool,readParts}=require('./performance-trace-spool.cjs');

// Only the trace service may associate a trusted evidence binding with a
// private spool. No local paths, raw trace IDs or file data go to the basket.
const locations=new Map();
const keyFor=job=>createHash('sha256').update(JSON.stringify({kind:'perfetto',id:job.id,digest:job.digest})).digest('hex');
const target=(root,key)=>path.join(root,'.trace-ai-'+key);
const changed=()=>{throw Object.assign(Error('changed'),{code:'changed'});};
async function stageMaterial(root,job,signal,generate) {
  const dir=await fs.mkdtemp(path.join(root,'.trace-ai-tmp-')).catch(()=>{
    throw Object.assign(Error('storage'),{code:'storage'});
  });
  let published=false;
  try {
    const result=await generate(dir);
    if(!result.spool)return result;
    if(signal?.aborted)throw Object.assign(Error('cancelled'),{code:'cancelled'});
    const key=keyFor(job),destination=target(root,key);
    const existing=await fs.lstat(destination).catch(error=>{if(error.code!=='ENOENT')throw error;});
    if(existing){
      if(!existing.isDirectory()||existing.isSymbolicLink()||await fs.realpath(destination)!==destination)changed();
      // A second click for the same immutable trace can reuse its verified copy.
      try {await verifySpool(destination,result.spool,{signal});}
      catch(error){
        if(signal?.aborted||error.code!=='changed')throw error;
        await discardSpool(destination);
        await fs.rename(dir,destination);
        published=true;
      }
    }else{
      await fs.rename(dir,destination);
      published=true;
    }
    locations.set(key,destination);
    return result;
  } finally {if(!published)await discardSpool(dir);}
}
async function removeMaterial(root,job) {
  const key=keyFor(job);
  locations.delete(key);
  await discardSpool(target(root,key));
}
function directory(key) {
  if(!/^[a-f0-9]{64}$/.test(key))changed();
  if(locations.has(key))return locations.get(key);
  if(!process.versions.electron)changed();
  return target(path.join(require('electron').app.getPath('userData'),'performance-monitor','deep-traces'),key);
}
async function* materialParts(entry,spool,signal) {
  const dir=directory(entry.provenance.binding);
  await verifySpool(dir,spool,{signal});
  yield* readParts(dir,spool,{signal});
}
module.exports={stageMaterial,removeMaterial,materialParts,keyFor};
