import ProgressCard from './ProgressCard.jsx';
import {useEffect,useState,useRef} from 'react';
import {Activity,ChartNoAxesCombined,Flame,Layers,LayoutList,MessagesSquare,SquareTerminal,X} from 'lucide-react';
import {tr,useLocale} from '../shared/i18n.js';
import './WorkbenchTabs.css';
import {sectionNames,measurement} from '../shared/traceLabels.js';
import './TraceStudio.css';
import TraceReplayLink from './TraceReplayLink.jsx';
import TraceAssistant from './TraceAssistant.jsx';
import TraceCompare from './TraceCompare.jsx';
import TraceFlame from './TraceFlame.jsx';
import TraceSql from './TraceSql.jsx';
import TraceTimeline from './TraceTimeline.jsx';
import {Overview,Sections} from './TraceEvidence.jsx';

function useDeepReport(report){
  const [analysis,show]=useState(null),[error,fail]=useState('');
  const [progress,update]=useState(null),[generation,rerun]=useState(0);
  const {id,digest}=report;
  useEffect(()=>{
    if(!id||!digest)return;
    let live=true,timer;
    const call=action=>window.electronAPI.perfTrace({action,id});
    async function poll(){
      const state=await call('deepState').catch(()=>null);
      if(live){update(state?.result);timer=setTimeout(poll,500);}
    }
    timer=setTimeout(poll,240);
    call('deep').then(reply=>{
      if(!live)return;
      if(reply?.ok)show(reply.result);
      else fail(reply?.code||'engine');
    }).catch(()=>{if(live)fail('engine');}).finally(()=>{live=false;clearTimeout(timer);});
    return ()=>{live=false;clearTimeout(timer);};
  },[id,digest,generation]);
  return {analysis,error,progress,retry:()=>{update(null);fail('');rerun(i=>i+1);}};
}

const focusOf=item=>{
  if(!Number.isFinite(item?.startMs))return null;
  const {startMs,pid,tid}=item;
  return {startMs,endMs:item.endMs>startMs?item.endMs:startMs+.1,pid,tid,label:item.label,source:item.source};
};

function AnalysisProgress({progress,id}){
  const title=tr('本机深度分析');
  const stage=sectionNames()[progress?.stage]||'Perfetto';
  const percent=progress?.total>0?Math.round(100*progress.completed/progress.total):undefined;
  return <ProgressCard title={title} stage={stage} percent={percent} phase={progress?.stage==='loading'?'bytes':'analysis'}>
    <button type="button" className="wb-progress-action" onClick={()=>window.electronAPI.perfTrace({action:'cancelDeep',id})}>
      <X aria-hidden="true"/>{tr('取消')}
    </button>
  </ProgressCard>;
}

