'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {INDEX_FILES,readIndexPage}=require('./performance-trace-index.cjs');
const {traceAnomaly,durationLimits}=require('./performance-trace-anomaly.mjs');

const kinds=[...Object.keys(durationLimits),'memory','io','drop'];
const fail=code=>{throw Object.assign(Error(code),{code});};
function anomalyTotal(summary,kind) {
  if(kind!==''&&!kinds.includes(kind))fail('invalid');
  const counts=summary?.anomalyCounts;
  if(!counts)fail('changed');
  const total=(kind?[kind]:kinds).reduce((n,key)=>n+(counts[key]??0),0);
  if(!Number.isSafeInteger(total)||total<0||total>summary.eventCount)fail('invalid');
  return total;
}

async function stamp(raw) {
  const stat=await fs.lstat(raw,{bigint:true}).catch(()=>fail('missing'));
  if(!stat.isFile()||stat.nlink!==1n)fail('changed');
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
}

async function discard(dir) {
  if(!dir)return;
  // Only our private, newly allocated directory and the writer's fixed files.
  const stat=await fs.lstat(dir).catch(()=>null);
  if(!stat?.isDirectory()||stat.isSymbolicLink())return;
  await Promise.all(INDEX_FILES.map(name=>fs.unlink(path.join(dir,name)).catch(()=>{})));
  await fs.rmdir(dir).catch(()=>{});
}

// Keep at most one local cache. No index paths or event payloads from the renderer.
function createTracePages(root) {
  let current;
  function clear(id) {
    if(!current||id&&current.id!==id)return;
    const old=current;
    current=null;
    return discard(old.dir);
  }
  // Attach the optional index to an existing import or reparse pass. Only
  // publish it once both the raw file and the report have been committed.
  async function staging(run) {
    const dir=await fs.mkdtemp(path.join(root,'.trace-pages-')).catch(()=>undefined);
    async function keep(job,raw,indexed) {
      if(!indexed||!dir)return;
      const shown=job.summary.events.filter(e=>traceAnomaly(e.kind,e.durationMs,e)).length;
      if(shown===anomalyTotal(job.summary,''))return;
      const identity=await stamp(raw).catch(()=>null);
      if(!identity)return;
      await clear();
      current={id:job.id,digest:job.digest,raw,stamp:identity,dir,summary:job.summary};
      return current;
    }
    try {
      return await run(dir,keep);
    } finally {
      if(current?.dir!==dir)await discard(dir);
    }
  }
  async function build(job,raw,work,run) {
    const before=await stamp(raw);
    return staging(async(dir,keep)=>{
      if(!dir)fail('storage');
      const {summary,indexed}=await run(dir);
      if(!indexed)fail('storage');
      if(before!==await stamp(raw))fail('changed');
      if(Atomics.load(work.abort,0))fail('cancelled');
      const result=await keep({...job,summary},raw,indexed);
      if(!result)fail('changed');
      return result;
    });
  }
  async function read(job,kind,offset,limit,prepare) {
    const total=anomalyTotal(job.summary,kind);
    if(!Number.isSafeInteger(offset)||offset<0||offset>=total)fail('invalid');
    const matches=event=>(!kind||kind===event.kind)&&!!traceAnomaly(event.kind,event.durationMs,event);
    const sample=job.summary.events.filter(matches);
    if(sample.length===total)return sample.slice(offset,offset+limit);
    const cache=current?.id===job.id&&current.digest===job.digest?current:await prepare();
    if(cache.cancelled)fail('cancelled');
    if(cache!==current||cache.digest!==job.digest||anomalyTotal(cache.summary,kind)!==total)fail('changed');
    if(await stamp(cache.raw)!==cache.stamp)fail('changed');
    try {
      const rows=await readIndexPage(cache.dir,kind,offset,limit);
      if(rows.length!==Math.min(total-offset,limit)||!rows.every(matches))fail('changed');
      return rows;
    } catch {
      if(cache===current)await clear();
      fail('changed');
    }
  }
  async function verifiedIndex(job) {
    const cache=current;
    if(!cache||cache.id!==job.id||cache.digest!==job.digest)return;
    if(await stamp(cache.raw)!==cache.stamp)fail('changed');
    if(current===cache)return cache.dir;
  }
  return {build,staging,read,clear,verifiedIndex};
}
module.exports={createTracePages,anomalyTotal};
