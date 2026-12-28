import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowRight, Clock, Crosshair, Loader2, X } from 'lucide-react';
import { getLocale, tr, useLocale } from '../shared/i18n.js';
import { logClockLabel } from '../shared/logTimeLabels.js';
import { buildIncidentTimeline, incidentWindowRows, mediaPosition, metricPath, metricSamples } from '../shared/logIncidentTimeline.js';
import SelectMenu from './SelectMenu.jsx';

const clock=ms=>new Date(ms).toLocaleTimeString(getLocale(),{hour12:false});
const nearest=(samples,at)=>samples.reduce((prior,row)=>!prior||Math.abs(at-row.at)<Math.abs(at-prior.at)?row:prior,null);
const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
const percent=(data,time)=>100*clamp((time-data.start)/Math.max(1,data.end-data.start),0,1)+'%';
const format=value=>Number.isFinite(value)?Number(value.toFixed(1)):'—';

export default function LogIncidentTimeline(props) {
  useLocale();
  const [open,setOpen]=useState(false);
  if (!props.entries.length) return null;
  return <section className="li-timeline wb-compact">
    <button type="button" className="li-expand" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <Activity size={14}/>{tr('联合时间轴')}
      <span>{open?tr('收起'):tr('查看异常、性能和录屏')}</span>
    </button>
    {open && <Expanded {...props}/>}
  </section>;
}

function Expanded({filtered,deviceId,sourceIdentity,source,importState,isDark,onAnalyze,onLocate,busy,events}) {
  const [selection,select]=useState(null), [pin,setPin]=useState(null);
  const rows=useBatchedEntries(filtered);
  const live=useMemo(()=>buildIncidentTimeline(rows,source),[rows,source]);
  const data=selection?.data || live;
  const samples=useMetrics(source==='realtime' ? deviceId : '');
  const scoped=useMemo(()=>data.absolute ? samples.filter(s=>s.at>=data.start && s.at<=data.end) : [],[samples,data]);
  const drag=useRef(null);
  function point(ev,view) {
    const rect=ev.currentTarget.getBoundingClientRect();
    return Math.round(view.start+clamp((ev.clientX-rect.left)/Math.max(1,rect.width),0,1)*(view.end-view.start));
  }
  function begin(ev) {
    if(ev.button!==0 || ev.target.closest('button'))return;
    ev.currentTarget.setPointerCapture(ev.pointerId);
    const at=point(ev,data);
    drag.current={data,at,x:ev.clientX};
    setPin(at);
    select({data,from:at,to:at});
  }
  function move(ev){
    const info=drag.current;
    if(!info)return;
    const at=point(ev,info.data);
    select({data:info.data,from:info.at,to:at});
  }
  function finish(ev) {
    const info=drag.current;
    drag.current=null;
    if(!info)return;
    const at=point(ev,info.data);
    setPin(at);
    if(Math.abs(ev.clientX-info.x)<4){
      select(null);
      const entry=info.data.nearest(at);
      if(entry)onLocate(entry);
    } else {
      select({data:info.data,from:Math.min(at,info.at),to:Math.max(at,info.at),done:true});
    }
  }
  function focus(time,entry) {
    setPin(time); select(null);
    const row=entry||data.nearest(time);
    if(row)onLocate(row);
  }
  const cursor=pin==null ? data.end : clamp(pin,data.start,data.end);
  const chosen=useMemo(()=>selection?.done?incidentWindowRows(data,selection.from,selection.to):[],[data,selection]);
  const localErrors=data.errors.reduce((n,row)=>n+row.count,0);
  if (!data.entries.length || data.start===data.end) return <p className="li-muted">{tr('时间样本不足，无法对齐。')}</p>;
  const left=selection&&Math.min(selection.from,selection.to),right=selection&&Math.max(selection.from,selection.to);
  return <div className="li-track">
    <div className="li-split">
      <span className="li-muted">{logClockLabel(data.basis)} · {tr('异常 {0} 条',{0:localErrors})} · {tr('拖动框选，单击定位')}</span>
      {!scoped.length && <small>{tr('没有同时段性能样本，未自动启动监控。')}</small>}
      {data.omitted>0 && <small>{tr('{0} 条日志时钟不明或不一致，未参与对齐。',{0:data.omitted})}</small>}
    </div>
    <div className="li-matrix" onPointerDown={begin} onPointerMove={move} onPointerUp={finish}
      onPointerCancel={()=>{drag.current=null;select(null);}}>
      <MetricTracks samples={scoped} data={data} cursor={cursor}/>
      <div className="li-metric">
        <span>{tr('异常与标记')}</span>
        <div className="li-rail">
          {data.errors.map(row=><button key={row.entry.id} type="button" className="li-dot"
            title={clock(row.at)+' × '+row.count} aria-label={tr('定位异常 {0}',{0:clock(row.at)})}
            onClick={()=>focus(row.at,row.entry)} style={{left:percent(data,row.at)}}/>)}
          {events.filter(event=>event.at>=data.start&&event.at<=data.end).map(event=><button key={event.id} type="button"
            aria-label={tr('复现事件 · {0}',{0:clock(event.at)})} className="li-dot li-pin" onClick={()=>focus(event.at)} style={{left:percent(data,event.at)}}/>)}
        </div>
      </div>
      <div className="li-over">
        <i style={{left:percent(data,cursor)}}/>
        {selection && <div style={{left:percent(data,left),width:100*(right-left)/(data.end-data.start)+'%'}}/>}
      </div>
    </div>
    <div className="li-times">
      <time>{clock(data.start)}</time>
      <input type="range" aria-label={tr('日志时间点')} min={data.start} max={data.end} value={cursor}
        onChange={e=>setPin(Number(e.target.value))} onKeyDown={e=>{if(e.key==='Enter')focus(cursor);}}/>
      <time>{clock(data.end)}</time>
    </div>
    <div className="wb-actions">
      <button type="button" className="wb-btn" onClick={()=>focus(cursor)}><Crosshair size={14}/>{clock(cursor)}</button>
      {selection?.done && <>
        <span>{clock(left)} <ArrowRight size={11} className="inline"/> {clock(right)}</span>
        <button type="button" className="wb-btn" disabled={!chosen.length || busy} onClick={()=>onAnalyze(chosen)}>
          {tr('分析所选 {0} 条',{0:chosen.length})}</button>
      </>}
      {(pin!=null||selection) && <button className="wb-btn wb-ghost" type="button" onClick={()=>{setPin(null);select(null);}}>{tr('清除选区')}</button>}
    </div>
    <MediaRows {...{data,at:cursor,sourceIdentity,source,deviceId,importState,isDark}}/>
  </div>;
}