export default function TraceStudio({report,history,recordLabel,theme,isDark,panel,setPanel,children,legacyFocus}){
  useLocale();
  const {analysis,error,progress,retry}=useDeepReport(report);
  const [tab,choose]=useState(report.baselineId||panel.focus?.baselineId?'compare':'overview');
  const [section,setSection]=useState('frames');
  const [chat,setChat]=useState(false),[selection,select]=useState(null);
  const [timelineKey,recenter]=useState(0);
  const page=useRef(null);
  const initial=useRef(true);
  useEffect(()=>{
    if(initial.current){initial.current=false;return;}
    const anchor=page.current?.querySelector('.tp-tabs');
    if(!anchor)return;
    const parent=anchor.closest('main');
    if(parent&&Math.abs(anchor.getBoundingClientRect().top-parent.getBoundingClientRect().top)>30)
      anchor.scrollIntoView({block:'start'});
  },[tab,timelineKey,chat]);
  const incoming=panel.focus?.id===report.id?panel.focus:null;
  useEffect(()=>{
    if(!incoming)return;
    const point=focusOf(incoming);
    const frame=requestAnimationFrame(()=>{
      if(point){select(point);recenter(i=>i+1);choose('timeline');}
      else if(incoming.baselineId)choose('compare');
      setPanel(old=>({...old,focus:null}));
    });
    return ()=>cancelAnimationFrame(frame);
  },[incoming,setPanel]);
  function onFocus(item){
    select(focusOf(item));recenter(i=>i+1);choose('timeline');
  }
  const openSection=key=>{setSection(key);choose('sections');};
  const ask=item=>{select(focusOf(item));setChat(true);};
  const range=analysis?.range;
  const valid=range&&range.endMs>range.startMs&&Number.isFinite(range.startMs);
  const current=tab==='events'&&legacyFocus?focusOf(legacyFocus):selection;
  const tabs=[
    ['overview',tr('问题分析'),Activity],['timeline',tr('时间线'),Layers],['sections',tr('专项指标'),LayoutList],
    ['flame',tr('火焰图'),Flame],['compare',tr('对比分析'),ChartNoAxesCombined],
    ['sql','SQL',SquareTerminal],['events',tr('事件明细'),null],
  ];
  return <div className="tp-studio" ref={page}>
    <div className="tp-context">
      <strong>{report.packageName||report.fileName||report.model||tr('整机')}</strong>
      <small>{[report.model,report.appVersion,report.refreshHz&&report.refreshHz+' Hz',
        valid&&measurement('durationMs',range.endMs-range.startMs),
        report.bytes&&(report.bytes/1048576).toFixed(1)+' MiB'].filter(Boolean).join(' · ')}</small>
      <TraceReplayLink report={report} selection={current}/>
    </div>
    {!analysis&&report.digest&&(error?<div className="tp-status" role="status">
      <span>{error==='cancelled'?tr('已取消'):tr('深度分析不可用，可查看基础事件和原始跟踪。')}</span>
      <button onClick={retry}>{tr('重试')}</button>
    </div>:<AnalysisProgress progress={progress} id={report.id}/>)}
    {analysis&&<nav className="workbench-tabs tp-tabs" data-dark={isDark} aria-label={'Perfetto'}>
      {tabs.map(([key,label,Icon])=><button key={key} aria-pressed={tab===key}
        disabled={(!valid&&key==='timeline')||(!children&&key==='events')} onClick={()=>choose(key)}>
        {Icon&&<Icon/>}<span>{label}</span>
      </button>)}
      <button className="tp-chat-toggle" aria-pressed={chat} onClick={()=>setChat(!chat)}><MessagesSquare/>{tr('追踪助手')}</button>
    </nav>}
    {analysis&&current&&<div className="tp-focus">
      <strong>{current.label||tr('已选区间')}</strong>
      <small>{[measurement('durationMs',current.endMs-current.startMs),current.pid&&'PID '+current.pid,current.tid&&'TID '+current.tid].filter(Boolean).join(' · ')}</small>
      {tab!=='timeline'&&<button onClick={()=>onFocus(current)}>{tr('定位时间线')}</button>}
      <button onClick={()=>setChat(true)}>{tr('追问此处')}</button>
      {selection&&<button aria-label={tr('清除选区')} onClick={()=>select(null)}><X size={15}/></button>}
    </div>}
    {!analysis?(error||!report.digest||tab==='events'?children:children&&
      <button className="tp-quality" onClick={()=>choose('events')}>{tr('事件明细')}</button>
    ):<div className="tp-layout" data-chat={chat}>
      <div className="tp-body">
        {tab==='overview'&&<Overview {...{analysis,onFocus,ask,openSection}}/>}
        {tab==='timeline'&&valid&&<TraceTimeline isDark={isDark} key={timelineKey} initialMode={selection?.source==='thread_state'?'state':'slice'} {...{report,range,selection}} onFocus={item=>select(focusOf(item))}/>}
        {tab==='sections'&&<Sections isDark={isDark} {...{analysis,section,setSection,onFocus,ask}}/>}
        {tab==='flame'&&<TraceFlame analysis={analysis} isDark={isDark}/>}
        {tab==='compare'&&<TraceCompare {...{report,history,analysis,recordLabel,isDark,theme,onFocus}} initialBaselineId={report.baselineId||incoming?.baselineId}/>}
        {tab==='sql'&&<TraceSql {...{report,selection,onFocus}}/>}
        {tab==='events'&&children}
      </div>
      <div className="tp-chat" hidden={!chat}>
        <TraceAssistant active={chat} {...{report,analysis,onFocus,theme,isDark}} selection={current}/>
      </div>
    </div>}
  </div>;
}
