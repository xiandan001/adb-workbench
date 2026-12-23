'use strict';
const { digest } = require('./station-leases.cjs');

// Derive the complete resource set from main-process preflight, never from
// renderer-provided port names or device generations.
function taskPlan({ check, script, connection, taskId, devices=[] }) {
  const station = check?.station;
  const targets = check?.deviceGenerations || devices.map(row=>[row.id,row.generation]);
  const resources = targets.map(([id])=>'device:'+id);
  const ip = check?.ipTarget;
  if (connection?.path) resources.push('port:'+connection.path);
  if (ip) resources.push('ip:'+(ip.peerHost || ip.host)+':'+(ip.peerPort || ip.port));
  if (station?.board) resources.push('board:'+station.board.digest);
  if (station?.captureId) resources.push('capture:'+station.captureId.toLowerCase());
  return {
    taskId, kind:'task', scriptId:script.id, owner:'Desktop', reason:script.name || script.id,
    stationId:station?.id || 'local', stationRevision:station?.revision || 1, resources,
    targetGeneration:digest([targets,connection?.sessionId,ip?.sessionId,ip?.peerId]),
    fingerprint:check?.fingerprint || '',
  };
}

function createTaskAdmission(queue,onLost=()=>{}) {
  const active = new Map();
  const lost=taskId=>{
    const entry=active.get(taskId);
    if (!entry || entry.invalidated) return;
    clearInterval(entry.timer);
    entry.invalidated=true;
    onLost(taskId);
  };
  const off=queue.subscribe(state=>{
    if (!active.size) return;
    for(const job of state.jobs) if(job.status==='reconcile') lost(job.taskId);
  });
  function admit(plan,reservationId) {
    // An ordinary single-machine task has no managed station, but still may
    // not bypass a holder by omitting the station selection.
    if (!reservationId && plan.stationId==='local') {
      const resources = require('./station-leases.cjs').resourceSet(plan);
      const holder=queue.snapshot().jobs.find(job=>['running','reserved','reconcile','protected'].includes(job.status)
        && job.resources.some(resource=>resources.includes(resource)));
      return holder ? {ok:false,code:'RESOURCE_BUSY',blockedBy:queue.canAccess(holder) ? holder.owner : ''} : {ok:true};
    }
    const result = reservationId ? queue.start(reservationId,plan) : queue.claim(plan);
    if (!result.ok) return result;
    const {taskId,fence}=result;
    const timer=setInterval(()=>{
      if (!queue.renew(taskId,fence).ok) lost(taskId);
    },30000);
    timer.unref?.();
    active.set(taskId,{fence,timer});
    return {ok:true,taskId};
  }
  function finish(taskId,status) {
    const lease=active.get(taskId);
    if (!lease) return;
    clearInterval(lease.timer); active.delete(taskId);
    if (!status) return queue.uncertain(taskId,lease.fence);
    return queue.complete(taskId,lease.fence,status==='success'?'completed':status==='cancelled'?'cancelled':'failed');
  }
  return {
    admit,finish,
    mayReview(taskId,stationId) {
      const job=queue.snapshot().jobs.find(row=>row.taskId===taskId);
      return queue.canAccess(job) && job.stationId===stationId && job.status==='reserved';
    },
    dispose(){off(); for(const entry of active.values())clearInterval(entry.timer);active.clear();},
    current(taskId) {
      const lease=active.get(taskId);
      if (!lease) return true;
      const job=queue.snapshot().jobs.find(row=>row.taskId===taskId);
      return !lease.invalidated && queue.canAccess(job) && job.fence===lease.fence && job.status==='running' && job.expiresAt>Date.now();
    },
  };
}

function firmwareClaim(queue,stationId='local') {
  const claim=({id,platform})=>{
    const plan={taskId:'flash-'+id,stationId,stationRevision:1,kind:'firmware',targetGeneration:id,
      owner:'Desktop',reason:platform.toUpperCase(),resources:['flash:'+stationId]};
    const grant=queue.claim(plan);
    if(!grant.ok) return null;
    return (phase,unknown=false)=>unknown ? queue.uncertain(grant.taskId,grant.fence) :
      queue.complete(grant.taskId,grant.fence,['written','verified'].includes(phase)?'completed':phase==='cancelled'?'cancelled':'failed');
  };
  // Bind the operator's acknowledgement to one local, already interrupted job.
  const pending=()=>{
    if (stationId!=='local') return null;
    const rows=queue.snapshot().jobs.filter(job=>job.status==='reconcile' && job.stationId===stationId &&
      job.kind==='firmware' && job.shared===false && job.owner==='Desktop' && ['MTK','RK'].includes(job.reason) &&
      job.taskId==='flash-'+job.targetGeneration && job.resources.length===1 && job.resources[0]==='flash:local' && queue.canAccess(job));
    return rows.length===1 ? rows[0] : null;
  };
  claim.pending=()=>{
    const job=pending();
    if (!job) return null;
    return {platform:job.reason,release:()=>{
      const current=pending();
      return current?.taskId===job.taskId && current.fence===job.fence &&
        queue.reconcile(job.taskId,job.fence,'failed').ok===true;
    }};
  };
  return claim;
}

module.exports={taskPlan,createTaskAdmission,firmwareClaim};
