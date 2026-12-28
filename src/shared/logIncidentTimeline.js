import { measuredFps } from '../../electron/lib/performance-fps.mjs';

function rowClock(row,source) {
  if (source==='realtime') return 'received';
  return row.clockBasis;
}
export function buildIncidentTimeline(rows,source) {
  const basis=rowClock(rows.find(row=>Number.isFinite(source==='realtime'?row.receivedAt:row.ts))||{},source);
  const list=[], times=[];
  let ordered=true;
  for (const row of rows) {
    const t=source==='realtime'?row.receivedAt:row.ts;
    if (rowClock(row,source)!==basis || !basis || basis==='unknown' || !Number.isFinite(t)) continue;
    if (times.length && t<times[times.length-1]) ordered=false;
    list.push(row); times.push(t);
  }
  const start=ordered?times[0]:times.reduce((x,n)=>Math.min(x,n),Infinity);
  const end=ordered?times.at(-1):times.reduce((x,n)=>Math.max(x,n),-Infinity);
  const bins=new Map();
  for(let i=0;i<list.length;i++){
    const row=list[i];
    if (!['E','F','A'].includes(row.level) && !row.errorType) continue;
    const time=times[i],slot=Math.min(95,Math.floor(96*(time-start)/Math.max(end-start,1)));
    const point=bins.get(slot);
    if (!point) bins.set(slot,{entry:row,at:time,count:1});
    else point.count++;
  }
  function nearest(at) {
    if (!times.length || !Number.isFinite(at)) return;
    if (!ordered) {
      let match=0;
      for (let i=1; i<times.length; i++) if(Math.abs(times[i]-at)<Math.abs(times[match]-at)) match=i;
      return list[match];
    }
    let lo=0,hi=times.length-1;
    while(lo<hi) {
      const mid=(lo+hi)>>>1;
      if(times[mid]<at)lo=mid+1;
      else hi=mid;
    }
    return list[lo>0 && at-times[lo-1]<times[lo]-at ? lo-1 : lo];
  }
  return {start,end,basis,entries:list,times,ordered,omitted:rows.length-list.length,nearest,
    absolute:['received','host-received','explicit-offset'].includes(basis),errors:[...bins.values()]};
}

export function incidentWindowRows(data,a,b) {
  const left=Math.min(a,b), right=Math.max(a,b);
  return data.entries.filter((row,index)=>data.times[index]>=left && data.times[index]<=right);
}

const finite=value=>Number.isFinite(value)?value:null;
export function metricSamples(history,id) {
  return history.filter(value=>value.deviceId===id && Number.isFinite(value.timestamp)).slice(-720).map(sample=>sample.sampleError ? {at:sample.timestamp} : ({
    at:sample.timestamp, cpu:finite(sample.cpu?.usage), memory:finite(sample.memory?.usage),
    temperature:finite(sample.thermal?.hottest), app: sample.fps?.foreground?.packageName,
    fps:measuredFps(sample.fps?.foreground),
  }));
}

export function metricPath(samples,key,from,to,max) {
  let path='',last;
  for (const point of samples) {
    if(point.at<from || point.at>to) continue;
    const value=point[key];
    if(!Number.isFinite(value)) {last=null;continue;}
    const x=1000*(point.at-from)/Math.max(1,to-from);
    const y=30-Math.max(0,Math.min(1,value/max))*28;
    path+=(last!=null && point.at>last && point.at-last<=20000?'L':'M')+x.toFixed(2)+','+y.toFixed(2);
    last=point.at;
  }
  return path;
}

export function mediaPosition(file,at,timeline,manualZero) {
  const zero=Number.isFinite(manualZero)?manualZero:timeline.absolute && file.clockBasis==='explicit-offset'?file.firstTs:null;
  if (!Number.isFinite(zero) || !Number.isFinite(at) || at<zero) return null;
  return Math.round(at-zero);
}
