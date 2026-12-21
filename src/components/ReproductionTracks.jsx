import {useEffect, useMemo, useRef, useState} from 'react';
import {ChevronLeft, ChevronRight, Pause, Play} from 'lucide-react';
import {formatDateTime,tr,useLocale} from '../shared/i18n.js';
import {alignTrace,sessionClock,traceRangeAt,replayPosition} from '../shared/playbackTracks.js';
import ChoiceMenu from './ChoiceMenu.jsx';

const seconds=ms=>(ms/1000).toFixed(2)+' s';
const settled=session=>['completed','partial','interrupted'].includes(session.status)&&!session.unsaved;
const pause=()=>new Promise(resolve=>setTimeout(resolve,12));

function usePlaybackIndex(session,video,worker,clock){
  const [view,setView]=useState({tracks:[],position:0});
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let current=true;
    const instance=new Worker(new URL('./playback.worker.js',import.meta.url),{type:'module'});
    worker.current=instance;
    instance.postMessage({clock});
    instance.onmessage=({data})=>setView(data);
    instance.onerror=()=>setView(previous=>({...previous,failed:true}));
    async function load(){
      for(const file of session.files){
        if(!file.name.endsWith('.jsonl'))continue;
        let offset=0;
        try{
          if(!file.bytes)instance.postMessage({file,complete:true});
          while(current&&offset<file.bytes){
            const part=await window.electronAPI.reproductionRead({id:session.id,name:file.name,playbackOffset:offset});
            if(!current)return;
            if(!part?.ok||!part.bytes?.byteLength)throw Error();
            offset+=part.bytes.byteLength;
            instance.postMessage({file,complete:offset===file.bytes,bytes:part.bytes},[part.bytes.buffer]);
          }
        }catch{if(current)instance.postMessage({file,complete:true});}
      }
      if(current)setLoading(false);
    }
    void load();
    return ()=>{current=false;instance.terminate();};
  },[session,worker,clock]);
  useEffect(()=>{
    const screen=video.current;
    if(!screen||clock.videoAnchor===null)return;
    let request,last=-Infinity;
    const seek=mediaTime=>{
      worker.current.postMessage({position:Math.round(mediaTime*1000+clock.videoAnchor)});
    };
    const exact=()=>seek(screen.currentTime);
    const frame=(now,info)=>{
      if(now-last>=100){seek(info.mediaTime);last=now;}
      request=screen.requestVideoFrameCallback(frame);
    };
    if(screen.requestVideoFrameCallback)request=screen.requestVideoFrameCallback(frame);
    else screen.addEventListener('timeupdate',exact);
    screen.addEventListener('seeked',exact);
    screen.addEventListener('pause',exact);
    exact();
    return ()=>{
      if(request!==undefined)screen.cancelVideoFrameCallback(request);
      screen.removeEventListener('timeupdate',exact);
      screen.removeEventListener('seeked',exact);
      screen.removeEventListener('pause',exact);
    };
  },[clock,video,worker]);
  return {view,loading};
}

