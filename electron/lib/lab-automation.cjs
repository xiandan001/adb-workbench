'use strict';
const { randomUUID }=require('node:crypto');
const { digest }=require('./station-leases.cjs');

function authorizeScripts(profile,scripts){
  const {pair,hub}=profile;
  return {id:randomUUID(),peer:hub.fingerprint,pairId:pair.id,stationId:pair.stationId,revision:pair.revision,
    scripts:scripts.slice(0,256).map(({scriptId,digest})=>({scriptId,digest}))};
}

function authorization({pair,hub,automation:a}){
  if(!a?.id||a.peer!==hub.fingerprint||a.pairId!==pair.id||a.stationId!==pair.stationId||a.revision!==pair.revision||
    !Array.isArray(a.scripts))return {autoRun:false};
  return {autoRun:true,autoKey:digest(a.id),approvedScripts:a.scripts};
}

const codes=new Set(['PREFLIGHT_FAILED','STATION_FORBIDDEN','QUEUE_STORAGE','QUEUE_CORRUPT','LAB_SCRIPT','LAB_TARGET','LAB_EXPIRED',
  'RESOURCE_BUSY','STALE_BINDING','MANUAL_REQUIRED','AUTO_REVOKED','AUTO_CHANGED','DEVICE_OFFLINE','DEVICE_UNAUTHORIZED',
  'SERIAL_UNAVAILABLE','IP_UNAVAILABLE','INPUT_MISSING','RUN_FAILED']);
function reasonFor(code){
  if(codes.has(code))return code;
  if(['TASK_TARGET_BUSY','TASK_SERIAL_BUSY','TASK_IP_BUSY'].includes(code))return 'RESOURCE_BUSY';
  if(code==='TASK_TARGET_UNAUTHORIZED')return 'DEVICE_UNAUTHORIZED';
  if(code==='TASK_TARGET_OFFLINE'||code==='TASK_TARGET_UNCONFIRMED')return 'DEVICE_OFFLINE';
  if(code==='TASK_STATION_SERIAL_CONFIRM')return 'MANUAL_REQUIRED';
  if(/^TASK_(STATION_)?SERIAL_/.test(code))return 'SERIAL_UNAVAILABLE';
  if(/^TASK_IP_/.test(code))return 'IP_UNAVAILABLE';
  if(/^TASK_FILE_/.test(code))return 'INPUT_MISSING';
  return 'PREFLIGHT_FAILED';
}

function permitted(auth,scriptId,hash){
  return auth?.autoRun===true && !!auth.autoKey &&
    auth.approvedScripts?.some(item=>item.scriptId===scriptId&&item.digest===hash)===true;
}

// Only drain locally authorized work after a fresh manager poll. A released
// resource alone cannot start an old order while the network is unavailable.
async function runReserved({queue,grant,scripts,prefix,runReservation,confirmStart}){
  if(!runReservation||!grant()?.autoRun)return;
  const epoch=queue.authorityEpoch();
  const belongs=job=>job.shared&&job.autoKey&&job.status==='reserved'&&job.reason.startsWith(prefix)&&queue.canAccess(job);
  queue.tick();
  for(const job of queue.snapshot().jobs.filter(belongs)){
    const current=()=>epoch===queue.authorityEpoch()&&queue.autoCurrent(job.taskId,job.fence)&&
      job.autoKey===grant()?.autoKey&&permitted(grant(),job.scriptId,job.scriptDigest);
    if(!current())continue;
    const unchanged=scripts().some(row=>row.scriptId===job.scriptId&&row.digest===job.scriptDigest);
    if(!unchanged){queue.autoFailed(job.taskId,job.fence,'STALE_BINDING');continue;}
    if(confirmStart){
      const permit=await confirmStart({orderId:job.reason.slice(prefix.length),taskId:job.taskId,autoKey:job.autoKey});
      if(!current())continue;
      if(permit?.cancelled){queue.cancel(job.taskId);continue;}
      if(permit?.allowed!==true){queue.autoFailed(job.taskId,job.fence,'STALE_BINDING');continue;}
    }
    let result;
    try{result=await runReservation(job,current);}
    catch{result={ok:false,code:'RUN_FAILED'};}
    if(!result?.ok&&current())queue.autoFailed(job.taskId,job.fence,reasonFor(result?.code));
  }
}
module.exports={authorizeScripts,authorization,permitted,codes,reasonFor,runReserved};
