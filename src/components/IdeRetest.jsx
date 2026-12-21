import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, RotateCcw } from 'lucide-react';
import ChoiceMenu from './ChoiceMenu.jsx';
import { attachCapture, captureOwners, issues } from '../shared/deskBook.js';
import { connectionTarget } from '../shared/deviceDiscovery.js';
import { matchesIdeBaseline, preferredIdeBaseline } from '../shared/ideBaseline.js';
import {traceCandidate} from '../shared/traceRetest.js';
import { captureLabels } from '../shared/investigation.js';
import { tr, formatDateTime, useLocale } from '../shared/i18n.js';

export default function IdeRetest({context,device,application,projectName,run,close,locked,retest,showToast,verify}) {
  useLocale();
  const [rows,setRows]=useState([]),[selected,pick]=useState(null);
  const [busy,setBusy]=useState(false),[error,fail]=useState('');
  const [trace,setTrace]=useState(null);
  const ticket=useRef(null);
  const deviceId=device?.id;
  const target=JSON.stringify([deviceId,device?.generation,application,projectName]);
  useEffect(()=>{return ()=>{ticket.current=null;};},[target]);
  useEffect(()=>{
    if(!context.traceId)return;
    let current=true;
    window.electronAPI.perfTrace({action:'detail',id:context.traceId}).then(value=>{
      if(current&&value?.ok)setTrace(value.result);
      else if(current)fail(tr('证据读取失败。'));
    }).catch(()=>{if(current)fail(tr('证据读取失败。'));});
    return ()=>{current=false;};
  },[context.traceId]);
  useEffect(()=>{
    let current=true,revision=0;
    const load=async()=>{
      if(!deviceId)return;
      const epoch=++revision;
      const result=await window.electronAPI.reproductionList();
      if(!current||epoch!==revision)return;
      if(!result?.ok)throw Error();
      const sessions=result.sessions.filter(s=>s.deviceId===deviceId&&!s.automatic&&['completed','partial'].includes(s.status));
      setRows(sessions);
    };
    const refresh=()=>load().catch(()=>{if(current)fail(tr('证据读取失败。'));});
    void refresh();
    const off=window.electronAPI.onReproductionUpdate?.(({session})=>{
      if(session?.deviceId===deviceId&&['completed','partial'].includes(session.status))void refresh();
    });
    return ()=>{current=false;off?.();};
  },[deviceId]);
  const row=selected?.target===target?rows.find(r=>r.id===selected.id):
    rows.length?preferredIdeBaseline(rows,device,application,projectName,context.baselineId):null;
  const matched=row&&matchesIdeBaseline(row,device,application,projectName);
  const evidence=matched&&row.selection?.logs&&row.selection.performance;
  const canVerify=verify&&evidence&&device.transportId&&device.serverSession&&Number.isSafeInteger(device.generation);
  const canTrace=context.traceId&&context.traceId===trace?.id&&traceCandidate(trace,device,application)&&verify&&
    device.transportId&&device.serverSession&&Number.isSafeInteger(device.generation);
  async function deployTrace(){
    if(!canTrace||locked||busy)return;
    const id=ticket.current=Symbol();
    setBusy(true);fail('');
    try{
      const binding=connectionTarget(device);
      const baseline={id:trace.id,digest:trace.digest,deviceId,packageName:application};
      const checked=await window.electronAPI.perfTrace({action:'retestPlan',...baseline,binding});
      if(!checked?.ok)throw Error(tr('设备或采集条件已变化，请重新核对。'));
      if(ticket.current===id)await verify({trace:baseline,args:{binding,deviceId,packageName:application}});
    }catch(e){if(ticket.current===id)fail(e.message);}
    finally{if(ticket.current===id)setBusy(false);}
  }
  function go(id,issueId){
    close();
    run({destination:{kind:'reproduction',id,deviceId,issueId,packageName:application,projectName}});
  }
  async function repeat(deploy){
    if(!matched||locked||busy||(deploy&&!canVerify))return;
    const id=ticket.current=Symbol();
    setBusy(true);fail('');
    try{
      if(deploy){
        const api=window.electronAPI;
        const [captures,automatic,flight]=await Promise.all([api.reproductionList(),api.reproductionAutoState?.(),api.flightState?.()]);
        if(!captures?.ok||automatic?.ok===false||flight?.ok===false)throw Error(tr('复现会话读取失败。'));
        if(captures.activeId||[automatic?.auto?.phase,flight?.phase].some(phase=>phase&&phase!=='idle'))
          throw Error(tr('已有复现采集正在进行，请先结束当前会话。'));
      }
      const data=await window.electronAPI.reproductionOpen({id:row.id});
      if(!data?.ok)throw Error(data?.error||tr('证据读取失败。'));
      const s=data.session;
      if(!matchesIdeBaseline(s,device,application,projectName)||s.id!==row.id||
        s.durationLimitMs!==row.durationLimitMs||JSON.stringify(s.selection)!==JSON.stringify(row.selection))
        throw Error(tr('设备或采集条件已变化，请重新核对。'));
      const owners=captureOwners(await issues(),s,context.baselineId===s.id?context.issueId:undefined);
      if(ticket.current!==id)return;
      if(owners.length>1)return go(s.id);
      const args={deviceId,binding:connectionTarget(device),
        title:s.title,durationMs:s.durationLimitMs,selection:s.selection,retestOf:s.id,
        packageName:application,projectName,ideRetest:true};
      if(deploy)return await verify({args,issueId:owners[0]?.id});
      const result=await window.electronAPI.reproductionStart(args);
      if(!result?.ok)throw Error(result?.error||tr('复现会话操作未完成。'));
      let linked;
      try{linked=await attachCapture(result.session,owners[0]?.id);}
      catch{showToast?.(tr('未能保存问题，请检查本机可用空间。'));}
      if(ticket.current===id)go(result.session.id,linked?.id);
    }catch(e){if(ticket.current===id)fail(e.message);}
    finally{setBusy(false);}
  }
  return <div className="ide-retest">
    <h3>{tr('复测对比')}</h3>
    {context.traceId&&trace?.id===context.traceId&&<>
      <small>{['Perfetto',trace.deviceId,trace.packageName,trace.seconds+' s'].join(' · ')}</small>
      {canTrace?<button className="desk-primary" disabled={locked||busy} onClick={deployTrace}>
        {tr('编译部署并重新追踪')}</button>:<small>{tr('设备、应用或项目不匹配，仅可查看记录。')}</small>}
    </>}
    {rows.length>0&&<ChoiceMenu compact={false} aria-label={tr('复测基线')} disabled={busy} value={row?.id||''} onChange={e=>{pick({target,id:e.target.value});fail('');}}>
      {!row&&<option value="" disabled>{tr('无匹配基线，可查看其他记录')}</option>}
      {rows.map(s=><option key={s.id} value={s.id}>{[s.title,s.conditions?.packageName,s.projectName,formatDateTime(s.startedAt),
        !matchesIdeBaseline(s,device,application,projectName)&&tr('仅查看')].filter(Boolean).join(' · ')}</option>)}
    </ChoiceMenu>}
    {row&&<small>{Math.round(row.durationLimitMs/1000)} s · {captureLabels(row.selection)} · {row.conditions?.packageName||tr('未验证')}</small>}
    {row&&!matched&&<small>{tr('设备、应用或项目不匹配，仅可查看记录。')}</small>}
    {canVerify&&<small>{tr('编译、安装并启动后按上述条件采集。请在设备上复现问题，结束后自动对比。')}</small>}
    {matched&&verify&&!evidence&&<small>{tr('一键验证需要同时包含日志与性能的基线。')}</small>}
    {error&&<p role="alert" className="ide-error">{error}</p>}
    <div className="ide-buttons">
      {canVerify&&<button disabled={locked||busy} className="desk-primary" onClick={()=>repeat(true)}>{tr('编译部署并验证修复')}</button>}
      {matched&&<button disabled={locked||busy} className={canVerify?'':'desk-primary'} onClick={()=>repeat(false)}><RotateCcw/>{tr('按原条件复测')}</button>}
      {(!matched||(verify&&!evidence))&&<button disabled={locked||busy||!deviceId} onClick={()=>go('')}><ArrowUpRight/>{tr('复现采证')}</button>}
      {row&&<button disabled={busy} onClick={()=>go(row.id)}>{tr('查看详情')}</button>}
      <button type="button" disabled={locked||busy} onClick={retest}><ArrowUpRight/>{tr('去测试中心复测')}</button>
    </div>
  </div>;
}
