import {useEffectEvent,useEffect,useMemo,useRef,useState} from 'react';
import {ArrowLeftRight,History} from 'lucide-react';
import {tr,useLocale,formatNumber} from '../shared/i18n.js';
import {compareAnchors,compareHistory,compareLanes,compareTraces,traceMetrics} from '../shared/traceCompare.js';
import SelectMenu from './SelectMenu.jsx';
import './TraceCompare.css';

const metricNames=()=>({
  frames:tr('异常帧占比'),scheduling:tr('每秒主线程就绪等待'),binder:tr('主线程同步 Binder 峰值'),
  locks:tr('主线程锁等待峰值'),startup:tr('首帧耗时'),inputAck:tr('分发至确认 P95'),input:tr('触摸至显示峰值'),memory:tr('常驻内存净增')
});
const verdicts=()=>({
  conditions:tr('采集条件不同，仅供参考。'),unknown:tr('缺少设备、应用或采集信息，仅供参考。'),
  quality:tr('采集不完整或时长差异较大，仅供参考。'),incomplete:tr('双方可比数据不足，无法判断回归。'),
  regression:tr('疑似性能回归，建议在同条件下再次采集。'),stable:tr('可比指标未达到回归阈值。')
});
const fmt=n=>formatNumber(+n.toFixed(2));
const signed=n=>(n>0?'+':'')+fmt(n);
const version=item=>[item.appVersion,item.firmware].filter(Boolean).join(' · ');
const invoke=(action,id)=>window.electronAPI.perfTrace({action,id});

function CompareChart({analysis,anchor,view,title,onFocus}){
  const labels={frames:tr('帧耗时'),scheduling:tr('CPU 调度等待'),methods:tr('任务切片')};
  return <div className="tp-compare-chart">
    <b>{title}</b>
    <div className="tp-compare-scale"><span>{signed(view.left)} ms</span><span>{signed(view.right)} ms</span></div>
    {compareLanes(analysis,anchor,view).map(({id,rows})=><div key={id} className="tp-compare-lane">
      <small>{labels[id]}</small>
      <div data-track={id}>
        <i style={{left:(-view.left/(view.right-view.left)*100)+'%'}}/>
        {!rows.length&&<span>—</span>}
        {rows.map(({event,left,width},index)=><button key={index}
          aria-label={event.label} title={event.label+' · '+signed(event.startMs-anchor)+' ms · '+fmt(event.endMs-event.startMs)+' ms'}
          data-alert={!!event.problem} onClick={()=>onFocus(event)}
          style={{left:left+'%',width:width+'%'}}/>)}
      </div>
    </div>)}
  </div>;
}

function Pair({baseline,report,prior,analysis,onFocus}){
  const [key,setKey]=useState('start');
  const a=compareAnchors(prior),b=compareAnchors(analysis);
  const available={start:tr('相对起点'),startup:tr('应用启动'),input:tr('首次输入'),frames:tr('首帧')};
  const anchor=a[key]!=null&&b[key]!=null?key:'start';
  const view=anchor==='start'?{left:0,right:Math.max(1,prior.range.endMs-a.start,analysis.range.endMs-b.start)}:
    {left:-200,right:1800};
  const result=compareTraces(baseline,report,traceMetrics(prior),traceMetrics(analysis));
  const names=metricNames();
  function focusBaseline({startMs,endMs,pid}){
    window.dispatchEvent(new CustomEvent('workbench:trace-focus',{detail:{id:baseline.id,startMs,endMs,pid}}));
  }
  return <>
    <div className="tp-flex"><span>{tr('对齐锚点')}</span>
      <div className="tp-pills">{Object.keys(available).filter(k=>a[k]!=null&&b[k]!=null).map(k=>
        <button key={k} aria-pressed={anchor===k} onClick={()=>setKey(k)}>{available[k]}</button>)}</div>
      <small className="tp-muted">{tr('展示重点事件，点击定位原始区间。')}</small>
    </div>
    <div className="tp-compare-pair">
      <CompareChart analysis={prior} anchor={a[anchor]} view={view} title={tr('基线')} onFocus={focusBaseline}/>
      <CompareChart analysis={analysis} anchor={b[anchor]} view={view} title={tr('当前记录')} onFocus={onFocus}/>
    </div>
    <p className={result.status==='stable'?'trace-green':'trace-caution'} data-result={result.status}>
      {verdicts()[result.status]}
    </p>
    {!!result.rows.length&&<div className="tp-compare-table"><table>
      <thead><tr><th>{tr('指标')}</th><th>{tr('基线')}</th><th>{tr('当前记录')}</th><th>{tr('变化')}</th><th>{tr('判定阈值')}</th></tr></thead>
      <tbody>{result.rows.map(row=><tr key={row.key} data-result={row.result}>
        <th>{names[row.key]} · {row.unit}</th>
        <td>{fmt(row.base)}</td><td>{fmt(row.value)}</td><td>{signed(row.delta)}</td>
        <td>{row.result==='reference'?tr('仅供参考'):signed(row.limit)}</td>
      </tr>)}</tbody>
    </table>
    {result.rows.some(row=>row.key==='inputAck')&&<p className="tp-muted">
      {tr('分发至确认的有效样本：基线 {0}，当前 {1}。两次均完整且各不少于 30 条时才判断 P95 变化，不代表触摸至显示。',{
        0:prior.sections.find(s=>s.id==='input')?.metrics?.ackCount??'—',
        1:analysis.sections.find(s=>s.id==='input')?.metrics?.ackCount??'—',
      })}
    </p>}
    <small className="tp-muted">{tr('同条件下，增幅达到基线的 20% 且超过指标下限时标红。百分比差值为百分点。')}</small></div>}
  </>;
}

