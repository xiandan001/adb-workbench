'use strict';

const { randomUUID } = require('node:crypto');
const { digest } = require('./station-leases.cjs');
const { permitted, codes:causes, reasonFor, runReserved } = require('./lab-automation.cjs');

const ONLINE_MS = 30_000, VALID_MS = 300_000;
const eligibilityHints=new Set(['auto','protocol','board','manual','ai','unknown']);
const closed = new Set(['completed','failed','cancelled','stale','rejected','revoked','expired']);
const cancellable = new Set(['paused','scheduled','held','sent','pending-approval','queued','reserved']);
const accepted = new Set(['pending-approval','queued','reserved','running','protected','reconcile','completed','failed','cancelled','stale','rejected']);
const fail = code => { throw Error(code); };
const id = value => typeof value==='string' && /^[a-z0-9._-]{1,128}$/i.test(value);
const hash = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const label = value => typeof value==='string' && /^[^\p{C}]{1,100}$/u.test(value) && !!value.trim();
const revision = value => Number.isSafeInteger(value) && value>0;
const fields = (item,keys) => item && typeof item==='object' && !Array.isArray(item) &&
  Object.keys(item).length===keys.length && keys.every(key=>Object.hasOwn(item,key));
const targetKeys = ['peerId','stationId','revision','scriptId','digest'];
const sameTarget = (a,b) => targetKeys.every(k=>a[k]===b[k]);
const validTarget = row => hash(row.peerId) && id(row.stationId) && revision(row.revision) && id(row.scriptId) && hash(row.digest);
const allowedScript = row => id(row?.scriptId) && label(row.name) && hash(row.digest);
const projectScript = ({scriptId,name,digest}) => ({scriptId,name,digest});
const matches = (scripts,order) => scripts.find(s=>s.scriptId===order.scriptId && s.digest===order.digest);

function serial() {
  let tail=Promise.resolve();
  return action=>{
    const next=tail.then(action);
    tail=next.catch(()=>{});
    return next;
  };
}

