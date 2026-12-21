import { startTransition, useEffect, useState } from 'react';
import { needsTraceUpgrade } from '../../electron/lib/performance-trace-anomaly.mjs';

// Returning to the panel can subscribe to the running request. Never cache
// the result here: the library file is authoritative on the next open.
let upgrading;
function requestUpgrade(report,request) {
  const {id,digest}=report;
  if(upgrading?.id===id&&upgrading.digest===digest)return upgrading.result;
  const result=request('upgrade',{id}).finally(()=>{
    if(upgrading?.result===result)upgrading=null;
  });
  upgrading={id,digest,result};
  return result;
}

// Keep the saved summary interactive. A quick trip through the history should
// not start a disk scan for each item, or flash a spinner for small traces.
export default function useTraceUpgrade(report,paused,request,setReport,setHistory) {
  const [notice,setNotice]=useState(null);
  useEffect(()=>{
    setNotice(null);
    if(paused||!needsTraceUpgrade(report))return;
    let live=true;
    const hint=setTimeout(()=>setNotice({report,state:'updating'}),650);
    const timer=setTimeout(async()=>{
      try {
        const next=await requestUpgrade(report,request);
        if(!live)return;
        if(next?.cancelled){setNotice(null);return;}
        if(next?.id!==report.id||next.digest!==report.digest||!next.summary?.anomalyCounts){
          setNotice({report,state:'failed'});
          return;
        }
        startTransition(()=>{
          setReport(current=>current===report?next:current);
          if(next.status!==report.status||next.reason!==report.reason){
            setHistory(rows=>rows.map(item=>item.id===next.id?{...item,status:next.status,reason:next.reason}:item));
          }
          setNotice(null);
        });
      } catch {
        if(live)setNotice({report,state:'failed'});
      } finally {clearTimeout(hint);}
    },220);
    return ()=>{live=false;clearTimeout(timer);clearTimeout(hint);};
  },[report,paused,request,setReport,setHistory]);
  return !paused&&notice?.report===report?notice.state:'';
}