async function trace(action,args={}){
  const result=await window.electronAPI.perfTrace({action,...args});
  if(!result?.ok)throw Error();
  return result.result;
}
function TraceLink({session,position,worker,uncertain,theme,traceFocus,onTrace,seek,ready}){
  const [list,setList]=useState([]),[chosen,choose]=useState('');
  const [loaded,setLoaded]=useState(null),[manual,calibrate]=useState(null);
  const [anchor,select]=useState('0'),[status,setStatus]=useState(null);
  const [start,pin]=useState(null);
  const jumped=useRef(null);
  const report=chosen===loaded?.id?loaded:null;
  const calibration=useMemo(()=>{
    const value=alignTrace(report,session,manual);
    return uncertain&&!value?.manual?null:value;
  },[report,session,manual,uncertain]);
  const requested=traceFocus?.sessionId===session.id?traceFocus.traceId:session.traceId;
  const range=traceRangeAt(report,session,calibration,start??position,position);
  const jump=replayPosition(report,session,calibration,traceFocus);
  useEffect(()=>{
    if(!ready||jump===undefined||jumped.current===traceFocus)return;
    jumped.current=traceFocus;
    seek(jump);
  },[seek,jump,ready,traceFocus]);
  useEffect(()=>{
    let current=true;
    trace('list').then(rows=>{
      if(!current)return;
      const valid=rows.filter(item=>item.bytes&&item.digest&&(item.deviceId===session.deviceId||item.source==='import'));
      setList(valid);
      const matches=valid.filter(item=>item.correlation&&item.startedAt<=session.endedAt&&item.startedAt+item.seconds*1000>=session.startedAt);
      if(requested&&valid.some(item=>item.id===requested))choose(requested);
      else if(!requested&&matches.length===1)choose(matches[0].id);
      else if(requested)setStatus({failed:true});
    }).catch(()=>{if(current)setStatus({failed:true});});
    return ()=>{current=false;};
  },[session,requested]);
  useEffect(()=>{
    let current=true;
    if(chosen)trace('detail',{id:chosen}).then(value=>{
      if(current&&value?.id===chosen)setLoaded(value);
    }).catch(()=>{if(current)setStatus({failed:true});});
    return ()=>{current=false;};
  },[chosen]);
  useEffect(()=>{
    let current=true;
    worker.current?.postMessage({clear:true});
    if(!calibration||!report)return;
    const {summary,id,digest}=report;
    const publish=(events,partial)=>worker.current.postMessage({trace:events,offset:calibration.offset,partial});
    async function load(){
      publish(summary.events,summary.clipped);
      let count=0,page=1;
      try{
        do{
          await pause();
          if(!current)return;
          const next=await trace('anomalies',{id,page});
          if(!current)return;
          if(next.id!==id||next.digest!==digest||next.page!==page||!Array.isArray(next.events)||
            (next.total>count&&!next.events.length))throw Error();
          count+=next.events.length;
          publish(next.events,false);
          setStatus({count,total:next.total,limited:summary.limited});
          if(count>=next.total)break;
          page++;
        }while(current);
      }catch{if(current){setStatus({failed:true});publish([],true);}}
    }
    void load();
    return ()=>{current=false;};
  },[worker,calibration,report]);
  const events=report?.summary?.events||[];
  return <div className="space-y-2 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <ChoiceMenu aria-label={tr('关联 Perfetto')} value={chosen} className="max-w-full" onChange={e=>{
        setLoaded(null);calibrate(null);pin(null);select('0');setStatus(null);choose(e.target.value);
      }}>
        <option value="">{tr('关联 Perfetto')}</option>
        {list.map(item=><option value={item.id} key={item.id}>{formatDateTime(item.startedAt)} · {item.fileName||item.deviceId} · {item.scene}</option>)}
      </ChoiceMenu>
      {calibration&&<span className={theme.textMuted}>{calibration.manual?tr('手动锚点 · 误差未知'):
        tr('设备时钟校准误差约 ±{0} ms',{0:calibration.uncertainty})}</span>}
      {calibration&&status?.total!=null&&<span>{tr('已载入异常 {0}/{1}',{0:status.count,1:status.total})}</span>}
      {calibration&&onTrace&&<>
        <button className={'rounded px-2 py-1.5 disabled:opacity-50 '+theme.button.secondary}
          disabled={!range&&start===null} onClick={()=>pin(start===null?position:null)}>
          {start===null?tr('标记选区起点'):tr('取消起点')+' · '+seconds(start)}</button>
        <button className={'rounded px-2 py-1.5 disabled:opacity-50 '+theme.button.primary}
          disabled={!range} onClick={()=>range&&onTrace(range)}>{tr('定位 Perfetto')}</button>
        <span className={theme.textMuted}>{range?[range.startMs,range.endMs].map(ms=>ms.toFixed(1)).join(' – ')+' ms':
          tr('当前位置超出跟踪范围或存在采集缺口。')}</span>
      </>}
    </div>
    {!list.length&&!status?.failed&&<span className={theme.textMuted}>{tr('没有可关联的追踪。可在 Perfetto 页导入后重开。')}</span>}
    {status?.failed&&<p className="text-amber-500">{tr('追踪索引未完整载入，请在 Perfetto 页检查原始记录。')}</p>}
    {!!report&&(!events.length||report.summary.clock!=='device-boot')&&<p className="text-amber-500">{tr('追踪缺少事件或时钟未知，无法安全对齐。')}</p>}
    {!!events.length&&report.summary.clock==='device-boot'&&<>
      {!calibration&&<p className={theme.textMuted}>{tr('没有可靠的自动校时。请将录像停在已知事件，选择对应追踪事件作为锚点。')}</p>}
      {(!calibration||calibration.manual)&&<div className="flex flex-wrap gap-2 items-center">
        <ChoiceMenu aria-label={tr('追踪锚点')} className="max-w-full" value={anchor} onChange={e=>select(e.target.value)}>
          {events.map((item,i)=><option key={i} value={i}>{item.kind} · {seconds(item.startMs-report.summary.startMs)} · {item.durationMs} ms</option>)}
        </ChoiceMenu>
        <button className={'rounded-lg px-2 py-1.5 '+theme.button.secondary} onClick={()=>{
          pin(null);calibrate({offset:position-events[Number(anchor)].startMs,digest:report.digest});
          setStatus(null);
        }}>{tr('与当前位置对齐')}</button>
      </div>}
      {calibration&&<p className={theme.textMuted}>{tr('显示摘要事件和已载入的异常。空白不代表没有事件；时间重合不能证明因果。')}</p>}
    </>}
  </div>;
}

