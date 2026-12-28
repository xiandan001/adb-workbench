'use strict';
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {artifacts,matchArtifact}=require('./desk-ide-library.cjs');
const {inspectApk,trashApk}=require('./desk-ide-trash.cjs');

const fail=code=>{throw Object.assign(Error(code),{code});};
const owner=row=>row.id.split(':')[0];
const fileKey=row=>path.resolve(row.root,row.apk).toLowerCase();
const digestKey=row=>JSON.stringify([row.root,row.sha256,row.size]);
function selection(ids,rows){
  if(!Array.isArray(ids)||!ids.length||ids.length>65536)fail('INVALID');
  const set=new Set(ids);
  if(set.size!==ids.length||ids.some(id=>typeof id!=='string'))fail('INVALID');
  if(rows.filter(row=>set.has(row.id)).length!==set.size)fail('STALE');
  return set;
}

// Only IDs from the main process catalog enter a plan. Do not expand a filter
// a second time when confirming: newer files were not in the preview.
function candidates(history,rows,{kind,ids,filter}){
  if(kind==='history'||kind==='historyApks'){
    const jobs=selection(ids,history.list().filter(job=>job.ended));
    return {jobIds:[...jobs],targets:kind==='history'?[]:rows.filter(row=>jobs.has(owner(row)))};
  }
  if(kind==='apks'){
    const chosen=selection(ids,rows);
    return {jobIds:[],targets:rows.filter(row=>chosen.has(row.id))};
  }
  if(!['all','duplicates','missing'].includes(kind))fail('INVALID');
  return {jobIds:[],targets:rows.filter(matchArtifact(filter))};
}

function previewInfo(plan){
  return {token:plan.token,jobs:plan.jobIds.length,files:plan.files.length,missing:plan.missing.length,
    bytes:plan.files.reduce((total,item)=>total+item.row.size,0),skipped:plan.skipped};
}

async function planRemoval(rows,{jobIds,targets},kind,{signal,guard}){
  const plan={token:randomUUID(),jobIds,files:[],missing:[],skipped:0};
  if(!targets.length)return plan;
  const paths=new Map(),groups=new Map(),keepers=new Map();
  for(const row of rows)paths.set(fileKey(row),(paths.get(fileKey(row))||0)+1);
  const duplicates=kind==='duplicates';
  if(duplicates){
    targets.sort((a,b)=>b.date-a.date);
    for(const row of targets)groups.set(digestKey(row),(groups.get(digestKey(row))||0)+1);
  }
  for(const row of targets){
    guard();
    const key=digestKey(row);
    if(duplicates&&groups.get(key)<2)continue;
    if(paths.get(fileKey(row))>1){plan.skipped++;continue;}
    const info=await inspectApk(row,{signal,verify:duplicates});
    if(info.state==='missing'){
      if(!duplicates&&kind!=='retention')plan.missing.push(row);
    }else if(info.state!=='ready')plan.skipped++;
    else if(kind!=='missing'){
      const entry={row,stamp:info.stamp};
      if(duplicates&&!keepers.has(key))keepers.set(key,entry);
      else plan.files.push({...entry,keeper:keepers.get(key)});
    }
  }
  guard();
  return plan;
}

function createCleanup({history,trash}){
  let pending;
  const invalidate=()=>{pending=null;};
  async function apply(plan,{signal,guard},checkRetained){
    const artifactIds=[],verified=new Set();
    const result={jobs:plan.jobIds.length,files:0,bytes:0,missing:0,skipped:plan.skipped};
    try{
      for(const row of plan.missing){
        guard();
        const info=await inspectApk(row,{signal});
        if(info.state==='missing'){artifactIds.push(row.id);result.missing++;}
        else result.skipped++;
      }
      for(const {row,stamp,keeper} of plan.files){
        guard();
        if(keeper){
          const check=await inspectApk(keeper.row,{signal,verify:!verified.has(keeper)});
          if(check.state!=='ready'||check.stamp!==keeper.stamp){result.skipped++;continue;}
          verified.add(keeper);
        }
        const beforeTrash=checkRetained?()=>checkRetained(row):keeper&&keeperUnchanged;
        async function keeperUnchanged(){
          const check=await inspectApk(keeper.row,{signal});
          return check.state==='ready'&&check.stamp===keeper.stamp;
        }
        const moved=await trashApk(row,{signal,guard,trash,stamp,beforeTrash});
        if(moved.state==='trashed'){
          artifactIds.push(row.id);
          result.files++;
          result.bytes+=row.size;
        }else if(moved.state==='missing'){
          artifactIds.push(row.id);
          result.missing++;
        }else result.skipped++;
      }
      guard();
    }catch(error){
      // An interrupted operation can still have moved earlier files.
      if(artifactIds.length)await history.commitCleanup({artifactIds});
      throw error;
    }
    if(plan.jobIds.length||artifactIds.length)await history.commitCleanup({jobIds:plan.jobIds,artifactIds});
    return result;
  }
  async function run(request,context){
    const {op,kind,token,keep}=request;
    const {root,guard}=context;
    guard();
    if(!history.writable())fail('HISTORY_WRITE');
    if(op==='apply'){
      const plan=pending;
      invalidate();
      if(!plan||token!==plan.token)fail('STALE');
      return apply(plan,context);
    }
    invalidate();
    if(op==='policy'){
      if(!root||request.root!==root||!Number.isInteger(keep)||keep<0||keep>50)fail('INVALID');
      await history.commitCleanup({policy:{root,keep}});
      return {keep};
    }
    if(op!=='preview')fail('INVALID');
    const rows=[...artifacts(history)];
    const plan=await planRemoval(rows,candidates(history,rows,request),kind,context);
    guard();
    pending=plan;
    return previewInfo(plan);
  }
  async function prune(root,context){
    const count=history.retention(root);
    if(!count||!history.writable())return;
    const rows=[...artifacts(history)];
    const targets=rows.filter(row=>row.root===root).sort((a,b)=>b.date-a.date);
    const plan=await planRemoval(rows,{targets,jobIds:[]},'retention',context);
    // Multiple channels of a single build always occupy just one slot.
    const kept=new Set([...new Set(targets.map(owner))].slice(0,count));
    const retained=plan.files.filter(item=>kept.has(owner(item.row)));
    plan.files=plan.files.filter(item=>!kept.has(owner(item.row)));
    if(!plan.files.length||retained.length!==targets.filter(row=>kept.has(owner(row))).length)return;
    // Validate every channel of the newest build before it displaces a backup.
    // Recheck its matching channel immediately before each recycle operation.
    const newest=owner(targets[0]),channels=new Map();
    async function intact({row,stamp},verify){
      const check=await inspectApk(row,{signal:context.signal,verify});
      return check.state==='ready'&&check.stamp===stamp;
    }
    for(const item of retained){
      if(owner(item.row)!==newest)break;
      if(!await intact(item,true))return;
      channels.set(item.row.module+':'+item.row.variant,item);
    }
    return apply(plan,context,row=>intact(channels.get(row.module+':'+row.variant)||retained[0],false));
  }
  return {run,prune,invalidate};
}
module.exports={createCleanup};
