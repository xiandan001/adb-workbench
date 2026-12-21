import { useState, useEffect } from 'react';
import { Download, Activity, Cpu } from 'lucide-react';
import { tr, useLocale, formatDateTime } from '../shared/i18n.js';
import { desktopVitals, watchVitals } from '../shared/desktopVitals.js';

function ResourceList({queue}) {
  useLocale();
  const [busy,setBusy]=useState(null),[notice,show]=useState('');
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>show(''),2600);
    return ()=>clearTimeout(timer);
  },[notice]);
  const sources={search:tr('搜索'),logs:tr('日志'),ai:tr('AI 分析'),trace:'Perfetto',device:tr('设备工具'),
    artifact:tr('产物'),replay:tr('复现采证'),quality:tr('质量'),ide:'IDE',preview:tr('文件预览'),other:tr('其他')};
  const states={waiting:tr('排队中'),running:tr('运行中'),stopping:tr('正在取消'),cancelled:tr('已取消'),failed:tr('失败'),completed:tr('已完成')};
  const priorities={interactive:tr('前台'),live:tr('实时'),report:tr('分析'),index:tr('索引')};
  const mode={critical:tr('硬件操作优先'),normal:tr('正常'),reduced:tr('已降低后台并发'),closing:tr('正在退出')};
  async function cancel(id){
    setBusy(id);
    try{
      const result=await window.electronAPI.cancelResource(id);
      show(result?.ok?tr('已请求取消'):tr('任务状态已变化'));
    }catch{show(tr('取消失败'));}
    finally{setBusy(null);}
  }
  return <details className="my-2 rounded-lg border border-current/10 p-3 text-xs">
    <summary className="cursor-pointer">{tr('资源调度')} · {mode[queue.mode]} · {queue.active} / {queue.capacity}</summary>
    <p className="my-2 opacity-70">{tr('保留前台处理能力。设备写入、刷机和停止指令不进入此队列。')}</p>
    {notice&&<p role="status" className="my-1">{notice}</p>}
    <div className="max-h-60 overflow-y-auto">
      {[...queue.tasks,...queue.recent].map(row=><div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-current/10 py-2" key={row.id}>
        <span className="mr-auto">{sources[row.source]} · {priorities[row.priority]}</span>
        <small className={row.state==='running'?'text-emerald-500':''}>{states[row.state]}</small>
        <small className="tabular-nums">{tr('排队 {0} ms · 用时 {1} ms',{0:row.waitMs,1:row.elapsedMs})}</small>
        {row.cancelable&&<button type="button" disabled={busy!==null} onClick={()=>cancel(row.id)}>{tr('取消')}</button>}
      </div>)}
    </div>
  </details>;
}

export default function DeskMonitor() {
  useLocale();
  const [stats,set]=useState(desktopVitals);
  useEffect(()=>{
    watchVitals(true,set);
    return ()=>watchVitals(false);
  },[]);
  const rows=stats.samples.slice(-180);
  const peak=Math.max(1,...rows.map(row=>row.workingMiB));
  const {memory,background,waitMs,blocked}=stats.health;
  const loop=stats.current?.mainLoop;
  function download(){
    const url=URL.createObjectURL(new Blob([JSON.stringify(stats,null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='desktop-'+Date.now()+'.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1500);
  }
  const time=n=>Number.isFinite(n)?n+' ms':'—';
  return <section className="desk-grid">
    <section className="desk-paper">
      <h3><Activity/>{tr('界面响应')}<button className="ml-auto" onClick={download}><Download/>{tr('导出诊断记录')}</button></h3>
      {[[tr('首屏绘制'),time(stats.startup)], [tr('页面切换')+' · P95',time(stats.navigation?.p95)],
        [tr('输入响应')+' · P95',time(stats.input?.p95)], [tr('主线程长任务'),stats.blocks?.count??0],
        [tr('主进程峰值延迟'),time(loop?.peakMs)],[tr('主进程忙碌率'),Number.isFinite(loop?.busyPercent)?loop.busyPercent+'%':'—']].map(([label,value])=>
        <div className="desk-row flex items-center" key={label}><span>{label}</span><strong className="tabular-nums">{value}</strong></div>)}
      {blocked&&<p role="status" className="text-xs text-amber-600">{tr('主进程响应变慢，请检查运行中的任务。')}</p>}
      <p className="desk-empty">{tr('仅本次启动，记录页面标识与耗时，不记录输入文本。')}</p>
      {stats.timings.filter(row=>row.kind==='longtask').slice(-6).reverse().map((row,i)=>
        <div key={i} className="desk-row flex items-center"><small>{formatDateTime(row.at)}</small><span>{row.route}</span>{time(row.ms)}</div>)}
    </section>
    <section className="desk-paper">
      <h3><Cpu/>{tr('进程资源')}<small>{stats.current?stats.current.workingMiB+' MiB · '+stats.current.cpu.toFixed(1)+'% CPU':'—'}</small></h3>
      <div className="desk-row flex items-center"><span>{tr('近 5 分钟内存变化')}</span>
        <strong className="tabular-nums">{memory?(memory.deltaMiB>0?'+':'')+memory.deltaMiB+' MiB':'—'}</strong></div>
      {memory?.growing&&<p role="status" className="text-xs text-amber-600">{tr('内存持续增长，请检查近期任务和进程资源。')}</p>}
      {stats.current?.queue&&<div className="desk-row flex items-center"><span>{tr('后台活动')}</span>
        <small>{tr('运行中')} · {stats.current.queue.active}</small><small>{tr('排队中')} · {stats.current.queue.waiting}</small>
      </div>}
      {stats.current?.queue?.tasks&&<>
        <div className="desk-row flex items-center"><span>{tr('后台占用')}</span><strong>{background} / {stats.current.queue.slots}</strong>
          <small>{tr('最长排队')} · {time(waitMs)}</small></div>
        {waitMs>=10000&&<p role="status" className="text-xs text-amber-600">{tr('任务等待较久，可在资源调度中取消不再需要的任务。')}</p>}
        <ResourceList queue={stats.current.queue}/>
      </>}
      {rows.length>1&&<svg viewBox="0 0 360 96" width="100%" aria-label={tr('内存趋势')} className="mt-3 max-h-28">
        <polyline fill="none" stroke="var(--accent)" strokeWidth="2" points={rows.map((r,i)=>[i*358/Math.max(1,rows.length-1),94-90*r.workingMiB/peak].join(',')).join(' ')}/>
      </svg>}
      {stats.current?.rows.map((row,i)=><div className="desk-row flex items-center" key={i}><span>{row.type}</span><small>{row.cpu.toFixed(1)+'% CPU'}</small><strong>{row.workingMiB+' MiB'}</strong></div>)}
    </section>
  </section>;
}