function Trend({records,report,analysis,select,isDark}){
  const [metric,choose]=useState('frames');
  const names=metricNames();
  const points=[...records,{record:report,stats:traceMetrics(analysis)}].sort((a,b)=>a.record.startedAt-b.record.startedAt);
  const keys=Object.keys(names).filter(key=>points.some(p=>p.stats?.values[key]));
  const key=keys.includes(metric)?metric:keys[0];
  const max=Math.max(.01,...points.map(p=>Math.abs(p.stats?.values[key]?.value||0)));
  const locale=useLocale();
  return <div className="tp-compare-history">
    {!!keys.length&&<SelectMenu compact isDark={isDark} value={key} onChange={choose} ariaLabel={tr('指标')}
      options={keys.map(k=>({value:k,label:names[k]}))}/>}
    {points.map(({record,stats})=>{
      const value=stats?.values[key];
      return <button key={record.id} disabled={!stats||record.id===report.id} onClick={()=>select(record.id)}>
        <span>{new Date(record.startedAt).toLocaleDateString(locale)}</span>
        <span title={version(record)}>{version(record)||record.fileName||record.model||'—'}</span>
        <span className="tp-compare-trend"><i style={{width:Math.abs(value?.value||0)/max*100+'%'}}/></span>
        <b>{value?fmt(value.value)+' '+value.unit:stats?'—':tr('读取失败')}</b>
      </button>;
    })}
  </div>;
}

export default function TraceCompare({report,history,analysis,recordLabel,isDark,initialBaselineId,onFocus}){
  useLocale();
  const options=useMemo(()=>compareHistory(history,report),[history,report]);
  const [id,choose]=useState(initialBaselineId||report.baselineId||'');
  const [loaded,save]=useState(null),[progress,update]=useState(null);
  const [records,setRecords]=useState([]),[failed,error]=useState(false);
  const active=useRef(null);
  const baseline=options.find(item=>item.id===id);
  const candidates=options.filter(item=>item.scene===report.scene&&
    (item.packageName||'')===(report.packageName||'')).slice(0,8);
  useEffect(()=>()=>{active.current=null;},[]);

  async function load(items,trend){
    if(active.current||!items.length)return;
    const task={};
    active.current=task;
    error(false);
    if(trend)setRecords([]);
    for(const [i,item] of items.entries()){
      task.id=item.id;
      update({done:i,total:items.length});
      const reply=await invoke('deep',item.id).catch(()=>null);
      if(task!==active.current)return;
      const result=reply?.ok?reply.result:null;
      if(trend)setRecords(old=>[...old,{record:item,stats:result?traceMetrics(result):null}]);
      else if(result)save({id:item.id,digest:item.digest,result});
      else error(true);
    }
    update(null);
    active.current=null;
  }
  const loadBaseline=useEffectEvent(()=>{if(baseline)void load([baseline],false);});
  useEffect(()=>{
    if(!baseline||!id||loaded?.id===id)return;
    const timer=setTimeout(loadBaseline,120);
    return ()=>clearTimeout(timer);
  },[id,baseline,loaded?.id]);
  function cancel(){
    const task=active.current;
    active.current=null;
    update(null);
    if(task)void invoke('cancelDeep',task.id).catch(()=>{});
  }
  function select(value){
    choose(value);
    error(false);
  }
  if(!analysis||!options.length)return <p className="tp-muted">{tr('需要至少两份不同的跟踪记录才能对比。')}</p>;
  return <section className="tp-block tp-compare">
    <div className="tp-flex">
      <SelectMenu compact isDark={isDark} ariaLabel={tr('选择基线')} placeholder={tr('选择基线')}
        className="tp-compare-picker" disabled={!!progress} value={id} onChange={select}
        options={options.map(item=>({value:item.id,label:recordLabel(item)}))}/>
      <button disabled={!!progress||!baseline} onClick={()=>load([baseline],false)}>
        <ArrowLeftRight size={14}/>{tr('对比')}
      </button>
      {!!candidates.length&&<button disabled={!!progress} onClick={()=>load(candidates,true)}>
        <History size={14}/>{tr('版本趋势')} · {candidates.length}
      </button>}
      {progress&&<button onClick={cancel}>{tr('取消')} · {progress.done+1}/{progress.total}</button>}
    </div>
    {baseline&&<div className="tp-compare-meta tp-muted">
      {[baseline,report].map(item=><span key={item.id} title={version(item)}>
        {version(item)||item.fileName||recordLabel(item)}
      </span>)}
    </div>}
    {failed&&<p className="trace-caution" role="alert">{tr('读取失败')}</p>}
    {baseline&&loaded?.id===id&&loaded.digest===baseline.digest&&
      <Pair key={id} {...{baseline,report,analysis,onFocus}} prior={loaded.result}/>}
    {records.length>0&&<>
      <small className="tp-muted">{tr('最近同场景记录，仅显示趋势。选择一行作为基线。')}</small>
      <Trend {...{records,report,analysis,select,isDark}}/>
    </>}
  </section>;
}
