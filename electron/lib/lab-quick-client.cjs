'use strict';
const {peerId,proof,check}=require('./lab-pairing.cjs');
const {executor}=require('./lab-quick-hub.cjs');
const {createExecutor}=require('./lab-dispatch.cjs');
const {clientQueue}=require('./lab-dashboard.cjs');
const {inspectPeer,send}=require('./lab-transport.cjs');
const {authorization,authorizeScripts,permitted}=require('./lab-automation.cjs');

async function requestPair(identity,{target,code,name,station,autoRun},signal){
  const hub=await inspectPeer(target);
  const challenge=purpose=>proof(code,hub.fingerprint,identity.fingerprint,purpose);
  // Authenticate the invitation before disclosing computer or station labels.
  const {response}=await send(identity,hub,'challenge',{proof:challenge('probe')},signal);
  if(!check(response,challenge('manager')))throw Error('LAB_PEER');
  const {id,answer}=await send(identity,hub,'pair',{proof:challenge('request'),name,autoRun,
    stationId:station.id,stationName:station.name,revision:station.revision},signal);
  if(typeof id!=='string'||!check(answer,challenge(id)))throw Error('LAB_PEER');
  return {hub,pair:{id,name,stationId:station.id,stationName:station.name,revision:station.revision,match:answer.slice(0,6).toUpperCase()}};
}

