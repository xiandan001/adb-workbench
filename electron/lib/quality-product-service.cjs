'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {randomUUID}=require('node:crypto');
const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');
const {tr}=require('./localization.cjs');

const roles=['engineering','qa','release'];
const deny=()=>{throw Error(tr('验收依据已变化，请重新读取产品报告。'));};
const validReason=value=>typeof value==='string' && value.trim() && value.length<=300 && !/[\x00-\x1f\x7f]/.test(value);
const validRecord=item=>item && roles.includes(item.role) && /^[0-9a-f]{64}$/.test(item.key) && Number.isSafeInteger(item.at)
  && (['accept','return'].includes(item.action) || item.action==='replace' && item.role==='qa' &&
    typeof item.sourceId==='string' && typeof item.targetId==='string' && validReason(item.reason));

function applyReplacements(report,entries){
  if(!report.changes?.length)return report;
  const accepted=new Map(entries.filter(e=>e.key===report.key&&e.action==='replace').map(e=>[e.sourceId,e]));
  const changes=report.changes.map(change=>{
    const event=accepted.get(change.sourceId);
    return event?.targetId===change.targetId?{...change,reason:event.reason,at:event.at}:change;
  });
  const missing=report.absent.concat(changes.filter(c=>!c.reason).map(c=>c.name));
  return {...report,changes,missing,decision:missing.length?report.decision:report.currentDecision};
}

function selectRetests(report,id){
  const selected=report.cells.find(item=>item.taskId===id&&item.build===report.build);
  if(!selected?.conditions||selected.decision==='pass')deny();
  const list=[selected];
  for(const pair of selected.counterparts){
    const control=report.cells.find(row=>row.taskId===pair.taskId);
    if(!control || control.conditions!==selected.conditions||control.decision!=='pass')deny();
    list.push(control);
  }
  return list;
}

function reviewStatus(report,entries){
  const history=entries.filter(item=>item.key===report.key&&item.action!=='replace');
  const signed=[];
  for(const event of history) {
    if(event.action==='return')signed.length=0;
    else if(event.role===roles[signed.length])signed.push(event.role);
  }
  return {history,signed,next:roles[signed.length]||'',settled:signed.length===roles.length&&report.decision==='pass'};
}

function productService({directory,read,run,now=Date.now}){
  const file=path.join(directory,'quality-product-checks.json');
  let busy=false,last;
  async function journal(){
    try{
      const stat=await fs.lstat(file);
      if(!stat.isFile()||stat.nlink!==1||stat.size>4*1024*1024)deny();
      const data=JSON.parse(await fs.readFile(file,'utf8'));
      if(!Array.isArray(data)||!data.every(validRecord))deny();
      return data;
    }catch(error){if(error.code==='ENOENT')return [];throw error;}
  }
  return async function request(args,owner){
    if(busy||!/^task-\d+-[a-f\d]{1,32}$/i.test(args.taskId))deny();
    const frame=owner.mainFrame,active=()=>owner.mainFrame===frame&&!owner.isDestroyed();
    busy=true;
    try {
      const {taskId,action}=args;
      if(action!=='load'&&(!last||last.token!==args.token||last.owner!==owner||last.frame!==frame||
        last.taskId!==taskId||last.expires<=now()))deny();
      // Do not approve or start against the stale snapshot displayed by the renderer.
      let report=await read(taskId);
      if(!active())deny();
      if(report.unavailable)return {report};
      if(action!=='load'&&report.key!==last.key)deny();
      const entries=await journal();
      if(!active())deny();
      report=applyReplacements(report,entries);
      let trials;
      if(action==='retest'){
        const rows=selectRetests(report,args.sourceId);
        last=null;
        trials=[];
        const used=new Set();
        for(const row of rows){
          if(!active())break;
          const result=used.has(row.device)?null:await run(row,owner,active).catch(()=>null);
          if(result?.taskId)used.add(row.device);
          trials.push({id:row.taskId,started:result?.taskId||''});
        }
      }else if(action==='replace'){
        const gap=report.changes?.find(c=>c.sourceId===args.sourceId&&c.targetId===args.targetId);
        const target=report.cells.find(row=>row.taskId===gap?.targetId);
        if(!gap||gap.reason||args.role!=='qa'||target?.decision!=='pass'||!target.conditions||!validReason(args.reason))deny();
        entries.push({role:'qa',action,key:report.key,at:now(),sourceId:gap.sourceId,targetId:gap.targetId,reason:args.reason.trim()});
        report=applyReplacements(report,entries);
      }else if(action==='accept'||action==='return'){
        const status=reviewStatus(report,entries);
        const role=action==='return'&&status.settled?'release':status.next;
        if(!role||role!==args.role||action==='accept'&&report.decision!=='pass')deny();
        const record={role,action,key:report.key,at:now()};
        entries.push(record);
      }else if(action!=='load')deny();
      if(['accept','return','replace'].includes(action)){
        const bytes=JSON.stringify(entries);
        if(Buffer.byteLength(bytes)>4*1024*1024)deny();
        await atomicWriteAsync(file,bytes);
      }
      if(!active())deny();
      const token=randomUUID();
      last={token,key:report.key,owner,frame,taskId,expires:now()+300000};
      return {report,token,review:reviewStatus(report,entries),trials};
    }finally{busy=false;}
  };
}
module.exports={productService,reviewStatus,selectRetests};
