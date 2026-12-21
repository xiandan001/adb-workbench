import { useEffect, useRef, useState } from 'react';
import { boardLayout, boardPage, boardRows } from '../shared/labBoard.js';
import { outcomeLabel } from '../shared/taskOutcomeLabels.js';
import { Monitor, Smartphone, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';

function Board({ peers,jobs,reports }) {
  const [attention,filter]=useState(false),[position,move]=useState(0);
  const [rotation,rotate]=useState(()=>!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const [layout,resize]=useState(()=>boardLayout(window.innerWidth,window.innerHeight));
  const {rows,alerts,waiting}=boardRows(peers,jobs,reports);
  const {page,pages,visible}=boardPage(attention?alerts:rows,position,layout.capacity);
  const signature=alerts.map(row=>row.index+':'+row.status+':'+row.rank).join('|');
  const [seen,mark]=useState(signature);
  if (seen!==signature){mark(signature);move(0);}
  useEffect(()=>{
    const update=()=>resize(boardLayout(window.innerWidth,window.innerHeight));
    window.addEventListener('resize',update);
    return ()=>window.removeEventListener('resize',update);
  },[]);
  useEffect(()=>{
    if(!rotation||pages<2)return;
    const timer=setInterval(()=>{if(!document.hidden)move(value=>(value+1)%pages);},12000);
    return ()=>clearInterval(timer);
  },[rotation,pages,signature]);
  const phases={idle:tr('空闲'),reserved:tr('已预约'),running:tr('运行中'),waiting:tr('等待上电'),
    offline:tr('离线'),failed:tr('失败'),'pending-approval':tr('待批准'),unknown:tr('未知'),completed:tr('已完成'),cancelled:tr('已取消')};
  const stats=[[tr('在线'),peers.filter(peer=>peer.online).length+' / '+peers.length],
    [tr('运行中'),rows.filter(row=>row.status==='running').length],[tr('排队中'),waiting],[tr('需关注'),alerts.length]];
  const action='rounded-lg border border-white/10 px-3 py-2 hover:bg-white/10';
  function browse(delta){move(page+delta);rotate(false);}
  return <>
    <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
      {stats.map(([title,value],i)=><div key={title} className="rounded-2xl bg-white/5 p-4">
        <span className="text-sm text-slate-300">{title}</span>
        <div className={'mt-2 text-3xl font-semibold tabular-nums '+(i===3 && value?'text-orange-300':'')}>{value}</div>
      </div>)}
    </div>
    <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-slate-300">
      <label className="mr-auto flex items-center gap-2">
        <input type="checkbox" checked={attention} onChange={event=>{filter(event.target.checked);move(0);}} className="accent-emerald-400"/>
        {tr('只看需关注的工位')}
      </label>
      {pages>1&&<>
        <button type="button" className={action} onClick={()=>browse(-1)}>{tr('上一页')}</button>
        <span className="tabular-nums">{page+1} / {pages}</span>
        <button type="button" className={action} onClick={()=>browse(1)}>{tr('下一页')}</button>
        <button type="button" className={action} onClick={()=>rotate(value=>!value)}>{rotation?tr('暂停轮播'):tr('自动轮播')}</button>
      </>}
    </div>
    <div className="grid gap-4" style={{gridTemplateColumns:'repeat('+layout.columns+',minmax(0,1fr))'}}>
      {visible.map(row=><section key={row.index} className={'min-w-0 rounded-2xl border p-5 '+
        (row.rank===0?'border-red-400/50 bg-red-400/10':row.rank===1?'border-orange-400/30 bg-orange-400/5':'border-white/10 bg-white/5')}>
        <div className="flex items-center justify-between gap-3">
          <strong className="truncate text-lg">{tr('工位')} {String(row.index).padStart(2,'0')}</strong>
          <span className={'shrink-0 text-sm '+(row.rank<2?'text-orange-300':'text-emerald-300')}>
            {phases[row.status]}{row.held?' · '+tr('下发已暂停'):''}
          </span>
        </div>
        {row.total>0 && <div className="mt-4 flex items-center gap-3 text-sm tabular-nums">
          <progress className="wb-meter flex-1" data-dark="true" aria-label={tr('工位')+' '+row.index} value={row.complete} max={row.total}/>
          {row.complete} / {row.total}
        </div>}
        {row.result && <div className="mt-4 text-sm text-slate-300">
          {tr('最近结果')} · {phases[row.result.status]}
          <div className="mt-1">{row.result.unit?outcomeLabel(row.result):tr('未标明统计单位')}</div>
        </div>}
      </section>)}
    </div>
    {!visible.length&&<p className="py-12 text-center text-slate-300">{attention?tr('暂无需关注的工位'):tr('暂无已配对工位')}</p>}
  </>;
}

function PhoneGrant({ grant, call, busy, btn, base, theme }) {
  const [optional, allow] = useState(false);
  const [canHold,permit]=useState(false);
  const pending = grant.pending;
  return <div className="mt-2 space-y-2 rounded-xl border border-current/10 p-3 leading-6">
    <div className="flex flex-wrap items-center gap-2">
      <Smartphone size={15}/>
      <strong>{grant.active?tr('已授权手机'):pending?tr('核对手机请求'):tr('手机配对码')}</strong>
      <code className="select-all text-base font-semibold">{pending?.match || grant.code || grant.remote}</code>
      <span>{pending?.remote}</span>
      <span className={theme.textMuted}>{Math.floor(grant.seconds/60)}:{String(grant.seconds%60).padStart(2,'0')}</span>
      <button className={btn+' ml-auto'} type="button" disabled={!!busy} onClick={()=>call('mobileClose')}>{tr('关闭手机访问')}</button>
    </div>
    {!grant.active && !pending && <>
      <code className="select-all break-all text-sm">{grant.origin}</code>
      <p>{tr('同一局域网访问。临时证书须受信任，无法验证时请停止配对。')}</p>
      <code className={'block select-all break-all '+theme.textMuted}>{grant.fingerprint}</code>
    </>}
    {pending && <div className="flex flex-wrap items-center gap-3">
      <label className="inline-flex items-center gap-2"><input type="checkbox" className="accent-emerald-500" checked={optional}
        onChange={event=>allow(event.target.checked)}/>{tr('允许取消唯一的待执行任务')}</label>
      <label className="inline-flex items-center gap-2"><input type="checkbox" className="accent-emerald-500" checked={canHold}
        onChange={event=>permit(event.target.checked)}/>{tr('允许暂停尚未下发的任务')}</label>
      <button className={base+theme.button.primary} type="button" disabled={!!busy} onClick={()=>call('mobileApprove',{id:pending.id,allowCancel:optional,allowPause:canHold})}>{tr('核对一致，批准')}</button>
    </div>}
    {grant.active && <span>{[grant.allowCancel&&tr('允许取消唯一的待执行任务'),grant.allowPause&&tr('允许暂停尚未下发的任务')].filter(Boolean).join(' · ')||tr('只读')}</span>}
  </div>;
}

export default function LabMonitor({ status, call, busy, btn, base, theme }) {
  useLocale();
  const dialog = useRef(null);
  const surface=useRef(null);
  const [full,fullscreen]=useState(false);
  const [visible, show] = useState(false);
  const grant = status.mobile;
  useEffect(()=>{
    if(!visible)return;
    const changed=()=>fullscreen(document.fullscreenElement===surface.current);
    document.addEventListener('fullscreenchange',changed);
    return ()=>document.removeEventListener('fullscreenchange',changed);
  },[visible]);
  async function screen(){
    try{
      if(document.fullscreenElement===surface.current)await document.exitFullscreen();
      else await surface.current?.requestFullscreen?.();
    }catch{fullscreen(false);}
  }
  return <div>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={btn} onClick={()=>{show(true);dialog.current.showModal();}}>
        <Monitor size={15}/>{tr('实验室看板')}
      </button>
      {!grant && <button type="button" className={btn} disabled={!!busy} onClick={()=>call('mobileOpen')}>
        <Smartphone size={15}/>{tr('开启手机看板 · 30 分钟')}
      </button>}
      <span className={theme.textMuted}>{tr('手机仅看匿名进度，首次需批准。')}</span>
    </div>
    {grant && <PhoneGrant key={grant.pending?.id||'phone'} {...{grant,call,busy,btn,base,theme}}/>}
    <dialog ref={dialog} onClose={()=>{
      if(document.fullscreenElement===surface.current)void document.exitFullscreen().catch(()=>{});
      show(false);fullscreen(false);
    }} className="fixed inset-0 m-0 h-screen max-h-none w-screen max-w-none bg-[#121817] p-0 text-white backdrop:bg-black">
      <div ref={surface} className="h-full w-full overflow-y-auto bg-[#121817] p-6 sm:p-10">
      <div className="mb-7 flex items-center gap-3">
        <Monitor size={25} className="text-emerald-300"/>
        <h2 className="text-2xl font-semibold">{tr('实验室看板')}</h2>
        {document.fullscreenEnabled&&<button className="ml-auto rounded-xl border border-white/10 p-3 hover:bg-white/10" type="button"
          onClick={screen}>{full?tr('退出全屏'):tr('全屏')}</button>}
        <button className="rounded-xl border border-white/10 p-3 hover:bg-white/10" type="button"
          aria-label={tr('关闭')} onClick={()=>dialog.current.close()}><X size={20}/></button>
      </div>
      {visible && <Board {...status.data}/>}
      </div>
    </dialog>
  </div>;
}
