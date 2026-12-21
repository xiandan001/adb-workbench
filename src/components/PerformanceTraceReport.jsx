import { createElement, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChartNoAxesColumn, ChevronRight, CircleAlert, Clock3, HardDrive, Layers, ListFilter, Timer, Waves } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { TraceAnomalyPages } from './TraceAnomalyPages.jsx';
import { useAnomalyPage } from './useAnomalyPage.js';
import { traceBar, traceHighlight, traceLayout, traceReason, traceRuleNote, traceSize, traceTime } from '../shared/performanceTraceView.js';

const labels=()=>({launch:tr('应用启动'),boot:tr('启动阶段'),frame:tr('帧耗时'),drop:tr('掉帧'),memory:tr('内存趋势'),
  'main-wait':tr('主线程等待'),'cpu-delay':tr('CPU 调度等待'),io:tr('磁盘 I/O'),slice:tr('耗时区间')});
function valueOf(event) {
  if(event.kind==='memory')return (event.deltaKiB>0?'+':'')+traceSize(event.deltaKiB*1024);
  if(event.kind==='io'&&Number.isSafeInteger(event.count))return tr('{0} 次请求',{0:event.count});
  return traceTime(event.durationMs);
}
const isFocus=(row,focus)=>row.kind===focus?.kind&&row.offset===focus.offset&&row.startMs===focus.startMs;

function SummaryStats({report,locale,layout}) {
  const {summary,scene,bytes}=report;
  const peak=traceHighlight(summary.events,scene);
  const peakAlert=peak&&layout.rows.some(({event,reason})=>reason&&(
    peak.type==='memory'?event.deltaKiB===peak.value:
      event.kind!=='memory'&&event.durationMs===peak.value&&(peak.type!=='frame'||['frame','drop'].includes(event.kind))));
  const values=[
    [Layers,tr('已识别事件'),summary.eventCount.toLocaleString(locale)],
    [Clock3,tr('数据跨度'),traceTime(layout.span)],
    [Timer,peak?.type==='memory'?tr('最大内存变化'):peak?.type==='frame'?tr('最长帧耗时'):tr('最长耗时'),
      peak?.type==='memory'?traceSize(peak.value*1024):traceTime(peak?.value),peakAlert],
    [HardDrive,tr('文件大小'),traceSize(bytes)]
  ];
  return <dl className="trace-stats">
    {values.map(([Icon,label,value,alert])=><div key={label} data-anomaly={alert||undefined}>
      <dt>{createElement(Icon,{size:14,'aria-hidden':true})}{label}</dt><dd>{value}</dd>
    </div>)}
  </dl>;
}

function Timeline({layout,map,filter,onFilter,onOpen,disabled,counts}) {
  return <div className="trace-timeline">
    <div className="trace-section-head">
      <h4><Waves size={16}/>{tr('事件时间线')}</h4>
      {layout.total>0&&<span className="trace-badge trace-alert-count">
        {tr('异常事件')} · {layout.totalLabel}
      </span>}
      <span className="trace-muted">{tr('按指标筛选，点击事件查看上下文。')}</span>
    </div>
    {layout.sampled&&<p className="trace-muted">{tr('仅统计当前摘要中的异常。')}</p>}
    <div className="trace-axis">
      <button type="button" className="trace-reset" disabled={!filter} onClick={()=>onFilter('')}>{tr('全部指标')}</button>
      <div>{(layout.span?[0,.25,.5,.75,1]:[0]).map(t=><span key={t}>{traceTime(layout.span*t)}</span>)}</div>
    </div>
    {[...layout.lanes].map(([kind,items])=><div className="trace-lane" data-kind={kind} key={kind}
      data-dimmed={!!filter&&filter!==kind} data-has-anomaly={items.some(item=>item.reason)}>
      <button type="button" data-trace-filter={kind} aria-pressed={kind===filter}
        onClick={()=>onFilter(filter===kind?'':kind)}>
        <i/><b>{map[kind]}</b><span>{counts?(counts[kind]||0).toLocaleString():items.length}</span>
      </button>
      <div className="trace-track">
        {items.map(({event,index,reason})=>{
          const hint=[map[kind],traceTime(event.startMs-layout.first),valueOf(event),event.thread,reason].filter(Boolean).join(' · ');
          const bar=traceBar(event,layout);
          return <button type="button" key={index} tabIndex={-1} style={{...bar,left:'min('+bar.left+', 100% - 5px)'}} data-anomaly={!!reason}
            title={hint} aria-label={hint} disabled={disabled} onClick={()=>onOpen(index)}/>;
        })}
      </div>
    </div>)}
    {layout.total>layout.shown&&<p className="trace-muted trace-timeline-note">
      {tr('仅展示重点事件，全部异常可在列表中分页查看。')}
    </p>}
  </div>;
}

