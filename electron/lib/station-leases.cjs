'use strict';
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { atomicWrite } = require('./ai-workspace-history.cjs');

const held = new Set(['reserved','running','protected','reconcile']);
const finished = new Set(['completed','cancelled','failed','stale']);
const text = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !/[\p{C}]/u.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const reject = code => ({ok:false,code});
const ticket = () => 'task-' + Date.now() + '-' + randomUUID().replaceAll('-','');
const digest = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const overlap = (a,b) => a.resources.some(key => b.resources.includes(key));
function executorScope(grant) {
  if (!grant || grant.role !== 'executor' ||
      !text(grant.organization) || !text(grant.project) || !Array.isArray(grant.stations) ||
      !grant.stations.length || !grant.stations.every(text)) return null;
  return { organization:grant.organization, project:grant.project, stations:[...new Set(grant.stations)].sort(), owner:grant.owner || '',
    autoKey:grant.autoRun===true && /^[a-f0-9]{64}$/.test(grant.autoKey) ? grant.autoKey : '' };
}
const permitted = (scope,job) => !job.shared || Boolean(scope && job.project===scope.project &&
  job.organization===scope.organization && scope.stations.includes(job.stationId) &&
  (!job.runRef || job.owner===scope.owner));
const available = (db,job,scope) => db.dispatching && permitted(scope,job) && (db.online || (!job.shared && job.exclusive && job.allowOffline));

function resourceSet(plan) {
  if (!Array.isArray(plan.resources) || !plan.resources.length || !plan.resources.every(text)) return [];
  const keys = plan.resources.map(k=>/^port:com\d+$/i.test(k) ? k.toLowerCase() : k);
  if (plan.kind === 'firmware') keys.push('flash:'+plan.stationId);
  return [...new Set(keys)].sort();
}
function binding(plan) {
  return digest([plan.stationId,plan.stationRevision,plan.targetGeneration,plan.scriptId || '',
    plan.kind || 'task',resourceSet(plan),plan.fingerprint || '']);
}
function settle(db,at,scope) {
  for (const job of db.jobs) {
    if (job.status === 'reserved' && !available(db,job,scope)) {
      job.status='queued'; job.updatedAt=at;
    } else if (job.expiresAt <= at && ['reserved','running'].includes(job.status)) {
      job.status = job.status === 'reserved' ? 'stale' : 'reconcile';
      job.updatedAt=at;
    } else if (job.status === 'running' && !db.online && !(job.allowOffline && job.exclusive && !job.shared)) {
      job.status='reconcile'; job.updatedAt=at;
    }
  }
  const holders = db.jobs.filter(row=>held.has(row.status));
  const pending = db.jobs.filter(row=>row.status==='queued').sort((a,b)=>b.priority-a.priority || a.order-b.order);
  const waiting = [];
  for (const job of pending) {
    const peers = waiting.filter(other=>overlap(job,other));
    const blocker = holders.find(other=>overlap(job,other)) || peers[0];
    job.blockedBy = blocker && permitted(scope,blocker) ? blocker.owner : '';
    job.position = 1 + peers.length;
    if (!available(db,job,scope) || job.scheduledAt > at) continue;
    if (blocker) { waiting.push(job); continue; }
    Object.assign(job,{status:'reserved',position:0,fence:++db.fence,expiresAt:at+db.ttl,updatedAt:at});
    holders.push(job);
  }
}

