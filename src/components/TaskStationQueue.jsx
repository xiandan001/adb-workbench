import { useEffect, useRef, useState } from 'react';
import { CalendarClock, RefreshCw, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import SelectMenu from './SelectMenu.jsx';

const statuses = () => ({
  'pending-approval':tr('等待人工授权'),queued:tr('排队中'),reserved:tr('已预约'),running:tr('运行中'),
  protected:tr('写入保护中'),reconcile:tr('等待核对'),completed:tr('已完成'),failed:tr('失败'),
  cancelled:tr('已取消'),stale:tr('预约已失效'),
});
const finished = ['completed','failed','cancelled','stale'];

function StationReservations({theme,scripts,onReview}) {
  const api=window.electronAPI;
  const [data,setData]=useState(null), [stations,setStations]=useState([]);
  const [editor,edit]=useState({stationId:'',scriptId:'',owner:'',reason:'',scheduled:'',priority:1,allowOffline:false});
  const [busy,setBusy]=useState(false), [error,setError]=useState(''), [reload,setReload]=useState(0);
  const selected=stations.find(row=>row.id===editor.stationId);
  const labels=statuses();
  const missing=tr('预约未就绪或绑定已变化，请在工位队列中核对。');
  const accept=next=>setData(previous=>!previous || previous.revision<=next.revision ? next : previous);
  useEffect(()=>{
    let live=true;
    const off=api.onStationQueueChanged(next=>{ if(live && next.ok) accept(next); });
    Promise.all([api.testStationsList(),api.stationQueueRead()]).then(([profiles,snapshot])=>{
      if(!live) return;
      if(!profiles.ok || !snapshot.ok) throw Error(missing);
      setStations(profiles.items); accept(snapshot); setError('');
    }).catch(()=>{ if(live) setError(missing); });
    return ()=>{live=false;off();};
  },[api,missing,reload]);
  const send=async(name,payload)=>{
    if(busy) return;
    setBusy(true); setError('');
    try {
      const next=await api[name](payload);
      if(!next.ok) throw Error(missing);
      accept(next);
    } catch { setError(missing); }
    finally { setBusy(false); }
  };
  const update=fields=>edit(prev=>({...prev,...fields}));
  const menu=(key,label,options,placeholder)=><div className="min-w-0">{label}
    <SelectMenu ariaLabel={label} options={options} value={editor[key]} disabled={busy} placeholder={placeholder}
      isDark={isDarkTheme(theme)} className="mt-1 w-full" onChange={value=>update({[key]:value})} />
  </div>;
  const field='mt-1 block min-h-9 w-full rounded-lg border px-2 '+theme.input;
  const button='inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 disabled:opacity-45 '+theme.button.secondary;
  const reserve=event=>{
    event.preventDefault();
    if(!selected || busy) return;
    void send('stationQueueReserve',{
      stationId:selected.id,revision:selected.revision,scriptId:editor.scriptId,
      scheduledAt:editor.scheduled?new Date(editor.scheduled).getTime():0,
      owner:editor.owner,reason:editor.reason,priority:editor.priority,
      allowOffline:editor.allowOffline,exclusive:editor.allowOffline,
    });
  };
  const jobs=data?.jobs || [];
  const active=jobs.filter(job=>!finished.includes(job.status));
  const history=jobs.filter(job=>finished.includes(job.status)).slice(-10).reverse();
  return <div className="space-y-3 border-t border-current/10 p-4 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <p className={'mr-auto '+theme.textMuted}>{tr('预约只占用资源；运行前仍需本人核对目标与写入。')}</p>
      {data && <><span>{data.online ? tr('在线') : tr('离线')}</span>
        <button className={button} disabled={busy} type="button" onClick={()=>send('stationQueueDispatch',{enabled:!data.dispatching})}>
          {data.dispatching?tr('暂停派发'):tr('恢复派发')}
        </button></>}
      <button className={button} type="button" disabled={busy} onClick={()=>setReload(value=>value+1)}><RefreshCw size={13}/>{tr('刷新')}</button>
    </div>
    {data?.detachedCount>0 && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
      <p className="mr-auto">{tr('先前的授权已断开，有 {0} 项本机资源占用待核对。',{0:data.detachedCount})}</p>
      <button type="button" className={button} disabled={busy}
        onClick={()=>send('stationQueueReconcile',{detached:true,revision:data.revision})}>{tr('核对遗留占用')}</button>
    </div>}
    <form onSubmit={reserve} className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {menu('stationId',tr('测试工位'),stations.map(row=>({value:row.id,label:row.name+' · r'+row.revision})),tr('请选择工位'))}
      {menu('scriptId',tr('已保存测试'),scripts.map(row=>({value:row.id,label:row.name})),tr('请选择脚本'))}
      <label>{tr('预约时间（留空立即排队）')}<input type="datetime-local" className={field} value={editor.scheduled} onChange={e=>update({scheduled:e.target.value})}/></label>
      <label>{tr('申请人')}<input required maxLength={64} className={field} value={editor.owner} onChange={e=>update({owner:e.target.value})}/></label>
      <label>{tr('占用原因')}<input required maxLength={160} className={field} value={editor.reason} onChange={e=>update({reason:e.target.value})}/></label>
      {menu('priority',tr('优先级'),[tr('低'),tr('普通'),tr('高')].map((label,value)=>({label,value})))}
      <label className="flex items-center gap-2 md:col-span-2"><input type="checkbox" checked={editor.allowOffline} onChange={e=>update({allowOffline:e.target.checked})}/>
        {tr('确认资源由本机独占，允许离线运行此计划')}</label>
      <button type="submit" disabled={busy || !selected || !scripts.some(row=>row.id===editor.scriptId) || !data} className={'min-h-9 rounded-lg px-4 disabled:opacity-45 '+theme.button.primary}>{tr('提交预约')}</button>
    </form>
    {error && <p role="alert" className="text-amber-500">{error}</p>}
    <div className="max-h-80 divide-y divide-current/10 overflow-auto">
      {[...active,...history].map(job=>{
        const station=stations.find(s=>s.id===job.stationId), script=scripts.find(s=>s.id===job.scriptId);
        return <div key={job.taskId} className="flex flex-wrap items-center gap-2 py-2" data-station-job={job.status}>
          <div className="mr-auto min-w-0 break-all">
            <strong>{station?.name || job.stationId} · {script?.name || job.reason}</strong>
            <p className={theme.textMuted}>{[job.project,job.owner,job.reason,new Date(job.scheduledAt).toLocaleString(),tr('优先级')+' '+job.priority].filter(Boolean).join(' · ')}</p>
            {job.blockedBy && <p>{tr('当前持有：{0}',{0:job.blockedBy})}</p>}
          </div>
          <span>{labels[job.status]} {job.status==='queued'?'#'+job.position:''}</span>
          {job.status==='pending-approval' && <button type="button" disabled={busy} className={button} onClick={()=>send('stationQueueApprove',{taskId:job.taskId})}>{tr('批准排队')}</button>}
          {job.status==='reserved' && <button type="button" className={button} disabled={busy || !script || station?.revision!==job.stationRevision}
            onClick={()=>onReview(job,station,script)}>{tr('核对并运行')}</button>}
          {['pending-approval','queued','reserved'].includes(job.status) && <button type="button" className={button} disabled={busy}
            onClick={()=>send('stationQueueCancel',{taskId:job.taskId})}>{tr('取消预约')}</button>}
          {job.status==='reconcile' && <button type="button" className={button} disabled={busy}
            onClick={()=>send('stationQueueReconcile',{taskId:job.taskId})}>{tr('核对工位资源')}</button>}
        </div>;
      })}
    </div>
  </div>;
}

export default function TaskStationQueue(props) {
  useLocale();
  const section=useRef(null);
  const {focusQueue,onQueueOpened}=props;
  useEffect(()=>{
    if(!focusQueue||!section.current)return;
    const el=section.current;
    const frame=requestAnimationFrame(()=>{
      el.focus({preventScroll:true});
      el.scrollIntoView({block:'nearest'});
      onQueueOpened?.();
    });
    return ()=>cancelAnimationFrame(frame);
  },[focusQueue,onQueueOpened]);
  if(!window.electronAPI?.stationQueueRead) return null;
  return <section ref={section} tabIndex={-1} className={'rounded-xl border '+props.theme.card}>
    <header className="flex items-center justify-between gap-3 px-4 py-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><CalendarClock size={16}/>{tr('工位预约与队列')}</h3>
      <button type="button" className="wb-icon-btn wb-ghost wb-compact" aria-label={tr('收起')} onClick={props.onClose}><X/></button>
    </header>
    <StationReservations {...props}/>
  </section>;
}