function Reason({text}) {
  return text&&<span className="trace-reason">
    <CircleAlert size={13} aria-hidden="true"/><strong>{tr('异常原因')}</strong>{text}
  </span>;
}

function EventList({isDark,items,layout,selection,map,disabled,onOpen,onBack,filter,onReset,all,onMode,pageData,page,onPage}) {
  const focus=selection?.focus;
  const focusReason=focus&&traceReason(items.find(({event})=>isFocus(event,focus))?.event||focus);
  const paged=all&&!focus;
  const visible=paged?(pageData.items||[]):items;
  const table=useRef(null);
  const restore=useRef(null);
  useLayoutEffect(()=>{
    if(focus||!table.current||!restore.current)return;
    const {scrollTop,index}=restore.current;
    restore.current=null;
    table.current.scrollTop=scrollTop;
    const target=table.current.querySelector('[data-anomaly-index="'+index+'"]');
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'nearest'});
  },[focus]);
  const open=index=>{
    if(!paged)return onOpen(index);
    restore.current={index,scrollTop:table.current.scrollTop};
    onOpen(index,filter);
  };
  return <section className="trace-events">
    <div className="trace-section-head">
      {focus?<><h4><ChartNoAxesColumn size={16}/>{tr('已选区间')+' · ±100 ms'}</h4>
        <button type="button" data-trace-back className="trace-link" onClick={onBack}>
          <ArrowLeft size={14}/>{all?tr('返回异常列表'):tr('返回摘要')}</button></>:<>
        <div className="trace-modes workbench-tabs" data-dark={isDark} role="group" aria-label={tr('事件明细')}>
          <button type="button" data-trace-summary aria-pressed={!all} onClick={()=>onMode(false)}>
            <ChartNoAxesColumn size={15}/>{tr('重点事件')}</button>
          <button type="button" data-trace-all aria-pressed={all} onClick={()=>onMode(true)}
            disabled={!all&&(!layout.total||layout.sampled)} title={!layout.total?tr('暂无异常事件'):undefined}>
            <CircleAlert size={15}/>{tr('全部异常')}<b>{layout.totalLabel}</b>
          </button>
        </div>
        {filter&&<button type="button" className="trace-link" onClick={onReset}>
          <ListFilter size={13}/>{map[filter]} · {tr('全部指标')}</button>}
      </>}
      {!paged&&<span className="trace-muted">{tr('当前显示 {0} 个重点事件',{0:visible.length})}</span>}
    </div>
    {paged&&<TraceAnomalyPages data={pageData} page={page} onPage={onPage} disabled={disabled}/>}
    {focus&&<div className="trace-focus" data-kind={focus.kind} data-anomaly={!!focusReason}>
      <strong><i/>{map[focus.kind]} · {valueOf(focus)}</strong>
      <span>{focus.label || focus.thread || 'PID '+focus.pid}</span>
      <span>{focus.startMs} – {focus.endMs} ms</span>
      <span>{tr('文件偏移')} · {focus.offset} B</span>
      <Reason text={focusReason}/>
    </div>}
    {visible.length>0&&<div ref={table} className="trace-table" key={focus?'context':filter+':'+(paged?page:0)}>
      <div className="trace-line trace-column-titles">
        <span>{tr('指标')}</span><span>{tr('相对起点')}</span><span>{tr('耗时 / 变化')}</span>
        <span>{tr('关联线程')}</span><span>{tr('文件偏移')}</span><span/>
      </div>
      {visible.map(({event,index,reason})=>{
        const Row=focus?'div':'button';
        const thread=[event.pid,event.thread].filter(Boolean).join(' · ');
        const timing=event.startMs+' – '+event.endMs+' ms';
        const action=focus?{}:{type:'button',[paged?'data-anomaly-index':'data-trace-event']:index,disabled,onClick:()=>open(index)};
        return <Row key={index} {...action} className="trace-line trace-row" data-kind={event.kind} data-focus={isFocus(event,focus)}
          data-anomaly={!!reason} title={[map[event.kind],event.label,timing,thread,event.offset+' B',reason,!focus&&tr('查看前后 100 毫秒')].filter(Boolean).join(' · ')}>
          <span className="trace-kind"><i/>{map[event.kind]}</span>
          <span>{traceTime(event.startMs-layout.first)}</span>
          <span className="trace-value">{valueOf(event)}</span>
          <span className="trace-thread">{event.label&&<b>{event.label} · </b>}{thread||'—'}</span>
          <span>{event.offset} B</span>
          {focus?null:<ChevronRight size={14} aria-hidden="true"/>}
          <Reason text={reason}/>
        </Row>;
      })}
    </div>}
  </section>;
}