function Tracks({session,video,duration,theme,onSeek,traceFocus,onTrace}){
  useLocale();
  const clock=useMemo(()=>sessionClock(session),[session]);
  const worker=useRef(null),cursor=useRef(0);
  const {view,loading}=usePlaybackIndex(session,video,worker,clock);
  const [running,play]=useState(false);
  const hasVideo=duration>0&&clock.videoAnchor!==null;
  const min=hasVideo?clock.videoAnchor:0,max=hasVideo?clock.videoAnchor+duration*1000:clock.length;
  const send=ms=>{
    const position=Math.min(max,Math.max(min,ms));
    worker.current.postMessage({position});
    if(hasVideo)onSeek((position-clock.videoAnchor)/1000);
  };
  useEffect(()=>{cursor.current=view.position;},[view.position]);
  useEffect(()=>{
    if(!running||hasVideo)return;
    const start=performance.now(),base=cursor.current>=max?0:cursor.current;
    const timer=setInterval(()=>{
      const position=Math.min(max,base+performance.now()-start);
      worker.current.postMessage({position});
      if(position>=max)play(false);
    },100);
    return ()=>clearInterval(timer);
  },[running,max,hasVideo]);
  const unsynced=session.files.some(file=>file.name==='device.log')&&!session.files.some(file=>file.name==='device-timeline.jsonl');
  return <section className={'space-y-3 rounded-xl border p-3 '+theme.card} aria-label={tr('同步回放')}>
    <div className="flex flex-wrap items-center gap-2">
      <h4 className="text-sm font-semibold">{tr('同步回放')}</h4>
      {!hasVideo&&<button className={'rounded p-1 '+theme.button.secondary} onClick={()=>play(!running)} aria-label={running?tr('暂停'):tr('播放')}>
        {running?<Pause size={14}/>:<Play size={14}/>}</button>}
      <input type="range" min={min} max={max} value={Math.min(max,Math.max(min,view.position))} aria-label={tr('回放位置')} step={1}
        className="min-w-24 flex-1 accent-emerald-500" onChange={e=>{play(false);send(Number(e.target.value));}}/>
      <time className="text-xs tabular-nums">{seconds(view.position)}</time>
    </div>
    {unsynced&&<p className="text-xs text-amber-500">{tr('此文件没有可校准的本机时间，请查看原文件。')}</p>}
    {(view.uncertain||view.failed||clock.uncertain)&&<p className="text-xs text-amber-500">{tr('部分时钟或证据无法核对，已暂停自动校时。')}</p>}
    {loading&&<span role="status" className="text-xs">{tr('正在读取附近证据…')}</span>}
    {view.tracks.map(item=><div key={item.name} className={'flex flex-wrap items-center gap-2 rounded-lg px-2 py-1.5 text-xs '+theme.input}>
      <strong className="max-w-44 truncate" title={item.label}>{item.label}</strong>
      <div className="min-w-36 flex-1">
        {item.current?<div className="truncate" title={item.current.text+(item.current.previewShortened?'…':'')}>
          <span className="mr-2 tabular-nums text-emerald-500">{seconds(item.current.ms)}</span>{item.current.text}
          {item.current.previewShortened&&'…'}</div>:
          <span className={theme.textMuted}>{tr('当前时段无可对齐样本')}</span>}
      </div>
      {!!item.current?.collapsed&&<span className={theme.textMuted}>+{item.current.collapsed}</span>}
      {item.partial?<span className="text-amber-500">{tr('内容不完整')}</span>:
        item.current?.previewShortened&&<span className={theme.textMuted}>{tr('摘要')}</span>}
      {[[item.previous,tr('上一条')],[item.next,tr('下一条')]].map(([ms,label],index)=><button key={label} aria-label={label} title={label}
        className="rounded p-1 disabled:opacity-30" disabled={!Number.isFinite(ms)||ms<min||ms>max} onClick={()=>{play(false);send(ms);}}>
        {index?<ChevronRight size={14}/>:<ChevronLeft size={14}/>}</button>)}
    </div>)}
    <TraceLink session={session} position={view.position} worker={worker} theme={theme} uncertain={view.uncertain||view.failed}
      traceFocus={traceFocus} onTrace={onTrace} seek={send} ready={!loading&&(!video.current||hasVideo)}/>
  </section>;
}
export default function ReproductionTracks(props){
  if(!settled(props.session))return null;
  return <Tracks {...props}/>;
}
