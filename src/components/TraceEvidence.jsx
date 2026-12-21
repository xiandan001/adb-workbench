import {useState} from 'react';
import {AlertTriangle,ChevronRight,Clock3,LocateFixed,Search,Sparkles} from 'lucide-react';
import {tr,useLocale,formatNumber} from '../shared/i18n.js';
import {measurement,sectionNames,metricNames,guidance,sceneTypes,qualityIssues} from '../shared/traceLabels.js';

const round=n=>formatNumber(Number(n.toFixed(3)));
function DataPairs({entries,input=false}){
  const titles=metricNames();
  if(input){
    titles.durationMs=tr('分发至确认');
    titles.endToEndMs=tr('触摸至显示');
  }
  return <dl className="tp-pairs">{entries.filter(([,v])=>v!=null&&!Array.isArray(v)).map(([key,value])=>
    <div key={key}><dt>{titles[key]||key}</dt><dd>{input&&key==='speculative'?(value?tr('是'):tr('否')):measurement(key,value)}</dd></div>)}</dl>;
}

function inputTiming(row){
  const display=row.endToEndMs??row.metrics?.endToEndMs;
  if(Number.isFinite(display))return tr('触摸至显示')+' · '+round(display)+' ms'+
    (row.speculative||row.confidence==='correlated'?' · '+tr('估计值'):'');
  if(Number.isFinite(row.durationMs))return tr('分发至确认')+' · '+round(row.durationMs)+' ms';
  return '—';
}
export function Quality({analysis}){
  useLocale();
  const issues=qualityIssues(),section=analysis.sections.find(s=>s.id==='quality');
  return <details className="tp-quality">
    <summary><span>{tr('数据质量')}</span><strong>{analysis.quality.issues.length?
      analysis.quality.issues.map(key=>issues[key]||key).join(' · '):tr('检查通过')}</strong></summary>
    <DataPairs entries={Object.entries(section?.metrics||{})}/>
    {analysis.quality.issues.length>0&&<p>{guidance().quality}</p>}
  </details>;
}
function Anchor({item,range,onFocus,ask}){
  if(!Number.isFinite(item?.startMs))return null;
  const focus={...item,endMs:item.endMs??item.startMs+(item.durationMs||0)};
  return <div className="tp-flex">
    <button className="tp-primary" onClick={()=>onFocus(focus)}><LocateFixed/>{tr('定位时间线')}</button>
    <button onClick={()=>ask(focus)}><Sparkles/>{tr('追问此处')}</button>
    <small>+{round(item.startMs-range.startMs)} ms</small>
  </div>;
}
function Description({item,types}){
  const lines=[types[item.type],item.process,item.thread!==item.process&&item.thread,item.pid&&'PID '+item.pid];
  return <span className="tp-summary">
    <strong>{item.label||item.name||item.source}</strong>
    <small>{lines.filter(Boolean).join(' · ')}</small>
  </span>;
}
function Finding({item,range,names,types,onFocus,ask,openSection}){
  const level=item.severity==='high'?tr('优先排查'):tr('关注');
  return <details className="tp-finding" data-level={item.severity}>
    <summary>
      <span className="tp-mark">{level}</span>
      <span className="tp-summary"><strong>{names[item.kind]||item.kind} · {item.label}</strong>
        <small>{[item.process,item.thread!==item.process&&item.thread,item.count>1&&'× '+item.count].filter(Boolean).join(' · ')}</small></span>
      <b>{item.kind==='input'?inputTiming(item):Number.isFinite(item.durationMs)?round(item.durationMs)+' ms':null}</b><ChevronRight/>
    </summary>
    <div className="tp-evidence">
      <p>{item.confidence==='observed'?tr('直接观测'):tr('相关线索，需进一步验证')} · {guidance()[item.kind]}</p>
      {item.evidence?.map((row,i)=><section key={i}><Description item={row} types={types}/>
        <DataPairs input={row.source==='android_input_events'} entries={Object.entries(row).filter(([k])=>!['label','type','process','thread'].includes(k))}/>
        <Anchor {...{item:row,range,onFocus,ask}}/>
      </section>)}
      <button onClick={()=>openSection(item.kind)}>{tr('查看相关指标')}<ChevronRight/></button>
    </div>
  </details>;
}
export function Overview({analysis,onFocus,ask,openSection}){
  useLocale();
  const {range,findings,sections}=analysis;
  const names=sectionNames(),types=sceneTypes();
  const [limit,extend]=useState(5);
  const lookup=id=>sections.find(row=>row.id===id);
  const cards=[['frames','affected'],['scheduling','runnableMs'],['startup','ttidMs'],['memory','growthBytes']];
  const scenes=[...(lookup('scenes')?.rows||[])].sort((a,b)=>a.startMs-b.startMs);
  const sceneCards=scenes.filter((item,i)=>scenes.findIndex(other=>other.type===item.type)===i);
  return <>
    <div className="tp-metrics">{cards.map(([id,key])=>{
      const stat=lookup(id)?.metrics||{};
      return <button key={key} onClick={()=>openSection(id)}>
        <span>{metricNames()[key]}<ChevronRight/></span>
        <strong>{measurement(key,stat[key])}{key==='affected'&&stat.frameCount?<small> / {stat.frameCount}</small>:null}</strong>
      </button>;
    })}</div>
    <Quality analysis={analysis}/>
    {scenes.length>0&&<div className="tp-flex tp-scene-list">
      <button onClick={()=>openSection('scenes')}>{names.scenes} · {scenes.length}<ChevronRight/></button>
      {sceneCards.slice(0,6).map((row,index)=><button className="tp-chip" key={index} title={row.label}
        onClick={()=>onFocus(row)}>{types[row.type]||row.type} · +{round((row.startMs-range.startMs)/1000)} s</button>)}
    </div>}
    <h3>{tr('优先排查')} <small>{tr('按影响和重复次数排序，不代表已确认根因。')}</small></h3>
    {!findings.length&&<p className="tp-muted">{tr('未发现可排序的线索，请核对数据覆盖。')}</p>}
    {findings.slice(0,limit).map(item=><Finding key={item.id} {...{item,range,names,types,onFocus,ask,openSection}}/>)}
    {findings.length>limit&&<button className="tp-more" onClick={()=>extend(limit+10)}>{tr('查看更多')} · {findings.length-limit}</button>}
  </>;
}