function createStationLeases({ now=Date.now, ttl=120000, initial, persist=()=>{}, onChange, inspectDraft } = {}) {
  const listeners = new Set(onChange ? [onChange] : []);
  // Live authority never survives a process restart or a disconnected hub.
  let scope = null, epoch = 0;
  const canAccess = job=>Boolean(job && permitted(scope,job));
  const detached = job => job.shared===true && job.kind==='task' && job.status==='reconcile' &&
    !canAccess(job) && !job.resources.some(key=>key.startsWith('flash:'));
  let db = initial ? structuredClone(initial) : {version:1,revision:0,fence:0,online:true,dispatching:true,jobs:[],ttl};
  if (db.version!==1 || !Array.isArray(db.jobs) || !Number.isSafeInteger(db.fence) || !positive(ttl) ||
      !Number.isSafeInteger(db.revision) || typeof db.online!=='boolean' || typeof db.dispatching!=='boolean' ||
      db.jobs.some(row=>!text(row?.taskId) || !positive(row.stationRevision) || !resourceSet(row).length ||
        !Number.isSafeInteger(row.fence) || row.fence>db.fence || !Number.isSafeInteger(row.expiresAt) ||
        !held.has(row.status) && !finished.has(row.status) && !['pending-approval','queued'].includes(row.status)) ||
      new Set(db.jobs.map(row=>row.taskId)).size!==db.jobs.length) throw Error('QUEUE_CORRUPT');
  db.ttl = ttl;
  const snapshot = () => structuredClone(db);
  const result = job => ({ok:true,...structuredClone(job)});
  const find = id => db.jobs.find(row=>row.taskId===id);
  // One main-process transaction. Persist the fence before authorizing any
  // operation. A failed write never grants a lease or notifies an observer.
  function change(mutator) {
    const before=db;
    db=structuredClone(before);
    let answer;
    try {
      const at=now();
      answer=mutator(at);
      if (answer?.ok===false) { db=before; return answer; }
      settle(db,at,scope);
      db.revision++;
      persist(snapshot());
    } catch {
      db=before;
      return reject('QUEUE_STORAGE');
    }
    for (const notify of listeners) { try { notify(snapshot()); } catch { /* Isolated observers. */ } }
    return answer?.taskId ? result(answer) : {ok:true};
  }
  if (initial) {
    for(const row of db.jobs) {
      // Startup is not proof that an in-flight action failed. Never transfer
      // a protected resource until an explicit reconciliation.
      if (row.status==='running' || row.status==='protected') row.status='reconcile';
      if (row.status==='reserved') row.status='queued';
      if (row.shared && row.status==='queued' && !row.autoKey) row.status='pending-approval';
    }
    if (db.jobs.some(row=>row.shared && !finished.has(row.status))) db.online=false;
  }

  function tick() {
    const at=now();
    if (db.jobs.some(row=> ['running','reserved'].includes(row.status) && row.expiresAt<=at ||
      row.status==='queued' && row.scheduledAt<=at && !row.blockedBy && available(db,row,scope))) return change(()=>{});
    return {ok:true};
  }
  function enqueue(plan,draft=false) {
    if (!canAccess(plan)) return reject('STATION_FORBIDDEN');
    const taskId=plan?.taskId || ticket();
    if (!plan || ![taskId,plan.owner,plan.reason,plan.stationId].every(text) || !positive(plan.stationRevision) ||
      !(text(plan.targetGeneration) || Number.isSafeInteger(plan.targetGeneration)) || !resourceSet(plan).length ||
      !Number.isSafeInteger(plan.priority ?? 0) || !Number.isSafeInteger(plan.scheduledAt ?? 0)) return reject('INVALID_RESERVATION');
    const prior=find(taskId);
    if (prior) return prior.binding===binding(plan) ? result(prior) : reject('DUPLICATE_CONFLICT');
    return change(at=>{
      const job={
        taskId, stationId:plan.stationId,stationRevision:plan.stationRevision,targetGeneration:plan.targetGeneration,
        scriptId:plan.scriptId || '', kind:plan.kind || 'task', binding:binding(plan), resources:resourceSet(plan),
        owner:plan.owner.trim(), reason:plan.reason.trim(), priority:plan.priority ?? 0, scheduledAt:plan.scheduledAt ?? at,
        exclusive:plan.exclusive===true, allowOffline:plan.allowOffline===true, shared:plan.shared===true,
        status:draft?'pending-approval':'queued', position:0,blockedBy:'',fence:0,expiresAt:0,
        order:db.jobs.length,createdAt:at,updatedAt:at,
        ...(plan.shared && {organization:plan.organization,project:plan.project}),
        ...(plan.runRef && {runRef:plan.runRef}),
        ...(plan.autoKey && {autoKey:plan.autoKey,scriptDigest:plan.scriptDigest}),
        ...(plan.dispatchCode && {dispatchCode:plan.dispatchCode}),
      };
      db.jobs.push(job); return job;
    });
  }
  function start(taskId,plan) {
    const ticked=tick();
    if (!ticked.ok) return ticked;
    const job=find(taskId);
    if (!job || job.status!=='reserved' || !available(db,job,scope)) return reject('NOT_RESERVED');
    if (binding(plan)!==job.binding) {
      const stale=change(at=>Object.assign(find(taskId),{status:'stale',updatedAt:at}));
      return stale.ok ? reject('STALE_BINDING') : stale;
    }
    return change(at=>Object.assign(find(taskId),{
      status:job.kind==='firmware'?'protected':'running',updatedAt:at,expiresAt:at+ttl,dispatchCode:'',
    }));
  }
  function claim(plan) {
    if (find(plan.taskId)) return reject('DUPLICATE_CONFLICT');
    const prior=db.jobs.find(job=>held.has(job.status)&&overlap(job,{resources:resourceSet(plan)}));
    if (prior) return {...reject('RESOURCE_BUSY'),blockedBy:canAccess(prior) ? prior.owner : ''};
    if (!available(db,plan,scope)) return reject('DISPATCH_DISABLED');
    const reservation=enqueue(plan);
    if (!reservation.ok) return reservation;
    if (reservation.status!=='reserved') {
      change(at=>Object.assign(find(reservation.taskId),{status:'cancelled',updatedAt:at}));
      return {...reject('RESOURCE_BUSY'),blockedBy:reservation.blockedBy};
    }
    return start(reservation.taskId,plan);
  }
  function end(taskId,fence,status,reconcile) {
    const checked=tick();
    if (!checked.ok) return checked;
    const job=find(taskId);
    if (!canAccess(job) || !positive(fence) || job.fence!==fence || !['completed','failed','cancelled'].includes(status)) return reject('STALE_FENCE');
    if (finished.has(job.status) && job.status===status) return result(job);
    if (!(reconcile ? job.status==='reconcile' : ['running','protected'].includes(job.status))) return reject('STALE_FENCE');
    return change(at=>Object.assign(find(taskId),{status,updatedAt:at,expiresAt:0}));
  }
  async function queueDraft(request) {
    if (![request?.organization,request?.project,request?.stationId,request?.scriptId,request?.runKey,request?.approvedBy].every(text) || !positive(request.revision)) return reject('INVALID_RESERVATION');
    const stamp=epoch;
    const unattended=request.autoRun===true;
    const authorized=()=>stamp===epoch && db.online && scope?.owner===request.approvedBy && permitted(scope,{...request,shared:true}) &&
      (!unattended || scope.autoKey && scope.autoKey===request.autoKey && /^[a-f0-9]{64}$/.test(request.scriptDigest));
    if (!authorized()) return reject('STATION_FORBIDDEN');
    const runRef=digest([request.organization,request.project,request.runKey]);
    const existing=()=>{
      const prior=db.jobs.find(job=>job.runRef===runRef);
      return !prior ? null : !canAccess(prior) || prior.stationId!==request.stationId || prior.stationRevision!==request.revision || prior.scriptId!==request.scriptId
        ? reject('DUPLICATE_CONFLICT') : {ok:true,taskId:prior.taskId,status:prior.status};
    };
    const old=existing();
    if (old) return old;
    let plan;
    try { plan=await inspectDraft?.(request); } catch(error) {
      return reject(unattended ? require('./lab-automation.cjs').reasonFor(error.code || error.message) : 'PREFLIGHT_FAILED');
    }
    if (!authorized()) return reject('STATION_FORBIDDEN');
    if (!plan || plan.stationId!==request.stationId || plan.stationRevision!==request.revision) return reject('PREFLIGHT_FAILED');
    const again=existing();
    if (again) return again;
    const auto=unattended && plan.autoEligible===true && plan.kind==='task' && plan.scriptId===request.scriptId;
    const row=enqueue({...plan,taskId:ticket(),owner:request.approvedBy,reason:request.runKey,scriptId:request.scriptId,
      organization:request.organization,project:request.project,runRef,shared:true,allowOffline:false,
      ...(auto ? {autoKey:request.autoKey,scriptDigest:request.scriptDigest} :
        {dispatchCode:unattended?'MANUAL_REQUIRED':request.manualReason})},!auto);
    return row.ok ? {ok:true,taskId:row.taskId,status:row.status} : row;
  }
  function autoCurrent(taskId,fence) {
    const job=find(taskId);
    return !!job?.autoKey && job.autoKey===scope?.autoKey && job.shared && job.kind==='task' &&
      job.status==='reserved' && job.fence===fence && job.expiresAt>now() && available(db,job,scope);
  }
  function autoFailed(taskId,fence,code) {
    if(!autoCurrent(taskId,fence))return reject('STALE_FENCE');
    return change(at=>{
      const job=find(taskId);
      Object.assign(job,{dispatchCode:code,updatedAt:at,expiresAt:0});
      if(code==='RESOURCE_BUSY'){
        job.status='queued';job.scheduledAt=at+1500;
      }else if(['MANUAL_REQUIRED','AUTO_REVOKED','STATION_FORBIDDEN'].includes(code)){
        job.status='pending-approval';delete job.autoKey;
      }else job.status=code==='STALE_BINDING'?'stale':'failed';
    });
  }
  return {
    autoCurrent,autoFailed,
    snapshot,enqueue,start,tick,queueDraft,claim,canAccess,detached,authorityEpoch:()=>epoch,
    releaseDetached(revision,stamp,isRunning) {
      if (revision!==db.revision || stamp!==epoch) return reject('STALE_FENCE');
      const rows=db.jobs.filter(detached);
      if (!rows.length || rows.some(row=>isRunning(row.taskId))) return reject('STALE_FENCE');
      // Expire only the old reservation. No result is inferred or amended.
      return change(at=>{
        for(const row of db.jobs) if(detached(row)) Object.assign(row,{status:'stale',expiresAt:0,updatedAt:at});
      });
    },
    uncertain(taskId,fence) {
      const job=find(taskId);
      if (!job || job.fence!==fence || !['running','protected'].includes(job.status)) return reject('STALE_FENCE');
      return change(at=>Object.assign(find(taskId),{status:'reconcile',updatedAt:at}));
    },
    subscribe(fn) { listeners.add(fn); return ()=>listeners.delete(fn); },
    setOnline(value,grant) {
      const next=value===true ? executorScope(grant) : null;
      const changed=JSON.stringify(scope)!==JSON.stringify(next);
      const sameOwner=scope&&next&&JSON.stringify({...scope,autoKey:''})===JSON.stringify({...next,autoKey:''});
      if (!changed && db.online===value) return {ok:true};
      if (changed) { scope=next; epoch++; }
      const result=change(at=>{
        db.online=value===true;
        if (!changed) return;
        for (const job of db.jobs) {
          if (!job.shared) continue;
          if (job.autoKey && ['queued','reserved'].includes(job.status)) {
            // Reconnection may resume a never-started job only after the
            // same pairing and permission are verified in the next poll.
            if(!canAccess(job)||scope?.autoKey===job.autoKey){
              if (!canAccess(job)) Object.assign(job,{status:'queued',expiresAt:0,updatedAt:at});
              continue;
            }
            delete job.autoKey;
            Object.assign(job,{status:'pending-approval',dispatchCode:'AUTO_REVOKED',expiresAt:0,updatedAt:at});
            continue;
          }
          if (sameOwner) continue;
          if (job.status==='running') Object.assign(job,{status:'reconcile',updatedAt:at});
          if (['queued','reserved'].includes(job.status)) Object.assign(job,{
            status:'pending-approval',expiresAt:0,position:0,blockedBy:'',updatedAt:at,
          });
        }
      });
      if (!result.ok) { scope=null; epoch++; }
      return result;
    },
    setDispatching(value) { return change(()=>{ db.dispatching=value===true; }); },
    approve(taskId) {
      if (!canAccess(find(taskId)) || find(taskId).status!=='pending-approval') return reject('NOT_PENDING');
      return change(at=>Object.assign(find(taskId),{status:'queued',updatedAt:at,dispatchCode:''}));
    },
    cancel(taskId) {
      if (!canAccess(find(taskId)) || !['queued','reserved','pending-approval'].includes(find(taskId).status)) return reject('NOT_CANCELLABLE');
      return change(at=>Object.assign(find(taskId),{status:'cancelled',updatedAt:at,position:0,blockedBy:''}));
    },
    renew(taskId,fence) {
      const job=find(taskId);
      if (!canAccess(job) || job.fence!==fence || job.status!=='running' || job.expiresAt<=now()) return reject('STALE_FENCE');
      return change(at=>Object.assign(find(taskId),{expiresAt:at+ttl,updatedAt:at}));
    },
    complete:(id,fence,status)=>end(id,fence,status,false),
    reconcile:(id,fence,status)=>end(id,fence,status,true),
  };
}

