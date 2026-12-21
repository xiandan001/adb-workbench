import { useEffect, useState } from 'react';
import { anomalyPageSize } from '../../electron/lib/performance-trace-anomaly.mjs';
import { traceReason } from '../shared/performanceTraceView.js';
import { tr } from '../shared/i18n.js';

// Page data is intentionally separate from the bounded summary and the AI handoff.
// A late reply can never replace a different record, metric or page.
export function useAnomalyPage(report,request,enabled,kind,page) {
  const [result,setResult]=useState(null);
  const [attempt,setAttempt]=useState(0);
  const {id,summary,digest}=report;
  useEffect(()=>{
    if(!enabled)return;
    let live=true;
    request('anomalies',{id,kind,page}).then(data=>{
      if(!live)return;
      if(data?.id!==id||data.digest!==digest||data.kind!==kind||data.page!==page||
        !Array.isArray(data.events)||data.events.length>anomalyPageSize)throw Error(tr('加载异常列表失败，请重试。'));
      setResult({summary,kind,page,attempt,data});
    }).catch(error=>{
      if(live)setResult({summary,kind,page,attempt,error:error.message||tr('加载异常列表失败，请重试。')});
    });
    return ()=>{live=false;};
  },[enabled,id,summary,digest,request,kind,page,attempt]);
  if(!enabled)return null;
  if(result?.summary!==summary||result.kind!==kind||result.page!==page||result.attempt!==attempt)return {loading:true};
  if(result.error)return {error:result.error,retry:()=>setAttempt(n=>n+1)};
  const start=(page-1)*anomalyPageSize;
  const items=result.data.events.map((event,i)=>({event,index:start+i,reason:traceReason(event)}));
  return {items,start,total:result.data.total};
}