export default function PerformanceTraceReport({isDark,report,selection,onOpen,onBack,disabled,request}) {
  const locale=useLocale();
  const [filter,setFilter]=useState('');
  const [all,setAll]=useState(false);
  const [page,setPage]=useState(1);
  const chooseFilter=kind=>{setFilter(kind);setPage(1);};
  const {summary}=report;
  const unverified=selection?.unverified??summary.unverified;
  const layout=useMemo(()=>traceLayout(summary,selection,locale),[summary,selection,locale]);
  const map=labels();
  const selected=!selection&&layout.lanes.has(filter)?filter:'';
  const items=layout.lanes.get(selected)||layout.rows;
  const pageData=useAnomalyPage(report,request,all,filter,page);
  return <>
    {!selection&&<SummaryStats report={report} layout={layout} locale={locale}/>}
    {!!unverified.length&&<div className="trace-caution">
      {unverified.map(kind=>map[kind]).join(' · ')}：{tr('此项没有足够的事件，不能据此判断是否正常。')}
    </div>}
    <div className="trace-inspector" data-detail={!!selection}>
    {!selection&&layout.rows.length>0&&<Timeline layout={layout} map={map} filter={selected}
      counts={all&&summary.anomalyCounts} onFilter={chooseFilter} onOpen={onOpen} disabled={disabled}/>}
    {items.length>0&&<EventList isDark={isDark} items={items} layout={layout} map={map} selection={selection} onOpen={onOpen}
      all={all} onMode={setAll} pageData={pageData} page={page} onPage={setPage}
      onBack={onBack} disabled={disabled} filter={selected} onReset={()=>chooseFilter('')}/>}
    </div>
    <details className="trace-notes">
      <summary>{tr('数据说明')}</summary>
      <p>{tr('红色表示跟踪记录了掉帧、迟到、卡顿，或指标达到本地排查阈值，不代表已确定故障原因。')}</p>
      <p>{traceRuleNote()}</p>
      <p>{summary.clock==='device-boot'?tr('设备启动时钟，单位 ms。'):tr('时间域不明。')}
        {tr('时间以首个可读采样点为起点。')}{tr('未与主机校时，仅供关联，不能证明因果。')}</p>
      {summary.limited&&<p>{tr('仅展示重点事件，全部异常可在列表中分页查看。')}</p>}
    </details>
  </>;
}
