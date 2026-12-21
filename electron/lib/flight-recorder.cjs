const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {promisify}=require('node:util');
const zip=promisify(require('node:zlib').gzip),unzip=promisify(require('node:zlib').gunzip);
const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');
const BEFORE=30000, AFTER=15000, MAX=2**22;
const thresholds={cpu:90,memory:90,temperature:55};
const hash=data=>createHash('sha256').update(data).digest('hex');
const validId=value=>typeof value==='string' && /^[a-f0-9-]{36}$/.test(value);
const kinds=new Set(['disconnect','reboot','crash','anr','freeze','readback','ip-error','rs232-timeout']);
for(const status of ['black','dim','noise','freeze','no-signal','occluded','calibration']) kinds.add('display-'+status);
function triggers(row,keyword){
  const reasons=kinds.has(row.kind)?[row.kind]:[];
  for(const [k,v] of Object.entries(thresholds))if(Number.isFinite(row[k]) && row[k]>=v) reasons.push(k);
  if(keyword && row.text?.includes(keyword))reasons.push('keyword');
  return reasons;
}

async function createRing({root,clock=()=>performance.now(),wall=Date.now,quota=256*1024**2,keyword='',owner='',sources=[]}){
  await fs.mkdir(root,{recursive:true});
  const names=await fs.readdir(root);
  const clips=new Map(),locked=new Set(),recent=new Map();
  const sessionId=randomUUID();
  let used=0,dropped=0,error='',corrupt=0,pending=[],queueBytes=0;
  const ring=[];
  const filename=(id,suffix)=>path.join(root,id+suffix);
  const save=c=>atomicWriteAsync(filename(c.id,'.json'),JSON.stringify(c));
  async function readFile(file,max){
    const info=await fs.lstat(file);
    if(!info.isFile()||info.nlink!==1||info.size>max)throw Error('bad-file');
    return fs.readFile(file);
  }

  for(const name of names){
    if(!name.endsWith('.json')||!validId(name.slice(0,-5)))continue;
    try{
      const c=JSON.parse(await readFile(path.join(root,name),1024*1024));
      if(c.schemaVersion!==1||c.id+'.json'!==name||!c.parts.every(p=>validId(p.id)))throw Error('manifest');
      if(!c.closed){c.interrupted=true;c.closed=true;await save(c);}
      clips.set(c.id,c);
      for(const p of c.parts)locked.add(p.id);
    }catch{corrupt++;}
  }
  for(const name of names){
    if(!name.endsWith('.gz')||!validId(name.slice(0,-3)))continue;
    const info=await fs.lstat(path.join(root,name));
    if(!info.isFile()||info.nlink!==1)continue;
    used+=info.size;
    // Never prune when damaged metadata makes the lock state uncertain.
    if(!corrupt&&!locked.has(name.slice(0,-3)))ring.push({id:name.slice(0,-3),bytes:info.size,mono:-Infinity});
  }
  function push(row){
    if(error)return;
    const mono=clock(),at=wall();
    const bytes=Buffer.byteLength(JSON.stringify(row))+180;
    if(queueBytes+bytes>MAX-1024 || pending.length>=8192){dropped++;return;}
    pending.push({...row,mono,at,sessionId});queueBytes+=bytes;
  }
  function state(){
    return {quota,used,error,corrupt,dropped,thresholds,clips:[...clips.values()].sort((a,b)=>b.at-a.at).slice(0,200)
      .map(c=>({id:c.id,kind:c.kind,at:c.at,count:c.count,round:c.round,runId:c.runId,beforeMs:c.beforeMs,afterMs:c.afterMs,
        targetIndex:c.targetIndex,closed:c.closed,interrupted:c.interrupted,dropped:c.dropped}))};
  }

  async function flush(stop=false){
    if(error)return;
    const mono=clock(),batch=pending;
    pending=[];queueBytes=0;
    const dirty=new Set();
    try{
      while(ring.length && ring[0].mono<mono-BEFORE-1500){
        const oldest=ring.shift();
        if(locked.has(oldest.id))continue;
        await fs.unlink(filename(oldest.id,'.gz'));
        used-=oldest.bytes;
      }
      if(batch.length){
        const data=await zip(Buffer.from(JSON.stringify(batch)),{level:1});
        if(used+data.length>quota){error='quota';dropped+=batch.length;return;}
        const part={id:randomUUID(),mono,first:batch[0].mono,last:batch.at(-1).mono,sha256:hash(data),bytes:data.length};
        await atomicWriteAsync(filename(part.id,'.gz'),data);
        used+=part.bytes;
        ring.push(part);
      }
      for(const row of batch)for(const kind of triggers(row,keyword)){
        const key=JSON.stringify([kind,row.runId,row.stepId,row.fingerprint]);
        const last=recent.get(key);
        if(last&&row.mono-last.lastTrigger<=60000){
          last.count++;last.lastTrigger=row.mono;dirty.add(last);continue;
        }
        const c={id:randomUUID(),schemaVersion:1,sessionId,owner,sources,kind,at:row.at,mono:row.mono,firstTrigger:row.mono,
          lastTrigger:row.mono,triggerVersion:1,thresholds,keywordHash:keyword?hash(keyword):null,runId:row.runId,stepId:row.stepId,
          round:row.round,targetIndex:row.targetIndex,transactionId:row.transactionId,count:1,parts:[],closed:false};
        recent.set(key,c);clips.set(c.id,c);
      }
      for(const [key,c] of recent){
        if(!c.closed){
          const end=c.mono+AFTER, start=c.mono-BEFORE;
          const existing=new Set(c.parts.map(p=>p.id));
          for(const p of ring)if(p.last>=start && p.first<=end && !existing.has(p.id)){
            c.parts.push(p);locked.add(p.id);
          }
          c.beforeMs=Math.min(BEFORE,Math.max(0,c.mono-(c.parts[0]?.first??c.mono)));
          c.afterMs=Math.min(AFTER,Math.max(0,(c.parts.at(-1)?.last??c.mono)-c.mono));
          c.closed=stop||mono>=end;
          c.dropped=dropped;
          c.gaps=c.parts.filter((p,i)=>i>0 && p.first-c.parts[i-1].last>2500).length;
          dirty.add(c);
        }
        if(c.closed&&mono-c.lastTrigger>60000)recent.delete(key);
      }
      for(const c of dirty)await save(c);
    }catch(e){error=e.code==='ENOSPC'?'quota':'write';dropped+=batch.length;}
  }

  async function read(id){
    const clip=clips.get(id);
    if(!clip||!validId(id))throw Error('not-found');
    const events=[];
    let missing=0,total=0;
    for(const p of clip.parts){
      try{
        const data=await readFile(filename(p.id,'.gz'),MAX+1024);
        if(hash(data)!==p.sha256)throw Error('checksum');
        const body=await unzip(data,{maxOutputLength:MAX});
        total+=body.length;
        if(total>64*1024**2)throw Error('read-limit');
        const rows=JSON.parse(body);
        rows.forEach((row,index)=>{
          if(row.sessionId===clip.sessionId && row.mono>=clip.mono-BEFORE && row.mono<=clip.mono+AFTER)
            events.push({...row,partId:p.id,line:index+1});
        });
      }catch{missing++;}
    }
    return {clip:structuredClone(clip),events,missing};
  }
  return {push,flush,read,state,failed:()=>!!error,loss:()=>{dropped++;}};
}
module.exports={createRing,triggers};