function useBatchedEntries(rows) {
  const [snapshot,update]=useState(rows),recent=useRef(rows);
  useLayoutEffect(()=>{recent.current=rows;},[rows]);
  useEffect(()=>{
    const timer=setInterval(()=>{ if (!document.hidden) update(recent.current); },800);
    return ()=>clearInterval(timer);
  },[]);
  return snapshot;
}

function useMetrics(id) {
  const [samples,set]=useState([]);
  useEffect(()=>{
    if (!id) return;
    let active=true, invalid=false;
    const off=window.electronAPI?.onPerformanceUpdate?.(event=>{
      if(!active || event.deviceId!==id)return;
      if (event.historyInvalidated) {invalid=true;set([]);return;}
      if(!event.snapshot)return;
      const sample=metricSamples([event.snapshot],id)[0];
      if(sample)set(old=>[...old.filter(value=>value.at!==sample.at),sample].slice(-720));
    });
    void window.electronAPI?.perfHistory?.({deviceId:id}).then(value=>{
      if(active && !invalid && value?.ok) {
        const history=metricSamples(value.history,id);
        set(old=>[...history.filter(row=>!old.some(v=>v.at===row.at)),...old].slice(-720));
      }
    }).catch(()=>{});
    return ()=>{active=false;off?.();};
  },[id]);
  return samples;
}

function MetricTracks({samples,data,cursor}) {
  const focused=nearest(samples,cursor);
  const valid=focused && Math.abs(focused.at-cursor)<=10000;
  const metrics=useMemo(()=>[
    ['cpu','CPU %','#14b88a',100],['memory',tr('内存')+' %','#3aa5ef',100],
    ['fps','FPS','#ad86f5',Math.max(60,...samples.map(v=>v.fps||0))],['temperature','°C','#e8a331',100],
  ].map(([key,title,color,max])=>({key,title,color,path:metricPath(samples,key,data.start,data.end,max)})),[samples,data]);
  if (!samples.length) return null;
  return <>
    {metrics.map(({key,title,color,path})=><div className="li-metric" key={key}>
      <span>{title} <b>{valid ? format(focused[key]) : '—'}</b></span>
      <svg viewBox="0 0 1000 32" preserveAspectRatio="none" aria-hidden="true">
        <path d={path} stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" fill="none"/>
      </svg>
    </div>)}
  </>;
}