function createHub({initial,persist,authorize,pairingId,availableBackup=()=>true,now=Date.now}) {
  const ordered=serial(), stations=new Map();
  const startedAt=now();
  let jobs=structuredClone(initial?.jobs ?? []);
  if (initial!=null && (initial.version!==1 || !Array.isArray(initial.jobs) ||
    jobs.some(j=>!j || !id(j.id) || !id(j.requestId) || !validTarget(j) || !label(j.name) ||
      !(accepted.has(j.status)||closed.has(j.status)||['sent','cancelling','held'].includes(j.status)||
        j.status==='paused'&&j.undelivered===true&&['scheduled','held','sent'].includes(j.pausedFrom)||
        j.status==='scheduled'&&Number.isSafeInteger(j.scheduledAt)&&j.scheduledAt>j.createdAt&&j.scheduledAt-j.createdAt<=7*86400000)) ||
    new Set(jobs.map(j=>j.id)).size!==jobs.length)) fail('LAB_STORAGE');

  // A failed write must not make a dispatch visible on the next heartbeat.
  async function save(next) {
    try { await persist({version:1,jobs:next}); }
    catch { fail('LAB_STORAGE'); }
    jobs=next;
  }
  // Bind deliveries to a particular approved pairing, not just to a machine.
  // If removal was interrupted, the next pairing still cannot inherit orders.
  const tag = peerId => pairingId ? digest(pairingId(peerId) || '') : '';
  const allowed = row => authorize(row.peerId,row.stationId)===true;
  const current = row => allowed(row) && row.pairTag===tag(row.peerId);
  const online = row => now()-row.lastSeen<=ONLINE_MS;
  function attachBackups(batch,coverage,at) {
    if(!fields(coverage,['minutes','backups'])||!Number.isInteger(coverage.minutes)||coverage.minutes<1||coverage.minutes>1440||
      !Array.isArray(coverage.backups)||!coverage.backups.length||coverage.backups.length>batch.length)fail('LAB_REQUEST');
    const peers=new Set(batch.map(row=>row.peerId));
    const key=digest(coverage);
    for(const job of batch)job.coverageKey=key;
    for(const entry of coverage.backups) {
      if(!fields(entry,['peerId','target','minutes'])||!fields(entry.target,targetKeys)||!validTarget(entry.target)||
        !Number.isInteger(entry.minutes)||entry.minutes<1||entry.minutes>=coverage.minutes)fail('LAB_REQUEST');
      const job=batch.find(row=>row.peerId===entry.peerId);
      const target=entry.target;
      if(!job||job.backup||job.digest!==target.digest||peers.has(target.peerId))fail('LAB_REQUEST');
      const station=stations.get(target.peerId);
      const script=station&&matches(station.scripts,target);
      if(!station||!current(station)||!online(station)||station.revision!==target.revision||station.stationId!==target.stationId||
        !script||script.name!==job.name||!!job.autoKey!==!!script.automatic||!availableBackup(station.peerId))fail('LAB_TARGET');
      peers.add(target.peerId);
      job.backup={...target,pairTag:station.pairTag,latestStart:at+(coverage.minutes-entry.minutes)*60000,
        ...(script.automatic&&{autoKey:station.autoKey})};
    }
  }
  function fillGap(job,row,pilots) {
    const spare=job.backup,primary=stations.get(job.peerId);
    if(!spare || spare.peerId!==row.peerId || !['held','sent'].includes(job.status) || job.offeredAt!==undefined ||
      job.taskId || job.seq!==-1 || !current(job) || !current(spare) || row.lastSeen>spare.latestStart ||
      row.lastSeen-(primary?.lastSeen??startedAt)<=ONLINE_MS || !availableBackup(row.peerId) ||
      jobs.some(other=>other.peerId===row.peerId&&!closed.has(other.status)))return job;
    if(job.status==='held'){
      const pilot=pilots.get(job.waitFor);
      if(!pilot||!current(pilot)||pilot.status!=='completed'||!pilot.taskId||row.lastSeen-job.createdAt>3600000)return job;
    }else if(row.lastSeen-job.createdAt>VALID_MS)return job;
    const script=matches(row.scripts,spare);
    if(row.revision!==spare.revision||row.stationId!==spare.stationId||!script||script.name!==job.name||
      script.digest!==job.digest||!!script.automatic!==!!spare.autoKey||spare.autoKey&&spare.autoKey!==row.autoKey)return job;
    const original=Object.fromEntries(targetKeys.map(key=>[key,job[key]]));
    return {...job,...spare,original,backup:undefined,status:'sent',createdAt:row.lastSeen,updatedAt:row.lastSeen};
  }
  const snapshot = () => structuredClone({
    stations:[...stations.values()].filter(current).map(row=>({...row,online:online(row)})),
    jobs:jobs.filter(row=>row.status==='revoked'||allowed(row)).map(row=>row.status==='scheduled'&&now()-row.scheduledAt>VALID_MS?
      {...row,status:'expired'}:row),
  });
  async function dispatch(command, pilot = false, original = null) {
    const scheduled=fields(command,['requestId','targets','scheduledAt']);
    const covering=fields(command,['requestId','targets','coverage']);
    if((scheduled?pilot||!Number.isSafeInteger(command.scheduledAt):!covering&&!fields(command,['requestId','targets']))||
      !id(command.requestId)||!Array.isArray(command.targets)||
      !command.targets.length || command.targets.length>64 ||
      command.targets.some(t=>!fields(t,targetKeys)||!validTarget(t)) ||
      new Set(command.targets.map(t=>t.peerId)).size!==command.targets.length) fail('LAB_REQUEST');
    const {requestId,targets,scheduledAt,coverage}=structuredClone(command);
    return ordered(async()=>{
      if(!targets.every(allowed))fail('LAB_TARGET');
      if(original&&(!current(original)||targets.length!==1||!sameTarget(original,targets[0])))fail('LAB_TARGET');
      const previous=jobs.filter(j=>j.requestId===requestId);
      if(previous.length){
        if(previous[0].retestOf!==original?.taskId)fail('LAB_REQUEST');
        if(previous.length!==targets.length||!previous.every(j=>targets.some(t=>sameTarget(t,j.original||j))) ||
          previous[0].coverageKey!==(covering?digest(coverage):undefined) ||
          previous[0].scheduledAt!==scheduledAt || Boolean(previous[0].pilot)!==pilot || pilot&&!sameTarget(previous[0].original||previous[0],targets[0]))fail('LAB_REQUEST');
        return {ok:true,jobs:structuredClone(previous)};
      }
      const at=now();
      if(scheduled&&(scheduledAt<=at||scheduledAt-at>7*86400000))fail('LAB_REQUEST');
      const batch=targets.map(target=>{
        const station=stations.get(target.peerId);
        if(!station||!current(station)||!online(station))fail('LAB_OFFLINE');
        if(station.stationId!==target.stationId || station.revision!==target.revision)fail('LAB_TARGET');
        const script=matches(station.scripts,target);
        if(!script)fail('LAB_SCRIPT');
        if(jobs.filter(j=>j.peerId===target.peerId&&!closed.has(j.status)).length>=128)fail('LAB_REQUEST');
        return {id:randomUUID(),requestId,...target,pairTag:station.pairTag,name:script.name,status:'sent',undelivered:true,createdAt:at,updatedAt:at,taskId:'',code:'',seq:-1,
          ...(original&&{retestOf:original.taskId}),...(script.automatic && {autoKey:station.autoKey})};
      });
      if(scheduled)for(const row of batch)Object.assign(row,{scheduledAt,status:'scheduled'});
      if(covering)attachBackups(batch,coverage,at);
      if(pilot){
        if(batch.length<2||batch.some(row=>row.name!==batch[0].name))fail('LAB_SCRIPT');
        batch[0].pilot=true;
        for(const row of batch.slice(1)){
          row.status='held';
          row.waitFor=batch[0].id;
        }
      }
      await save([...jobs,...batch]);
      return {ok:true,jobs:structuredClone(batch)};
    });
  }
  function cancel(jobId,stillGranted=()=>true) {
    return ordered(async()=>{
      const job=jobs.find(j=>j.id===jobId);
      if(!job||!current(job)||stillGranted()!==true)fail('LAB_TARGET');
      if(['cancelling','cancelled'].includes(job.status))return {ok:true};
      if(!cancellable.has(job.status))fail('LAB_CANCEL');
      await save(jobs.map(j=>j===job?{...j,status:['paused','held','scheduled'].includes(j.status)?'cancelled':'cancelling',updatedAt:now()}:j));
      return {ok:true};
    });
  }
  // Pause is a hold on undispatched jobs, not suspension of an active
  // device operation. Only the desktop manager may resume it.
  function pause(jobId,enabled,stillGranted=()=>true) {
    return ordered(async()=>{
      const job=jobs.find(j=>j.id===jobId);
      if(!job||!current(job)||job.undelivered!==true||job.offeredAt!==undefined||job.taskId||job.seq!==-1||
        (enabled?!['held','scheduled','sent'].includes(job.status):job.status!=='paused'))fail('LAB_CANCEL');
      const stamp=now();
      const previous=enabled?job.status:job.pausedFrom;
      const expired=previous==='held'?stamp-job.createdAt>3600000:stamp-(job.scheduledAt||job.createdAt)>VALID_MS;
      if(expired||stillGranted()!==true)fail('LAB_CANCEL');
      if(!enabled){
        const station=stations.get(job.peerId), script=station&&matches(station.scripts,job);
        if(!station||!current(station)||!online(station)||station.stationId!==job.stationId||station.revision!==job.revision||
          !script||job.autoKey&&(!script.automatic||job.autoKey!==station.autoKey))fail('LAB_TARGET');
      }
      await save(jobs.map(j=>j===job?{...j,status:enabled?'paused':previous,pausedFrom:enabled?previous:undefined,updatedAt:stamp}:j));
      return {ok:true};
    });
  }
  function revoke(peerId) {
    return ordered(async()=>{
      stations.delete(peerId);
      const next=jobs.map(j=>j.peerId===peerId&&!closed.has(j.status)?{...j,status:'revoked',updatedAt:now()}:j);
      if(next.some((job,i)=>job!==jobs[i]))await save(next);
      return {ok:true};
    });
  }
  function catalog(peerId,input) {
    if(!hash(peerId)||!id(input?.stationId)||!revision(input.revision)||
      !Array.isArray(input.scripts)||input.scripts.length>256||
      input.scripts.some(s=>!fields(s,['scriptId','name','digest'])||!allowedScript(s))||
      new Set(input.scripts.map(s=>s.scriptId)).size!==input.scripts.length)fail('LAB_REQUEST');
    const row={peerId,pairTag:tag(peerId),stationId:input.stationId,revision:input.revision,scripts:input.scripts.map(projectScript),lastSeen:now()};
    if(input.automation){
      const {key,ids}=input.automation;
      if(!hash(key)||!Array.isArray(ids)||ids.length>256||!ids.every(id))fail('LAB_REQUEST');
      row.autoKey=key;
      const allowedIds=new Set(ids);
      const hints=input.automation.hints;
      if(hints!==undefined&&(!Array.isArray(hints)||hints.length!==row.scripts.length||
        hints.some(hint=>!eligibilityHints.has(hint))))fail('LAB_REQUEST');
      row.scripts.forEach((script,index)=>{
        script.automatic=allowedIds.has(script.scriptId);
        if(hints&&script.automatic)script.hint=hints[index];
      });
    }
    if(!allowed(row))fail('LAB_TARGET');
    stations.set(peerId,row);
    return row;
  }
  async function poll(peerId,input,readyForBackup=true) {
    if(!Array.isArray(input?.receipts)||input.receipts.length>256)fail('LAB_REQUEST');
    const receipts=new Map();
    for(const receipt of input.receipts){
      if(!fields(receipt,['id','status','seq','taskId','code'])||!id(receipt.id)||!accepted.has(receipt.status)||
        !Number.isSafeInteger(receipt.seq)||receipt.seq<0||receipts.has(receipt.id)||
        (receipt.taskId!==''&&!id(receipt.taskId)) || (receipt.code!==''&&!causes.has(receipt.code)))fail('LAB_REQUEST');
      receipts.set(receipt.id,{...receipt});
    }
    return ordered(async()=>{
      const row=catalog(peerId,input);
      const pilots=new Map(jobs.filter(job=>job.pilot).map(job=>[job.id,job]));
      let reassigned=false;
      const next=jobs.map(job=>{
        if(job.status==='paused'){
          if(!current(job))return {...job,status:'revoked',updatedAt:row.lastSeen};
          if(job.pausedFrom==='held'?row.lastSeen-job.createdAt>3600000:row.lastSeen-(job.scheduledAt||job.createdAt)>VALID_MS)
            return {...job,status:'expired',updatedAt:row.lastSeen};
          return job;
        }
        if(readyForBackup && !reassigned && job.backup && job.backup.peerId===peerId) {
          const alternate=fillGap(job,row,pilots);
          if(alternate!==job){reassigned=true;return alternate;}
        }
        if(job.status==='scheduled'){
          if(!current(job))return {...job,status:'revoked',updatedAt:row.lastSeen};
          if(row.lastSeen-job.scheduledAt>VALID_MS)return {...job,status:'expired',updatedAt:row.lastSeen};
          if(job.peerId!==peerId)return job;
          const script=matches(row.scripts,job);
          if(row.stationId!==job.stationId||row.revision!==job.revision||!script ||
            job.autoKey && (!script.automatic||job.autoKey!==row.autoKey))return {...job,status:'stale',updatedAt:row.lastSeen};
          if(row.lastSeen<job.scheduledAt)return job;
          return {...job,status:'sent',createdAt:row.lastSeen,updatedAt:row.lastSeen};
        }
        if(job.status==='held'){
          // The receiving station cannot release its own hold. Only a durable
          // completion from the originally paired pilot can unlock its peers.
          const pilot=pilots.get(job.waitFor);
          if(!pilot||pilot.requestId!==job.requestId||!current(pilot)||!current(job))return {...job,status:'revoked',updatedAt:row.lastSeen};
          if(closed.has(pilot.status)&&pilot.status!=='completed')return {...job,status:'cancelled',updatedAt:row.lastSeen};
          if(row.lastSeen-job.createdAt>3600000)return {...job,status:'expired',updatedAt:row.lastSeen};
          if(job.peerId!==peerId||pilot.status!=='completed'||!pilot.taskId)return job;
          const script=matches(row.scripts,job);
          if(row.stationId!==job.stationId||row.revision!==job.revision||!script ||
            job.autoKey && (!script.automatic||job.autoKey!==row.autoKey))return {...job,status:'stale',updatedAt:row.lastSeen};
          return {...job,status:'sent',createdAt:row.lastSeen,updatedAt:row.lastSeen};
        }
        if(job.peerId!==peerId || closed.has(job.status))return job;
        if(job.stationId!==row.stationId||job.pairTag!==row.pairTag)return {...job,status:'revoked',updatedAt:row.lastSeen};
        const receipt=receipts.get(job.id);
        if(receipt && receipt.seq>job.seq && (!job.taskId || job.taskId===receipt.taskId)){
          const status=job.status==='cancelling'&&cancellable.has(receipt.status)?'cancelling':receipt.status;
          if(status!==job.status || job.taskId!==receipt.taskId || job.code!==receipt.code)
            return {...job,...receipt,status,updatedAt:row.lastSeen};
        }
        if(job.status==='sent' && row.lastSeen-job.createdAt>VALID_MS)
          return {...job,status:'expired',updatedAt:row.lastSeen};
        if(job.status==='sent' && (row.revision!==job.revision||!matches(row.scripts,job)))
          return {...job,status:'stale',updatedAt:row.lastSeen};
        return job;
      });
      // Persist a delivery fence before the first reply. A lost reply or
      // an executor that disconnects before acknowledging cannot trigger a rerun.
      let issued=0;
      for(let index=0;index<next.length;index++){
        const job=next[index];
        if(job.peerId!==peerId||job.stationId!==row.stationId||!['sent','cancelling'].includes(job.status))continue;
        if(++issued>16)break;
        if(job.undelivered===true&&job.status==='sent'&&job.offeredAt===undefined)
          next[index]={...job,undelivered:false,offeredAt:row.lastSeen};
      }
      if(next.some((job,i)=>job!==jobs[i]))await save(next);
      if(!current(row))fail('LAB_TARGET');
      const orders=jobs.filter(j=>j.peerId===peerId && j.stationId===row.stationId &&
        (j.status==='sent'||j.status==='cancelling')).slice(0,16)
        .map(({id,stationId,revision,scriptId,digest,status,createdAt,autoKey})=>({
          id,peerId,stationId,revision,scriptId,digest,createdAt,cancel:status==='cancelling',...(autoKey&&{autoKey})
        }));
      return {orders};
    });
  }
  // Check again after station preflight/queueing. A cancellation or a lost
  // manager journal must win over a previously delivered order.
  function permit(peerId,{orderId,taskId,autoKey}) {
    return ordered(async()=>{
      const job=jobs.find(row=>row.id===orderId&&row.peerId===peerId);
      if(!job || !current(job) || !hash(autoKey) || job.autoKey!==autoKey ||
        !id(taskId) || job.taskId && job.taskId!==taskId)return {allowed:false};
      if(['cancelling','cancelled'].includes(job.status))return {allowed:false,cancelled:true};
      const station=stations.get(peerId);
      return {allowed:!!station && online(station) && current(station) && station.autoKey===autoKey &&
        station.revision===job.revision && !!matches(station.scripts,job)?.automatic &&
        ['sent','queued','reserved'].includes(job.status) && (job.status!=='sent'||now()-job.createdAt<=VALID_MS)};
    });
  }
  return {catalog,poll,snapshot,dispatch,cancel,pause,revoke,permit};
}