function EvidenceRows({data,range,onFocus,ask}){
  const [filter,search]=useState(''),[limit,extend]=useState(24);
  const types=sceneTypes(),query=filter.trim().toLowerCase();
  const rows=query?data.rows.filter(row=>[row.pid,row.tid,row.thread,row.process,row.label,row.type,types[row.type],row.ownerThread,row.serverProcess]
    .filter(Boolean).join(' ').toLowerCase().includes(query)):data.rows;
  return <>
    <DataPairs entries={Object.entries(data.metrics)}/>
    {data.id==='input'&&data.metrics.displayCount===0&&<p className="trace-caution">
      {tr('缺少触摸至显示的有效样本。分发至确认不包含后续显示时间。')}</p>}
    {data.id==='input'&&data.metrics.estimatedCount>0&&<p className="trace-caution">
      {tr('部分显示帧为推测匹配，端到端延迟仅供参考。')}</p>}
    {data.id==='input'&&data.metrics.ackCount===0&&<p className="trace-caution">{tr('缺少分发至确认的有效样本。')}</p>}
    <p className="tp-muted">{guidance()[data.id]}</p>
    {data.status==='missing'&&<p className="trace-amber">{tr('缺少对应数据，请核对采集配置。')}</p>}
    {data.status==='error'&&<p className="trace-caution">{tr('当前跟踪无法完成这项查询。')}</p>}
    {data.truncated&&<small>{tr('明细仅列出重点记录')}</small>}
    {data.rows.length>0&&<label className="tp-search"><Search size={15}/><input type="search"
      placeholder={tr('搜索进程、线程或事件')} value={filter} onChange={e=>{search(e.target.value);extend(24);}}/>
      <span>{rows.length}</span></label>}
    {rows.slice(0,limit).map((row,index)=><details className="tp-finding" key={row.id+':'+index+':'+row.type}>
      <summary>
        <Description {...{item:row,types}}/>
        {data.id==='input'?<strong>{inputTiming(row)}</strong>:Number.isFinite(row.durationMs)&&<strong>{round(row.durationMs)} ms</strong>}
        <ChevronRight/>
      </summary>
      <div className="tp-evidence">
        <DataPairs input={data.id==='input'} entries={Object.entries(row)}/>
        {row.stack&&<pre>{row.stack.join('\n')}</pre>}
        <Anchor {...{item:row,range,onFocus,ask}}/>
      </div>
    </details>)}
    {rows.length>limit&&<button onClick={()=>extend(limit+24)}>{tr('查看更多')}</button>}
  </>;
}

export function Sections({analysis,isDark,section,setSection,onFocus,ask}){
  useLocale();
  const names=sectionNames();
  const selected=analysis.sections.find(row=>row.id===section)||analysis.sections[1];
  return <div className="tp-sections">
    <div className="workbench-tabs" data-dark={isDark}>{analysis.sections.filter(s=>s.id!=='quality').map(s=>
      <button key={s.id} aria-pressed={s.id===selected.id} onClick={()=>setSection(s.id)}>
        {names[s.id]}<small>{s.id==='input'?s.metrics.count??'—':s.rows.length||'—'}</small>
      </button>)}</div>
    <div className="tp-list">
      <h3>{names[selected.id]}</h3>
      <EvidenceRows key={selected.id} data={selected} range={analysis.range} {...{onFocus,ask}}/>
    </div>
  </div>;
}
