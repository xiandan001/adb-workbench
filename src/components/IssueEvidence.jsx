import {useEffect,useState} from 'react';
import {tr,useLocale} from '../shared/i18n.js';
import {attachCapture} from '../shared/deskBook.js';
import {connectionTarget} from '../shared/deviceDiscovery.js';
import {captureLabels,suggestEvidence} from '../shared/investigation.js';

export default function IssueEvidence({source,deviceId,device,packageName,online,locked,run,onPin,beforeRepeat}){
  useLocale();
  const [evidence,show]=useState(null),[error,fail]=useState(''),[busy,wait]=useState(false);
  useEffect(()=>{
    let live=true;
    const api=window.electronAPI;
    const load=async()=>{
      try{
        const opened=await api.reproductionOpen({id:source.id});
        if(!opened?.ok||!live)return;
        const session=opened.session;
        if(!['completed','partial','interrupted'].includes(session.status))return;
        const result=await api.reproductionReview(source.id);
        if(live&&result?.ok)show({...result,session});
      }catch{if(live)fail(tr('证据读取失败。'));}
    };
    void load();
    const off=api?.onReproductionUpdate?.(event=>{
      if(event.session?.id===source.id&&['completed','partial'].includes(event.session.status))void load();
    });
    return ()=>{live=false;off?.();};
  },[source.id]);
  if(!evidence)return error?<p role="alert">{error}</p>:null;
  const {session,now,previous}=evidence;
  const insight=suggestEvidence(now,previous);
  const retest=async()=>{
    if(busy)return;
    wait(true);fail('');
    try{
      const issueId=await beforeRepeat();
      if(!issueId)return;
      const result=await window.electronAPI.reproductionStart({deviceId:session.deviceId,title:session.title,
        binding:device&&connectionTarget(device),packageName:packageName||undefined,
        selection:session.selection,durationMs:session.durationLimitMs,retestOf:session.id});
      if(!result?.ok)throw Error(result?.error||tr('复现会话操作未完成。'));
      await attachCapture(result.session,issueId);
      run({destination:{kind:'reproduction',id:result.session.id,deviceId,issueId}});
    }catch(reason){fail(reason.message);}
    finally{wait(false);}
  };
  return <div className="mb-3 rounded-lg bg-[var(--soft)] p-3 text-xs leading-5">
    <strong>{tr('本次发现')}</strong>
    <p className="my-1 select-text whitespace-pre-wrap break-all">{insight}</p>
    <small>{session.deviceId} · {session.durationLimitMs/1000}s · {captureLabels(session.selection)}</small>
    <div className="desk-controls mt-2">
      {online&&deviceId===session.deviceId&&!session.automatic&&session.status!=='interrupted'&&
        <button disabled={busy||locked} className="desk-primary" onClick={retest}>{tr('按原条件复测')}</button>}
      <button disabled={locked} onClick={()=>onPin(insight)}>{tr('记入排查笔记')}</button>
    </div>
    {error&&<p role="alert">{error}</p>}
  </div>;
}
