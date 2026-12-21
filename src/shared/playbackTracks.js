import {tr} from './i18n.js';
import {measuredFps,displayRefreshRate} from '../../electron/lib/performance-fps.mjs';

export function sessionClock(session){
  const marker=session.markers.find(item=>Number.isFinite(item.videoOffsetMs));
  const ms=session.videoAnchorMs ?? (marker?marker.offsetMs-marker.videoOffsetMs:session.videoStartedAt-session.startedAt);
  const videoAnchor=Number.isFinite(ms)&&ms>=0&&ms<=session.durationLimitMs?ms:null;
  const uncertain=session.markers.some(item=>Math.abs(item.at-session.startedAt-item.offsetMs)>2000);
  const length=Math.min(session.durationLimitMs||3600000,Math.max(0,session.endedAt-session.startedAt)||session.durationLimitMs||3600000);
  const gaps=(session.segments||[]).filter(row=>row.gap&&Number.isFinite(row.endMs)).map(row=>row.endMs);
  return {videoAnchor,uncertain,length,epoch:session.startedAt,gaps};
}

export function alignTrace(report,session,manual) {
  const summary=report?.summary;
  if(!summary||summary.clock!=='device-boot'||!Number.isFinite(summary.startMs)||!Number.isFinite(summary.endMs))return;
  const clock=sessionClock(session);
  const auto=report.correlation;
  if(manual?.digest===report.digest&&Number.isFinite(manual?.offset))return {...manual,manual:true};
  if(!auto||clock.uncertain||report.source==='import'||report.deviceId!==session.deviceId||
    !Number.isSafeInteger(auto.offset)||!Number.isFinite(auto.uncertainty)||auto.uncertainty<0||auto.uncertainty>3000)return;
  const offset=auto.offset-clock.epoch;
  if(summary.endMs+offset<0||summary.startMs+offset>clock.length)return;
  return {digest:report.digest,offset,uncertainty:auto.uncertainty};
}

export function traceRangeAt(report,session,calibration,from,to=from){
  if(!report?.digest||calibration?.digest!==report.digest||![calibration.offset,from,to].every(Number.isFinite))return;
  const {startMs,endMs}=report.summary;
  const first=Math.min(from,to),last=Math.max(from,to);
  if(first<0||last>sessionClock(session).length||first-calibration.offset<startMs||last-calibration.offset>endMs)return;
  if(session.segments?.some(row=>row.gap&&row.startMs<=last&&(!Number.isFinite(row.endMs)||row.endMs>=first)))return;
  return {id:report.id,startMs:first-calibration.offset,endMs:last-calibration.offset,pid:report.targetPid,
    manual:!!calibration.manual,uncertainty:calibration.uncertainty};
}

export function replayPosition(report,session,calibration,focus) {
  if(focus?.sessionId!==session.id||!report||focus.traceId!==report.id||!Number.isFinite(focus.startMs))return;
  const ms=focus.startMs+calibration?.offset;
  return traceRangeAt(report,session,calibration,ms)?ms:undefined;
}

// Group densely sampled channels by 100 ms, preserving actual timestamps
// and reporting collapsed events rather than pretending they did not exist.
export function createTrack(name,label,gaps=[]){
  const slots=new Map();
  let times=[];
  let partial=false,dirty=false,count=0;
  function add(ms,text,duration=0){
    if(!Number.isFinite(ms)||Math.abs(ms)>86400000||typeof text!=='string'||!Number.isFinite(duration)||duration<0){partial=true;return;}
    const slot=Math.floor(ms/100);
    const old=slots.get(slot);
    if(!old&&slots.size>=36000){partial=true;return;}
    count++;
    if(!old||duration>=old.duration){
      if(!old)dirty=true;
      slots.set(slot,{ms,text:text.slice(0,280),previewShortened:text.length>280,duration,collapsed:old?old.collapsed+1:0});
    }else old.collapsed++;
  }
  function at(position){
    if(dirty){times=Array.from(slots.keys()).sort((a,b)=>a-b);dirty=false;}
    let lo=0,hi=times.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(slots.get(times[mid]).ms<=position)lo=mid+1;
      else hi=mid;
    }
    const previous=lo?slots.get(times[lo-1]):null;
    const next=lo<times.length?slots.get(times[lo]):null;
    const gap=previous?position-previous.ms:Infinity;
    // Manual captures sample every 5 s on a 1 s scheduler. Never carry a value across a disconnect.
    const span=Math.max(previous?.duration||0,name==='performance.jsonl'?6000:1300);
    const current=previous&&gap<=span&&!gaps.some(ms=>previous.ms<ms&&position>=ms)?previous:null;
    return {name,label,previous:previous?.ms===position?slots.get(times[lo-2])?.ms:previous?.ms,next:next?.ms,current,count,partial};
  }
  return {add,at,gap(){partial=true;}};
}

function compactPerformance(snapshot){
  const data=[['CPU',snapshot?.cpu?.usage,'%'],['RAM',snapshot?.memory?.usage,'%'],
    ['FPS',measuredFps(snapshot?.fps?.foreground??snapshot?.fps),''],
    [tr('屏幕刷新率'),displayRefreshRate(snapshot?.fps?.surfaceFlinger),' Hz'],
    [tr('电池温度'),snapshot?.battery?.present===false?null:snapshot?.battery?.temperature,'°C'],
    [tr('热区温度'),snapshot?.thermal?.hottest,'°C']].filter(([,value])=>Number.isFinite(value));
  return data.length?data.map(([key,value,unit])=>key+' '+value+unit).join(' · '):tr('未测得前台帧率');
}

export function channelReader(file,clock){
  const track=createTrack(file.name,file.label,clock.gaps);
  if(file.truncated)track.gap();
  const decoder=new TextDecoder();
  let tail='',dropping=false;
  function parse(line){
    if(!line.trim())return;
    try{
      const row=JSON.parse(line);
      const at=Number.isFinite(row.offsetMs)?row.offsetMs:clock.uncertain?NaN:row.at-clock.epoch;
      if(!Number.isFinite(at)||at<0)return track.gap();
      if(Number.isFinite(row.at)&&Math.abs(row.at-clock.epoch-at)>2000)clock.uncertain=true;
      if(file.name==='performance.jsonl'&&row.snapshot)track.add(at,compactPerformance(row.snapshot));
      else if(row.sourceTime==='host-receipt'&&typeof row.text==='string')track.add(at,row.text);
      else track.gap();
    }catch{track.gap();}
  }
  function feed(bytes,complete){
    const rows=decoder.decode(bytes,{stream:!complete}).split('\n');
    for(let i=0;i<rows.length;i++){
      if(!dropping)tail+=rows[i];
      if(tail.length>256*1024){dropping=true;track.gap();}
      if(i!==rows.length-1||complete){
        if(!dropping)parse(tail);
        dropping=false;tail='';
      }
    }
  }
  return {track,feed};
}
