'use strict';
const {pairing,peerId}=require('./lab-pairing.cjs');
const {dashboard}=require('./lab-dashboard.cjs');
const {createHub}=require('./lab-dispatch.cjs');
const transport=require('./lab-transport.cjs');

const deny=code=>{throw Error(code||'LAB_DENIED');};
function group(hubId){
  return {organization:'lab-'+hubId.slice(0,32),project:'local'};
}
function executor(hubId,pair){
  return {...group(hubId),owner:pair.name+' · '+pair.id.slice(0,8),role:'executor',stations:[pair.stationId]};
}

async function startHub({identity,address,port,name,store,network,now,discoveryPort}){
  const manager=identity.fingerprint;
  const hubId=peerId(manager);
  const pairs=await store.get('trusted-'+hubId)||[];
  const invite=pairing(manager,now);
  const room=require('./lab-room.cjs').createRoom(now);
  const knowledge=require('./ai-team-channel.cjs').knowledgeHub({pairs,name,now});
  const files=require('./lab-room-file.cjs').sender(room);
  const presence=new Map();
  let mobile;
  let closed=false,discoveryStop;
  const find=id=>pairs.find(row=>row.peerId===id);
  const authorize=(id,station)=>!closed && !!station && find(id)?.stationId===station;
  const hub=createHub({authorize,now,pairingId:id=>find(id)?.id,availableBackup:id=>['idle','failed'].includes(presence.get(id)?.status),
    initial:await store.get('orders-'+hubId),persist:data=>store.put('orders-'+hubId,data)});
  const grants=id=>{
    if(closed)return null;
    if(id===hubId)return {...group(hubId),role:'maintainer',stations:pairs.map(p=>p.stationId)};
    const pair=find(id);
    return pair?executor(hubId,pair):null;
  };
  const summaries=dashboard({grants,now,initial:await store.get('summaries-'+hubId)||{},
    persist:data=>store.put('summaries-'+hubId,data)});
  // Every business operation derives the peer from the client certificate.
  async function route(fp,action,body,remote){
    if(closed||fp===manager||!body)deny();
    const id=peerId(fp);
    if(action==='challenge')return invite.challenge(fp,body.proof);
    if(action==='pair'){
      const response=invite.accept(fp,body,remote);
      if(find(id)||pairs.some(p=>p.stationId===body.stationId)){
        invite.clear();
        deny('LAB_STATION_TAKEN');
      }
      return response;
    }
    const pair=find(id);
    if(!pair){
      const pending=invite.view().pending;
      if(action==='withdraw'&&pending?.peerId===id&&pending.id===body.pairId){
        invite.clear();
        return {ok:true};
      }
      if(action==='check'&&pending?.peerId===id&&pending.id===body.pairId)return {pending:true};
      deny('LAB_REVOKED');
    }
    if(body.pairId!==pair.id)deny('LAB_REVOKED');
    if(action==='knowledge')return knowledge.exchange(pair,body.request);
    if(action==='roomChunk')return files.read(pair,body);
    if(action==='room'){
      room.act(pair,body.request,pairs);
      if(body.request.kind==='stop')files.clear();
      return {room:files.view(pair)};
    }
    if(action==='check')return {name,stationId:pair.stationId,approved:true};
    if(action==='permit')return hub.permit(id,body);
    if(action==='report'){
      if(body.report?.station!==pair.stationId)deny();
      return summaries.receive(id,{...body.report,owner:pair.name});
    }
    if(action!=='poll'||!authorize(id,body.catalog?.stationId))deny();
    const result=await hub.poll(id,body.catalog,['idle','failed'].includes(body.status));
    if(closed||find(id)!==pair)deny('LAB_REVOKED');
    const progress=body.progress;
    const status=['idle','pending-approval','reserved','running','waiting','failed','unknown'].includes(body.status)?body.status:'unknown';
    const count=v=>Number.isSafeInteger(v)&&v>=0;
    presence.set(id,{address:remote,lastSeen:now(),status,
      progress:count(progress?.completed)&&count(progress?.total)&&(!progress.total||progress.completed<=progress.total)?
        {completed:progress.completed,total:progress.total}:undefined});
    return {...result,room:files.view(pair)};
  }
  const stop=await transport.serve(identity,{address,port},route);
  try{
    discoveryStop=await network.advertise({address,port:stop.port,name,fingerprint:manager,discoveryPort});
  }catch{ /* Manual entry is still available. */ }
  if(!pairs.length)invite.issue();

  function live(){
    const {stations,jobs}=hub.snapshot();
    const peers=pairs.map(pair=>{
      const {peerId,stationName,stationId,name,revision}=pair;
      const live=presence.get(peerId),catalog=stations.find(s=>s.peerId===peerId && s.stationId===stationId);
      const online=!!live && !!catalog?.online && now()-live.lastSeen<30000;
      return {peerId,name,stationName,stationId,revision:catalog?.revision??revision,autoRun:online&&!!catalog.autoKey,
        address:live?.address||pair.address,lastSeen:live?.lastSeen,online,status:online?live.status:'offline',
        scripts:online?catalog.scripts:[],progress:online?live.progress:undefined};
    });
    return {peers,jobs};
  }
  function view(){
    const {peers,jobs}=live();
    const reports=summaries.view(hubId);
    const info=invite.view();
    const expires=(info.pending||info.invite)?.expiresAt;
    return {mode:'manager',name,address,port:stop.port,enabled:true,online:true,discovery:!!discoveryStop,
      room:files.view(),
      ...(mobile?.view()?{mobile:mobile.view()}:{}),
      ...info,remainingSeconds:expires?Math.max(0,Math.ceil((expires-now())/1000)):0,
      data:{peers,jobs,reports:reports.reports,conflicts:reports.conflicts}};
  }
  async function act(action,input){
    if(closed)deny();
    if(action==='issue')return invite.issue();
    if(action==='roomFile')return files.share(input);
    if(action==='room'){room.act(null,input);if(input.kind==='stop')files.clear();return;}
    if(action==='mobileOpen'){
      if(mobile?.view())deny();
      mobile?.close();
      const viewer=await require('./lab-mobile.cjs').openMobile(address,{now,snapshot:live,cancel:hub.cancel,pause:hub.pause});
      if(closed){viewer.close();deny();}
      mobile=viewer;
      return;
    }
    if(action==='mobileApprove'&&mobile)return mobile.approve(input);
    if(action==='mobileClose'){mobile?.close();mobile=null;return;}
    if(action==='approve'||action==='reject'){
      const pending=invite.view().pending;
      if(!pending||input.id!==pending.id)deny('LAB_PAIR_EXPIRED');
      invite.clear();
      if(action==='reject')return;
      if(pairs.length>=64)deny('LAB_PAIR_LIMIT');
      await store.put('trusted-'+hubId,[...pairs,pending]);
      pairs.push(pending);
      return;
    }
    if(action==='revokePeer'){
      const pair=find(input.peerId);
      if(!pair)deny();
      await store.put('trusted-'+hubId,pairs.filter(x=>x!==pair));
      pairs.splice(pairs.indexOf(pair),1);
      knowledge.revoke(pair);
      room.revoke(pair);
      presence.delete(input.peerId);
      await hub.revoke(input.peerId);
      return;
    }
    if(action==='dispatch'||action==='pilotDispatch'){
      if(!Array.isArray(input.targets)||input.targets.length>32)deny('LAB_REQUEST');
      if(input.targets?.some(t=>!presence.has(t.peerId)))deny('LAB_OFFLINE');
      return hub.dispatch(input,action==='pilotDispatch');
    }
    if(action==='retestOrder'){
      const job=hub.snapshot().jobs.find(item=>item.id===input.id);
      if(!job?.taskId||job.taskId!==input.taskId||!['completed','failed','cancelled'].includes(job.status)||
        !summaries.view(hubId).reports.some(r=>r.station===job.stationId&&r.id===job.taskId))deny('LAB_TARGET');
      if(!presence.has(job.peerId))deny('LAB_OFFLINE');
      const {peerId,stationId,revision,scriptId,digest}=job;
      return hub.dispatch({requestId:input.requestId,targets:[{peerId,stationId,revision,scriptId,digest}]},false,job);
    }
    if(action==='cancelOrder')return hub.cancel(input.id);
    if(action==='pauseOrder'||action==='resumeOrder')return hub.pause(input.id,action==='pauseOrder');
    deny();
  }
  function close(){
    closed=true;files.clear();room.revoke();mobile?.close();invite.clear();discoveryStop?.();stop();
  }
  return {view,act,close,knowledge:input=>closed?deny():knowledge.exchange(null,input)};
}
module.exports={startHub,executor,group};
