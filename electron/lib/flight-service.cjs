const {createRing}=require('./flight-recorder.cjs');
const {tr}=require('./localization.cjs');
const {createHash}=require('node:crypto');
const fs=require('node:fs/promises');

function recordRound(store,row,runId,protocolOnly,deviceId,includeProtocol){
  if(protocolOnly?!includeProtocol:row.deviceId!==deviceId)return;
  const base={source:'protocol',runId,round:row.index,targetIndex:row.targetIndex,sourceAt:row.endedAt,protocolOnly};
  store.push({...base,source:'round',status:row.status});
  for(const step of row.steps){
    const txs=row.transactions?.filter(tx=>tx.stepId===step.id)||[];
    const failed=step.status==='failed';
    const kind=failed && (step.type==='ipControlQuery'?'ip-error':
      txs.some(tx=>/timeout/i.test(tx.status))||/timeout|超时/i.test(step.error)?'rs232-timeout':'readback');
    store.push({...base,source:'action',stepId:step.id,label:step.label,status:step.status,kind:kind||undefined,
      error:step.error,sourceAt:step.startedAt});
    txs.forEach((tx,i)=>store.push({...base,stepId:step.id,transactionId:[runId,row.targetIndex,row.index,step.id,i].join(':'),tx}));
  }
}

function recorder({root,verify,check,logs,metrics,adb,subscribe,wall=Date.now,stations,activity}){
  let active,ring,loading;
  const display=require('./physical-display-service.cjs').createDisplayService({current:()=>active,stations,activity,check,adb,wall});
  const get=()=>ring|| (loading ||= createRing({root}).then(r=>ring=r).finally(()=>{loading=null;}));
  async function state(){
    const store=await get();
    const disk=await fs.statfs(root).catch(()=>null);
    return {ok:true,...store.state(),free:disk?disk.bavail*disk.bsize:null,
      deviceId:active?.deviceId,startedAt:active?.startedAt,phase:active?.phase||'idle',warning:active?.warning,
      screen:active?.screen,displayActive:display.active()};
  }
  async function stop(){
    const rec=active;
    if(!rec)return state();
    if(rec.stopping)return rec.stopping;
    rec.phase='stopping';
    display.stop();
    clearInterval(rec.timer);
    rec.stream?.stop();
    subscribe(null);
    rec.stopping=(async()=>{
      await rec.writing;
      if(rec.store)await rec.store.flush(true);
      active=null;
      return state();
    })();
    return rec.stopping;
  }
  async function start({deviceId,keyword='',screen=false,protocol=false,quotaMiB=256}){
    if(active||typeof keyword!=='string'||keyword.length>80||typeof screen!=='boolean'||typeof protocol!=='boolean'||
       ![64,256,512,1024].includes(quotaMiB))throw Error(tr('请填写会话名称并选择一台在线设备。'));
    const rec=active={deviceId,phase:'starting',startedAt:wall()};
    const live=()=>active===rec && rec.phase==='monitoring';
    try{
      const pinned=await verify(deviceId);
      const origin=createHash('sha256').update(deviceId).digest('hex');
      await get();
      const sources=['log','metric','state','round',...(protocol?['protocol']:[]),...(screen?['screen']:[])];
      Object.assign(rec,{pinned,screen,sources});
      const store=await createRing({root,owner:origin,quota:quotaMiB*1024**2,keyword:keyword.trim(),sources});
      if(active!==rec || rec.stopping)return state();
      rec.store=ring=store;
      rec.phase='monitoring';
      function lost(){
        if(!live())return;
        store.push({source:'state',kind:'disconnect'});
        void stop();
      }
      rec.stream=logs(deviceId,{
        onLog:({text,kind})=>{
          if(!live())return;
          const extra=/APP_FREEZE|ScreenFrozen/.test(text)?'freeze':/boot_progress_start|BOOT_COMPLETED/.test(text)?'reboot':null;
          store.push({source:'log',text:String(text).slice(0,4096),kind:kind||extra});
        },onLoss:store.loss,onEnd:lost
      },pinned);
      subscribe((row,runId,only)=>{if(live())recordRound(store,row,runId,only,deviceId,protocol);});

      const sample=async()=>{
        try{
          check(deviceId,pinned);
          const v=await metrics(deviceId);
          if(!live())return;
          check(deviceId,pinned);
          store.push({source:'metric',cpu:v.cpu?.usage,memory:v.memory?.usage,temperature:v.battery?.temperature??v.thermal?.hottest});
          if(screen){
            const shot=await adb(['-s',deviceId,'exec-out','screencap','-p'],{encoding:'buffer',deviceRef:pinned,timeoutMs:3500,maxBuffer:2**21});
            if(!live())return;
            check(deviceId,pinned);
            if(shot.ok && shot.stdout.subarray(0,8).toString('hex')==='89504e470d0a1a0a'){
              store.push({source:'screen',png:shot.stdout.toString('base64')});
            }else{store.loss();rec.warning='screen';}
          }
        }catch(e){
          if(e.code==='AUTO_CAPTURE_CONNECTION')lost();
          else{rec.warning='metric';store.loss();}
        }finally{rec.sampling=false;}
      };
      let tick=0;
      rec.timer=setInterval(()=>{
        if(!live()||rec.writing)return;
        store.push({source:'state',generation:pinned.generation});
        if(tick++%5===0&&!rec.sampling){rec.sampling=true;void sample();}
        rec.writing=store.flush().then(()=>{
          if(store.failed())void stop();
        }).finally(()=>{rec.writing=null;});
      },1000);
      return state();
    }catch(e){if(active===rec)await stop();throw e;}
  }
  return {state,start,stop,display:display.handle,hasActive:()=>!!active,read:async id=>(await get()).read(id)};
}
module.exports={recorder,recordRound};