// The station lease journal persists the request-to-task binding. Never send
// a script body, a command, device address or resource lease over this channel.
function createExecutor({hubId,peerId,pairId,queue,grant,station,scripts,shared,runReservation,confirmStart,now=Date.now}) {
  if(!hash(peerId)||!hash(hubId))fail('LAB_TARGET');
  const prefix='LAN-'+digest([hubId,peerId,pairId]).slice(0,16)+'-';
  const ordered=serial(),results=new Map();
  function scope(stationId) {
    const auth=grant();
    if(!auth||auth.role!=='executor'||!auth.stations.includes(stationId))fail('LAB_TARGET');
    return auth;
  }
  function catalog(hints) {
    const choices=shared?.();
    return scripts({includeHints:!!hints}).filter(row=>allowedScript(row) && (!shared || Array.isArray(choices)&&matches(choices,row)))
      .slice(0,256).map(script=>{
        if(hints)hints.push(eligibilityHints.has(script.hint)?script.hint:'unknown');
        return projectScript(script);
      });
  }
  function find(job,key,stationId) {
    return job.shared && job.stationId===stationId && job.reason===key && queue.canAccess(job) &&
      job.runRef===digest([job.organization,job.project,key]);
  }
  async function poll(stationId) {
    const row=await station(stationId);
    const auth=scope(stationId);
    if(!row||row.id!==stationId||!revision(row.revision))fail('LAB_TARGET');
    const state=queue.snapshot(), live=[], past=[];
    for(const job of state.jobs){
      if(!job.reason.startsWith(prefix)||!find(job,job.reason,stationId))continue;
      const key=job.reason.slice(prefix.length);
      const code=job.status==='queued'&&job.blockedBy?'RESOURCE_BUSY':job.dispatchCode;
      const receipt={id:key,status:job.status,seq:state.revision,taskId:job.taskId,code:causes.has(code)?code:''};
      (closed.has(job.status)?past:live).push(receipt);
    }
    const recent=[...results.values()].filter(item=>item.stationId===stationId).map(item=>item.receipt);
    const hints=[],listed=catalog(hints);
    if(row.board)hints.fill('board');
    const automation=auth.autoRun && runReservation && hash(auth.autoKey) && {
      key:auth.autoKey,hints,ids:listed.filter(s=>permitted(auth,s.scriptId,s.digest)).map(s=>s.scriptId)};
    return {stationId,revision:row.revision,scripts:listed,...(automation&&{automation}),
      receipts:[...live,...recent.reverse(),...past.reverse()].slice(0,256)};
  }
  function record(order,status,code='') {
    const receipt={id:order.id,status,code,seq:queue.snapshot().revision,taskId:''};
    results.set(order.id,{stationId:order.stationId,receipt});
    if(results.size>128)results.delete(results.keys().next().value);
  }
  async function apply(order) {
    const auth=scope(order.stationId);
    const stamp=queue.authorityEpoch();
    const key=prefix+order.id;
    const existing=queue.snapshot().jobs.find(job=>find(job,key,order.stationId));
    if(order.cancel){
      if(!existing)record(order,'cancelled');
      else if(cancellable.has(existing.status))queue.cancel(existing.taskId);
      return;
    }
    if(existing||results.has(order.id))return;
    const row=await station(order.stationId);
    if(stamp!==queue.authorityEpoch())fail('LAB_TARGET');
    scope(order.stationId);
    if(!row||row.id!==order.stationId||row.revision!==order.revision)return record(order,'rejected','LAB_TARGET');
    if(now()-order.createdAt>VALID_MS||order.createdAt-now()>VALID_MS)return record(order,'rejected','LAB_EXPIRED');
    if(!matches(catalog(),order))return record(order,'rejected','LAB_SCRIPT');
    const autoRun=!!runReservation&&!!order.autoKey&&order.autoKey===auth.autoKey&&permitted(auth,order.scriptId,order.digest);
    const result=await queue.queueDraft({organization:auth.organization,project:auth.project,approvedBy:auth.owner,
      ...(autoRun?{autoRun:true,autoKey:auth.autoKey}:auth.autoRun?{manualReason:'AUTO_CHANGED'}:{}),
      stationId:order.stationId,revision:order.revision,scriptId:order.scriptId,scriptDigest:order.digest,runKey:key});
    if(!result.ok)record(order,'rejected',reasonFor(result.code));
  }
  async function receive(orders) {
    if(!Array.isArray(orders)||orders.length>16)fail('LAB_REQUEST');
    for(const order of orders){
      if(!fields(order,[...targetKeys,'id','cancel','createdAt',...(hash(order?.autoKey)?['autoKey']:[])])||!validTarget(order)||!id(order.id)||
        typeof order.cancel!=='boolean'||!Number.isSafeInteger(order.createdAt))fail('LAB_REQUEST');
      if(order.peerId!==peerId)fail('LAB_TARGET');
    }
    const batch=structuredClone(orders);
    return ordered(async()=>{
      for(const order of batch)await apply(order);
      await runReserved({queue,grant,scripts:catalog,prefix,runReservation,confirmStart});
    });
  }
  return {poll,receive};
}

module.exports={createHub,createExecutor};