let service;
function getStationLeases() {
  if (service) return service;
  const file=path.join(require('electron').app.getPath('userData'),'station-queue-v1.json');
  let initial;
  try {
    try { initial=JSON.parse(fs.readFileSync(file,'utf8')); }
    catch(error) { if(error.code!=='ENOENT') throw error; }
    service=createStationLeases({ initial, persist:value=>atomicWrite(file,JSON.stringify(value)),
    inspectDraft:request=>require('./task-center.cjs').inspectQueueDraft(request,request.autoRun===true) });
  } catch {
    // Never replace a corrupt journal with an empty one. The rest of the
    // desktop can still open; no managed lease is granted until recovery.
    const failed=()=>reject('QUEUE_CORRUPT');
    service={snapshot:()=>({jobs:[],online:false,dispatching:false,revision:0}),subscribe:()=>()=>{},canAccess:()=>false,authorityEpoch:()=>0,
      detached:()=>false,releaseDetached:failed,
      tick:failed,claim:failed,enqueue:failed,start:failed,approve:failed,queueDraft:failed,cancel:failed,
      setOnline:failed,setDispatching:failed,reconcile:failed,renew:failed,complete:failed,uncertain:failed};
  }
  return service;
}
module.exports={createStationLeases,getStationLeases,resourceSet,binding,ticket,digest};
