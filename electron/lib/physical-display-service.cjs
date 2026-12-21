'use strict';
const {randomUUID}=require('node:crypto');
const {crc32,deflateSync}=require('node:zlib');
const {W,H,sources,calibrate,observe,jointVerdict,normalizeDisplay}=require('./physical-display.mjs');
const {tr}=require('./localization.cjs');
const denied=()=>Error(tr('画面授权已失效或校准无效，请核对工位和正常参考画面。'));

// Generate a fresh monochrome PNG from masked pixels. No supplied paths,
// thumbnails, embedded metadata or renderer-provided verdicts are trusted.
function thumbnail(pixels){
  const chunk=(name,content)=>{
    const data=Buffer.concat([Buffer.from(name),content]),head=Buffer.alloc(4),tail=Buffer.alloc(4);
    head.writeUInt32BE(content.length);tail.writeUInt32BE(crc32(data));
    return Buffer.concat([head,data,tail]);
  };
  const header=Buffer.alloc(13),rows=Buffer.alloc((W+1)*H);
  header.writeUInt32BE(W);header.writeUInt32BE(H,4);header[8]=8;
  for(let i=0;i<H;i++) rows.set(pixels.subarray(i*W,(i+1)*W),i*(W+1)+1);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('IDAT',deflateSync(rows,{level:1})),chunk('IEND',Buffer.alloc(0))]).toString('base64');
}

function createDisplayService({current,stations,check,adb,wall=Date.now,activity,leases=()=>require('./station-leases.cjs').getStationLeases()}){
  let session;
  function stop(){
    if(!session) return;
    const active=session;session=null;
    clearTimeout(active.watch);
    active.lease?.off?.();
    if (active.lease) active.lease.queue.complete(active.lease.taskId,active.lease.fence,'completed');
    if(active.activity)activity.finish(active.activity,{status:'completed'});
  }
  function heartbeat(s){
    clearTimeout(s.watch);
    s.watch=setTimeout(()=>{if(session===s)stop();},15000);
    s.watch.unref?.();
    if (s.lease && s.lease.expiresAt-wall()<45000) {
      const renewed=s.lease.queue.renew(s.lease.taskId,s.lease.fence);
      if (!renewed.ok) { stop(); throw denied(); }
      s.lease.expiresAt=renewed.expiresAt;
    }
  }
  async function handle(args){
    if(args?.action==='stop' && session?.token===args.token){stop();return {ok:true};}
    const rec=current();
    if(rec?.phase!=='monitoring' || rec.screen) throw denied();
    const open=args.action==='open';
    const s=session;
    if(open ? !!s : !s || s.token!==args.token || s.rec!==rec) throw denied();
    check(rec.deviceId,rec.pinned);
    const id=open ? args.stationId : s.stationId;
    const station=(await stations()).find(row=>row.id===id && row.deviceId===rec.deviceId);
    if(!station || !open && station.revision!==s.revision || current()!==rec || session!==s) throw denied();
    if(open) {
      const keys=args.sources;
      if(args.authorized!==true || typeof args.continuous!=='boolean' || !Array.isArray(keys) || !keys.length ||
          keys.length>sources.length || new Set(keys).size!==keys.length || keys.some(k=>!sources.includes(k)))throw denied();
      const profiles=Object.fromEntries(keys.map(key=>[key,normalizeDisplay(args.settings?.[key])]));
      let lease;
      if (station.captureId && keys.some(key=>key!=='screen')) {
        check(rec.deviceId,rec.pinned);
        const queue=leases();
        const result=queue.claim({ taskId:'capture-'+randomUUID(),stationId:id,stationRevision:station.revision,
          resources:['capture:'+station.captureId.toLowerCase()],targetGeneration:rec.pinned?.generation ?? 0,
          kind:'capture',owner:'Desktop',reason:tr('联合画面采集中') });
        if (!result.ok) throw denied();
        lease={queue,taskId:result.taskId,fence:result.fence,expiresAt:result.expiresAt};
        lease.off=queue.subscribe(({jobs})=>{
          if(session?.lease===lease && jobs.some(row=>row.taskId===lease.taskId && row.status==='reconcile'))stop();
        });
      }
      const opened=session={rec,stationId:id,revision:station.revision,token:randomUUID(),profiles,calibration:{},
        continuous:args.continuous,signals:{},lastScreen:0,lease};
      try {
        opened.activity=activity?.begin({id:'display:'+randomUUID(),kind:'reproduction',title:tr('联合画面采集中'),
          deviceId:rec.deviceId,target:{page:'reproduction',deviceId:rec.deviceId}});
        heartbeat(opened);
      } catch (error) { stop(); throw error; }
      return {ok:true,token:opened.token};
    }
    heartbeat(s);
    if(args.action==='heartbeat') return {ok:true};
    if(args.action==='screen'){
      if(!s.profiles.screen || s.reading || wall()-s.lastScreen<500) throw denied();
      s.lastScreen=wall();s.reading=true;
      try{
        const shot=await adb(['-s',rec.deviceId,'exec-out','screencap','-p'],{encoding:'buffer',deviceRef:rec.pinned,timeoutMs:3300,maxBuffer:2**22});
        check(rec.deviceId,rec.pinned);
        if(session!==s || rec!==current() || !shot.ok || !Buffer.isBuffer(shot.stdout) ||
           shot.stdout.subarray(0,8).toString('hex')!=='89504e470d0a1a0a') throw denied();
        return {ok:true,bytes:shot.stdout};
      }finally{s.reading=false;}
    }
    const keys=Object.keys(s.profiles);
    if(args.action==='calibrate'){
      const calibration={};
      for(const key of keys){
        const frame=args.frames?.[key];
        if(!frame || frame.signal===false) throw denied();
        calibration[key]=calibrate(key,s.profiles[key],frame.pixels,frame.reference);
      }
      s.calibration=calibration;s.signals={};
      for(const key of keys) if(!rec.sources.includes(key)) rec.sources.push(key);
      return {ok:true,calibration};
    }
    const now=wall();
    if(args.action!=='sample' || now-s.lastSample<500 || !keys.every(k=>s.calibration[k])) throw denied();
    s.lastSample=now;
    const signals={};
    for(const key of keys){
      const frame=args.frames?.[key];
      if(!frame || !Number.isFinite(frame.at) || Math.abs(frame.at-now)>8000) throw denied();
      signals[key]=observe(s.calibration[key],frame,s.signals[key]);
    }
    const joint=jointVerdict(signals);
    const results={};
    for(const key of keys){
      const {pixels,...info}=signals[key];
      const alarm=!['normal','pending'].includes(info.status);
      const changed=s.signals[key]?.status!==info.status;
      const png=pixels && (s.continuous || alarm && changed) ? thumbnail(pixels) : undefined;
      const text=JSON.stringify({stationId:id,revision:s.revision,joint,profile:s.calibration[key],...info});
      rec.store.push({source:key,sourceAt:info.at,uncertaintyMs:info.uncertaintyMs,status:info.status,
        ...(alarm && changed && {kind:'display-'+info.status,fingerprint:key}),text,png});
      results[key]=info;
    }
    s.signals=signals;
    return {ok:true,results,joint};
  }
  return {handle,stop,active:()=>!!session};
}

module.exports={createDisplayService};