function MediaRows({data,at,sourceIdentity,source,deviceId,importState,isDark}) {
  const [message,warn]=useState(''), [busy,pending]=useState(false);
  const [choice,pick]=useState(''), [manual,align]=useState(null), [clip,show]=useState(null);
  const [local,update]=useState([]);
  const alive=useRef(true),video=useRef(null);
  const files=source==='file' ? importState?.files?.filter(file=>['video','trace'].includes(file.kind)) || [] : local;
  const file=files.find(row=>row.id===choice)||files[0];
  const position=file ? mediaPosition(file,at,data,manual?.id===file.id?manual.zero:null) : null;
  const realtime=source==='realtime' && !!deviceId;
  useEffect(()=>{
    alive.current=true;
    let ticket=0;
    function refresh() {
      if(!realtime)return;
      const check=++ticket;
      void window.electronAPI?.deviceMediaList?.({deviceId}).then(r=>{
        if(!alive.current || check!==ticket || !r?.success)return;
        update(r.items.filter(v=>v.type==='video' && v.deviceId===deviceId && v.available && Number.isFinite(v.createdAt))
          .map(v=>({id:v.id,kind:'video',name:clock(v.createdAt),saved:true,firstTs:v.createdAt,clockBasis:'explicit-offset',durationMs:v.durationMs})));
      }).catch(()=>{});
    }
    refresh();
    const off=realtime && window.electronAPI?.onDeviceMediaChanged?.(event=>{if(event?.deviceId===deviceId)refresh();});
    return ()=>{alive.current=false;ticket++;if(off)off();};
  },[deviceId,realtime]);
  async function open(trace=false) {
    if(busy)return;
    pending(true);warn('');
    try {
      if(trace){
        const result=await window.electronAPI.logIncidentOpenTrace({deviceId,sourceIdentity,at:Math.round(at)});
        if(alive.current)warn(result?.ok?tr('已定位追踪，校时误差约 ±{0} ms。',{0:Math.round(result.uncertainty)}):tr('没有同设备、同时段且可校时的追踪。'));
        return;
      }
      if(!file || position==null || (file.durationMs && position>file.durationMs))return;
      if (file.saved) {
        const answer=await window.electronAPI.deviceMediaAction({id:file.id,action:'open'});
        if (!answer?.success) throw Error();
        if(alive.current)warn(tr('已打开录屏，请定位到约 {0} 秒。',{0:format(position/1000)}));
        return;
      }
      const answer=await window.electronAPI.logSourcesMedia({id:file.id,requestId:importState.requestId,offsetMs:position});
      if (!alive.current)return;
      if(!answer?.ok)throw Error();
      if(file.kind==='video' && answer.url?.startsWith('veylo-log-media://play/')) {
        show({id:file.id,url:answer.url});
      } else if(file.kind==='trace' && answer.positioned) warn(tr('已请求定位追踪，请在 Perfetto 核对。'));
      else throw Error();
    } catch { if(alive.current)warn(tr('关联材料暂不可用，请重新选择。')); }
    finally { if(alive.current)pending(false); }
  }
  const seek=useCallback(()=>{
    const player=video.current;
    if(!player?.readyState || position==null || !Number.isFinite(player.duration)) return;
    if(position>player.duration*1000) {warn(tr('所选时间超出录屏范围。'));return;}
    player.pause();
    player.currentTime=position/1000;
  },[position]);
  useEffect(()=>{ if(clip)seek(); },[clip,seek]);
  if(!files.length&&!realtime)return null;
  return <div className="li-media">
    <div className="wb-actions">
      {realtime && <button type="button" disabled={busy} className="wb-btn" onClick={()=>open(true)}>{tr('定位 Perfetto')}</button>}
      {file && <>
        <SelectMenu compact ariaLabel={tr('关联材料')} className="li-media-choice" value={file.id}
          options={files.map(row=>({value:row.id,label:row.name}))} isDark={isDark}
          onChange={id=>{pick(id);show(null);warn('');}}/>
        {!file.saved && <button className="wb-btn" type="button" onClick={()=>{
          align({id:file.id,zero:Math.round(at)});warn(tr('已将所选时刻设为材料起点，请核对时间偏移。'));
        }}>{tr('此处设为起点')}</button>}
        <button type="button" className="wb-btn" disabled={busy || position==null || (Number.isFinite(file.durationMs) && position>file.durationMs)}
          onClick={()=>open(false)}>{file.kind==='trace' ? 'Perfetto' : tr('查看录屏')}{position!=null && ' · '+format(position/1000)+' s'}</button>
        {position==null && <small>{file.saved ? tr('所选时间超出录屏范围。') : tr('时钟未对齐，请先设置材料起点。')}</small>}
      </>}
      {busy && <Loader2 size={14} className="animate-spin"/>}
      {message && <small role="status">{message}</small>}
    </div>
    {clip && file?.id===clip.id && <div className="li-video">
      <video ref={video} controls muted playsInline src={clip.url} onLoadedMetadata={seek} onError={()=>warn(tr('关联材料暂不可用，请重新选择。'))}/>
      <button className="wb-icon-btn" type="button" aria-label={tr('关闭录屏')} onClick={()=>show(null)}><X/></button>
    </div>}
  </div>;
}
