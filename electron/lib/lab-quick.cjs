'use strict';
const {hostname}=require('node:os');
const {loadIdentity}=require('./lab-identity.cjs');
const {vault}=require('./lab-quick-store.cjs');
const {startHub}=require('./lab-quick-hub.cjs');
const {requestPair,startClient}=require('./lab-quick-client.cjs');
const {nameOk}=require('./lab-pairing.cjs');
const {fpPattern}=require('./lab-transport.cjs');
const {endpoint}=require('./lab-dashboard.cjs');
const {authorizeScripts}=require('./lab-automation.cjs');

const defaultPort=48371;
const invalid=code=>{throw Error(code||'LAB_REQUEST');};
function createQuick({root,safeStorage,queue,stations,scripts,progress,runReservation,network=require('./lab-discovery.cjs'),
  now=Date.now,localName=hostname(),port=defaultPort,automatic=true,interval,discoveryPort}){
  const store=vault(root,safeStorage);
  const station=async id=>(await stations()).find(x=>x.id===id);
  let session,controller,scan,closed=false,starting=false,auto=false,stickyError='';
  let writes=Promise.resolve();
  function save(key,value){
    const snapshot=structuredClone(value);
    const write=writes.then(()=>store.put(key,snapshot));
    writes=write.catch(()=>{});
    return write;
  }
  const identity=()=>loadIdentity({root,safeStorage});
  async function options(){
    const saved=await store.get('station');
    return {addresses:network.addresses(),name:localName.slice(0,64),port:defaultPort,
      saved:saved?{name:saved.hub.name,address:saved.hub.address,stationName:saved.pair.stationName}:null,
      autoError:stickyError};
  }
  function stop(){
    controller?.abort();scan?.abort();
    session?.close();session=null;
  }
  async function start(mode,input,restore=false){
    if(session||starting||closed)invalid();
    starting=true;
    scan?.abort();
    const signal=(controller=new AbortController()).signal;
    let instance;
    try{
      const local=await identity();
      const ctx={identity:local,store,now,network,discoveryPort,signal};
      if(mode==='manage'){
        const address=input.address||network.addresses()[0];
        if(!address||!network.addresses().includes(address))invalid('LAB_NO_NETWORK');
        const name=(input.name||localName).trim().slice(0,64);
        if(!nameOk(name))invalid();
        instance=await startHub({...ctx,address,port,name});
      }else{
        let profile;
        if(mode==='resume'){
          profile=await store.get('station');
          if(!profile?.approved)invalid('LAB_REVOKED');
        }else{
          const row=await station(input.stationId);
          const name=(input.name||localName).trim().slice(0,64);
          if(!row||!nameOk(name)||!nameOk(row.name))invalid('LAB_TARGET');
          const {address,port=defaultPort,fingerprint}=input;
          if(fingerprint!=null&&!fpPattern.test(fingerprint))invalid();
          const target={address,port,fingerprint,name:address};
          endpoint('https://'+address+':'+port);
          const autoRun=input.autoRun===true && typeof runReservation==='function';
          const approved=autoRun?scripts():[];
          profile=await requestPair(local,{target,code:input.code,name,station:row,autoRun},signal);
          if(autoRun)profile.automation=authorizeScripts(profile,approved);
        }
        instance=await startClient({...ctx,profile,queue:queue(),station,scripts,progress,runReservation,
          automatic,interval,save:next=>save('station',next)});
      }
      if(signal.aborted||closed)invalid();
      session=instance;auto=restore;stickyError='';
    }catch(error){
      controller?.abort();instance?.close();throw error;
    }finally{starting=false;}
  }
  async function act(action,input={}){
    if(closed)invalid();
    if(action==='options')return options();
    if(action==='discover'){
      if(session||starting)invalid();
      scan?.abort();
      scan=new AbortController();
      return {found:await network.discover({signal:scan.signal,discoveryPort})};
    }
    if(['manage','join','resume'].includes(action)){
      if(session||starting)invalid();
      await save('startup',null);
      await start(action,input);
      return;
    }
    if(action==='forgetPeer'&&!session){
      await save('startup',null);
      await save('station',null);
      stickyError='';
      return;
    }
    if(!session)invalid();
    if(action==='setAutoRun' && session.setAutoRun)return session.setAutoRun(input.enabled);
    if(action==='disable'){
      const leaving=session;
      stop();auto=false;
      await Promise.all([save('startup',null),leaving.withdraw?.()]);
      return;
    }
    if(action==='autoResume'){
      const current=session.view();
      if(typeof input.enabled!=='boolean'||current.mode==='station'&&!current.online)invalid();
      await save('startup',input.enabled?{mode:current.mode,address:current.address,name:current.name}:null);
      auto=input.enabled;return;
    }
    if(action==='reconnect'&&session.sync)return session.sync();
    if(!session.act)invalid();
    return session.act(action,input);
  }
  async function restore(){
    try{
      const last=await store.get('startup');
      if(!last||session||closed||starting)return;
      if(last.mode==='manager')await start('manage',last,true);
      if(last.mode==='station')await start('resume',{},true);
    }catch(e){stickyError=e.message;}
  }
  return {act,restore,active:()=>!!session,view:()=>session?{...session.view(),autoResume:auto}:null,
    knowledge:input=>session?.knowledge?.(input),
    current:()=>session?.current?.(),record:task=>session?.record?.(task),
    close(){closed=true;stop();}};
}
module.exports={createQuick,defaultPort};
