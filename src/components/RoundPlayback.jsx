import {useState} from 'react';
import {tr,useLocale} from '../shared/i18n.js';

function seek(data){
  const first=data.events.findIndex(row=>row.transactionId && row.stepId===data.clip.stepId);
  if(first>=0)return first;
  const next=data.events.findIndex(row=>row.mono>=data.clip.mono);
  return Math.max(0,next);
}

export function Playback({data,button,onClose}){
  useLocale();
  const [cursor,move]=useState(()=>seek(data));
  const [notice,setNotice]=useState('');
  const {clip,events}=data;
  const row=events[cursor];
  const exportZip=async()=>{
    const res=await window.electronAPI.flightExport(clip.id).catch(()=>null);
    if(!res?.cancelled)setNotice(res?.ok?tr('证据包已保存'):tr('保存失败'));
  };
  return <div className="space-y-2 rounded-lg border border-current/15 p-2 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <strong>{tr('故障时间线')} · #{clip.round??'—'}</strong>
      <button type="button" className={button} onClick={onClose}>{tr('关闭')}</button>
    </div>
    {Boolean(data.missing?.length||clip.gaps)&&<p className="text-amber-500">{tr('缺少证据：{0}。',{0:data.missing?.join(', ')||'—'})}</p>}
    {row&&<>
      <input className="w-full accent-emerald-500" type="range" min="0" max={events.length-1} value={cursor} aria-label={tr('故障时间线')} onChange={e=>move(+e.target.value)}/>
      <p>{cursor+1}/{events.length} · {row.source} · {row.offsetMs==null?tr('时间未对齐'):'+'+row.offsetMs+' ms'} · #{row.segment}</p>
      <div className="flex flex-wrap gap-1">
        {['action','protocol','log','metric','screen','camera','capture','trace'].map(key=>{
          const next=events.findIndex((r,i)=>i>cursor && r.source===key);
          const index=next<0?events.findIndex(r=>r.source===key):next;
          return index>=0&&<button type="button" key={key} className={button} onClick={()=>move(index)}>{key}</button>;
        })}
      </div>
      {row.png && <img src={'data:image/png;base64,'+row.png} alt={tr('截图')} className="max-h-64 max-w-full"/>}
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(row,(k,v)=>k==='png'?undefined:v,2)}</pre>
    </>}
    <p>{tr('原始回包和画面可能含敏感信息，导出前请核对。')}</p>
    <button type="button" className={button} onClick={exportZip}>{tr('导出复现证据包')}</button>
    <span role="status">{notice}</span>
  </div>;
}

export default function RoundPlayback({taskId,round,targetIndex,button}){
  useLocale();
  const [result,set]=useState(null);
  const api=window.electronAPI;
  const open=async()=>{
    try{
      const state=await api.flightState();
      const hit=state.clips.find(c=>c.runId===taskId && c.round===round && c.targetIndex===targetIndex);
      const data=hit && await api.flightRead(hit.id);
      set(data?.ok?data:false);
    }catch{set(false);}
  };
  if(!api?.flightState)return null;
  return result?<Playback data={result} button={button} onClose={()=>set(null)}/>:<>
    <button type="button" className={button} onClick={open}>{tr('故障时间线')}</button>
    {result===false&&<span role="status">{tr('本轮没有匹配的留证片段。')}</span>}
  </>;
}