async function startClient({identity,profile,store,queue,station,scripts,progress,runReservation,network,discoveryPort,now,
  save,signal,automatic=true,interval=3000}){
  const {pair,hub}=profile;
  const clientId=peerId(identity.fingerprint),hubId=peerId(hub.fingerprint);
  const base=executor(hubId,pair);
  let grant={...base,...authorization(profile)};
  let online=false,stopped=false,reason='',timer,flight,lastSync=0,retries=0;
  let approved=!!profile.approved;
  const deadline=now()+125000;
  const active=()=>!stopped&&!signal.aborted;
  const current=()=>active()&&online?grant:null;
  const agent=createExecutor({peerId:clientId,hubId,pairId:pair.id,grant:current,queue,station,scripts,runReservation,now,
    confirmStart:payload=>rpc('permit',payload)});
  const rpc=(action,body={})=>{
    if(!active())throw Error('LAB_OFFLINE');
    return send(identity,hub,action,{...body,pairId:pair.id},signal);
  };
  const outbox='outbox-'+hubId+'-'+pair.id;
  const room=require('./lab-room-client.cjs').roomClient({station,pair,queue,current,rpc,now});
  const files=require('./lab-room-file.cjs').receiver(room,rpc,current);
  let localDevice='';
  const reports=clientQueue({initial:await store.get(outbox),persist:value=>store.put(outbox,value),
    send:report=>rpc('report',{report})});
  function state(){
    const jobs=online?queue.snapshot().jobs.filter(job=>job.shared&&queue.canAccess(job)&&job.stationId===pair.stationId):[];
    const top=jobs.find(j=>['protected','running','reconcile'].includes(j.status))||jobs.at(-1);
    const status=({running:'running',protected:'waiting',reconcile:'unknown',failed:'failed',queued:'reserved',
      reserved:'reserved','pending-approval':'pending-approval'})[top?.status]||'idle';
    return {status,progress:top?.status==='running'?progress(top.taskId):undefined,
      awaiting:jobs.filter(j=>j.status==='pending-approval').length};
  }

  async function poll(){
    if(!active())return;
    if(!online){
      if(!approved&&now()>=deadline)throw Error('LAB_PAIR_EXPIRED');
      const result=await rpc('check');
      if(!active())return;
      if(result.pending){retries=0;reason='';return;}
      if(!result.approved||result.stationId!==pair.stationId)throw Error('LAB_REVOKED');
      const local=await station(pair.stationId);
      if(!active())return;
      if(!local||local.revision!==pair.revision)throw Error('LAB_TARGET');
      localDevice=local.deviceId||'';
      if(!approved || hub.name!==result.name){
        hub.name=result.name;
        profile.approved=true;
        await save(profile);
      }
      if(!active())return;
      approved=true;
      if(!queue.setOnline(true,grant)?.ok)throw Error('LAB_STORAGE');
      online=true;
    }
    const exchange=async()=>{
      const catalog=await agent.poll(pair.stationId);
      if(catalog.revision!==pair.revision)throw Error('LAB_TARGET');
      const {status,progress}=state();
      const epoch=room.revision();
      const {orders,room:next}=await rpc('poll',{catalog,status,progress});
      if(!current())return false;
      if(epoch===room.revision())room.update(next);
      await agent.receive(orders);
      return orders.length>0;
    };
    if(await exchange()&&active())await exchange();
    if(!active())return;
    lastSync=now();
    await reports.sync();
    retries=0;reason='';
  }
  function sync(){
    if(flight||!active())return flight;
    clearTimeout(timer);
    flight=poll().catch(async error=>{
      if(!active())return;
      if(online)queue.setOnline(false);
      room.update(null);
      online=false;
      reason=['LAB_TARGET','LAB_REVOKED','LAB_PAIR_EXPIRED','LAB_STORAGE'].includes(error.message)?error.message:'LAB_OFFLINE';
      if(reason!=='LAB_OFFLINE')return;
      retries++;
      if(retries===1||retries%3===0){
        const choices=await network.discover({fingerprint:hub.fingerprint,signal,discoveryPort}).catch(()=>[]);
        const found=choices.find(row=>row.fingerprint===hub.fingerprint);
        if(active()&&found&&(hub.address!==found.address||hub.port!==found.port)){
          Object.assign(hub,{address:found.address,port:found.port});
          if(approved)await save(profile);
          retries=0;
        }
      }
    }).catch(()=>{reason='LAB_STORAGE';}).finally(()=>{
      flight=null;
      if(automatic&&active()&&(!reason||reason==='LAB_OFFLINE')){
        timer=setTimeout(sync,!approved&&!reason?1200:Math.min(30000,interval*2**Math.min(4,retries)));
        timer.unref?.();
      }
    });
    return flight;
  }

  async function record(task){
    const ctx=task.comparisonContext;
    if(!active()||!approved||task.source==='simulated'||ctx?.stationId!==pair.stationId||
      ctx.labScope?.organization!==grant.organization||ctx.labScope?.project!==grant.project)return;
    const counts=require('./rs232-task-outcomes.mjs').outcomeCounts(task);
    await reports.push({id:task.id,station:pair.stationId,owner:pair.name,
      status:task.status==='success'?'completed':task.status==='cancelled'?'cancelled':'failed',
      version:require('./lab-dashboard.cjs').taskVersion(task),evidence:task.id,
      at:Date.parse(task.endedAt)||now(),
      counts});
    if(online)void sync();
  }
  function close(){
    stopped=true;
    room.update(null);
    clearTimeout(timer);
    if(approved)queue.setOnline(true); // clear shared authority without disabling local work
  }
  function view(){
    const list=grant.autoRun?scripts():[];
    const authorizedCount=list.filter(row=>permitted(grant,row.scriptId,row.digest)).length;
    const catalogChanged=grant.autoRun && (authorizedCount!==list.length||authorizedCount!==grant.approvedScripts.length);
    return {mode:'station',enabled:true,approved,online,reason,retries,lastSync,
      room:room.read(),localDevice,roomTransfer:files.state(),
      autoRun:grant.autoRun,authorizedCount,catalogChanged,
      stationName:pair.stationName,name:hub.name,address:hub.address,port:hub.port,match:pair.match,
      pending:reports.state().pending,...state()};
  }
  if(automatic)void sync();
  async function withdraw(){
    if(!approved)await send(identity,hub,'withdraw',{pairId:pair.id},AbortSignal.timeout(1200)).catch(()=>{});
  }
  async function setAutoRun(enabled){
    if(!approved||!active()||typeof enabled!=='boolean'||enabled&&(!online||!runReservation))throw Error('LAB_TARGET');
    const automation=enabled?authorizeScripts(profile,scripts()):null;
    grant={...base,autoRun:false};
    if(online)queue.setOnline(true,grant);
    profile.automation=automation;
    await save(profile);
    if(!active())return;
    grant={...base,...authorization(profile)};
    if(online&&!queue.setOnline(true,grant)?.ok)throw Error('LAB_STORAGE');
    if(online)void sync();
  }
  async function act(action,input){
    if(action==='roomFile')return files.act(input);
    if(action==='room')return room.act(input);
    if(action==='roomFrame')return room.publish(input);
    throw Error('LAB_DENIED');
  }
  async function knowledge(request){
    if(!approved||!current())throw Error('LAB_OFFLINE');
    const result=await rpc('knowledge',{request});
    if(!current())throw Error('LAB_OFFLINE');
    return result;
  }
  return {current,record,close,view,sync,withdraw,setAutoRun,act,knowledge};
}

module.exports={startClient,requestPair};
