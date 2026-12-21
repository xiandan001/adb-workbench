import { useState } from 'react';
import { tr, useLocale } from '../shared/i18n';
import { WireEvidence } from './TaskFailureExplorer.jsx';
import FirmwareBisect from './FirmwareBisect.jsx';
import QualityRelease from './QualityRelease.jsx';
import QualityProduct from './QualityProduct.jsx';
import SelectMenu from './SelectMenu.jsx';
import { isDarkTheme } from '../shared/theme';

const pct=value=>value==null ? '—' : value+'%';
const decisions=()=>({pass:tr('通过'),block:tr('阻断'),review:tr('待复核')});
const changes=()=>({new:tr('新增失败'),persistent:tr('持续失败'),recovered:tr('已恢复'),intermittent:tr('偶发'),uncovered:tr('未覆盖')});
const tone={pass:'text-emerald-500',block:'text-red-500',review:'text-amber-500'};
const short=value=>value?.length>36 ? value.slice(0,16)+'…'+value.slice(-15) : value;

function RateChart({groups,rules,select,active,disabled}) {
  const width=Math.max(460,groups.length*112);
  const x=i=>(i+.5)*width/groups.length;
  const values=groups.flatMap(g=>g.rate==null?[]:[g.rate]);
  const minimum=Math.max(0,Math.floor(Math.min(...values,rules.minRate)-1));
  const y=value=>16+(100-value)*80/(100-minimum);
  return <div className="overflow-x-auto rounded-lg border border-current/10 p-2">
    <div className="relative h-36" style={{minWidth:width}}>
      <svg aria-hidden="true" className="absolute inset-0 size-full" viewBox={'0 0 '+width+' 144'} preserveAspectRatio="none">
        <line x1="0" x2={width} y1={y(rules.minRate)} y2={y(rules.minRate)} stroke="currentColor" strokeOpacity=".45" strokeDasharray="4 5"/>
        {groups.map((g,i)=>g.rate==null ? null : <g key={g.key} className={tone[g.decision]}>
          {groups[i-1]?.rate!=null && <line x1={x(i-1)} x2={x(i)} y1={y(groups[i-1].rate)} y2={y(g.rate)}
            stroke="currentColor" strokeWidth="2" strokeOpacity=".65" vectorEffect="non-scaling-stroke"/>}
          <circle cx={x(i)} cy={y(g.rate)} r="4" fill="currentColor"/>
        </g>)}
      </svg>
      <div className="absolute inset-0 flex">
        {groups.map((g,i)=><button type="button" key={g.key} disabled={disabled} title={g.key} onClick={()=>select(g)}
          aria-pressed={active===g.key} className="relative min-w-0 flex-1 rounded-md hover:bg-current/5 aria-pressed:bg-emerald-500/10">
          <span style={{top:g.rate==null?48:y(g.rate)-17}} className={`absolute inset-x-0 text-center font-semibold ${tone[g.decision]}`}>{pct(g.rate)}</span>
          <span className="absolute inset-x-1 bottom-0 truncate">{i+1} · {short(g.key)}</span>
        </button>)}
      </div>
    </div>
  </div>;
}

function Verdict({group,rules,onOpen,disabled}) {
  const checks=group.checks;
  return <section className="space-y-2 rounded-lg border border-current/10 p-3">
    <p className="break-all font-medium">{group.key} · <span className={tone[group.decision]}>{decisions()[group.decision]}</span></p>
    <div className="flex flex-wrap gap-x-5 gap-y-2 tabular-nums">
      {[[tr('硬阻断'),!checks.hardBlock,checks.hardBlock?tr('是'):tr('否')],
        [tr('证据完整'),checks.complete,group.actual+' / '+(group.planned??'—')],
        [tr('最小样本数'),checks.enough,group.actual+' / '+rules.minSamples],
        [tr('最低成功率 (%)'),checks.rateMet,pct(group.rate)+' / '+pct(rules.minRate)]].map(([name,ok,value])=>
          <span key={name} className={ok?'':'text-amber-500'}>{name} · {value}</span>)}
    </div>
    <div className="flex flex-wrap gap-2">
      {group.runs.map(item=><button key={item.taskId} type="button" disabled={disabled || !item.firstFailure}
        className="break-all text-left enabled:text-emerald-500 enabled:underline" onClick={()=>onOpen(item.firstFailure)}>
        {item.date} · {item.taskId} · {item.success}/{item.actual} · {decisions()[item.decision]}
        {item.firstFailure && ' · '+tr('第 {0} 轮',{0:item.firstFailure.round})}
      </button>)}
    </div>
  </section>;
}

export default function TaskQualityTrends({ record,history,theme }) {
  useLocale();
  const [filter,setFilter]=useState({taskId:record.id,axis:'firmware',command:'',model:'',from:'',to:''});
  const [saved,setSaved]=useState(null);
  const [rules,setRules]=useState(null);
  const [active,setActive]=useState('');
  const [evidence,setEvidence]=useState(null);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const report=saved?.report;
  const selected=report?.groups.find(group=>group.key===active);
  const dark=isDarkTheme(theme);
  const button='rounded-lg border px-3 py-2 disabled:opacity-50 '+theme.button.secondary;
  const input='min-w-0 max-w-full rounded-lg border px-2 py-1.5 '+theme.input;
  const update=(key,value)=>setFilter(current=>({...current,[key]:value,...(key==='taskId' && {command:''})}));
  const api=window.electronAPI;
  const check=result=>{if(!result?.ok) throw Error(result?.error || tr('趋势数据不可用，请核对历史记录后重试。')); return result;};
  async function action(work) {
    if(busy) return;
    setBusy(true);setMessage('');
    try {await work();} catch(error){setMessage(error.message);}
    finally {setBusy(false);}
  }
  async function load(query=filter){
    const value=check(await api.taskQualityReport(query));
    setFilter(query);
    setSaved({...value,filter:query});
    setRules(value.report.rules);
    setActive(value.report.groups.find(group=>group.decision==='block')?.key || value.report.groups[0]?.key || '');
    setEvidence(null);
  }
  async function open(ref){
    setEvidence(null);
    if(!ref) return;
    const {review}=check(await api.taskRoundReview({taskId:ref.taskId,direction:'jump',round:ref.round}));
    const row=review.rows.find(item=>item.targetIndex===ref.targetIndex);
    if(!row) throw Error(tr('运行记录不存在或已移除。'));
    setEvidence({ref,row});
  }
  const cases=[record,...history.filter(row=>row.id!==record.id && row.mode==='stress' && row.stressSummary)];
  const dirty=saved && saved.filter!==filter;
  return <section className="space-y-3 border-t border-current/10 pt-3 text-xs">
    <fieldset disabled={busy} className="flex flex-wrap items-end gap-2">
      <div className="grid min-w-0 flex-1 basis-48 gap-1">{tr('对照运行')}
        <SelectMenu ariaLabel={tr('对照运行')} isDark={dark} compact disabled={busy} value={filter.taskId} onChange={id=>update('taskId',id)}
          options={cases.map(item=>({value:item.id,label:[item.scriptName,item.startedAt?.slice(0,10),item.id].join(' · ')}))}/>
      </div>
      <div className="grid gap-1">{tr('分组')}
        <SelectMenu ariaLabel={tr('分组')} isDark={dark} disabled={busy} compact value={filter.axis} onChange={axis=>update('axis',axis)}
          options={[{value:'firmware',label:tr('同工位 · 按固件')},{value:'station',label:tr('同固件 · 按工位')},{value:'date',label:tr('日期 (UTC)')}]}/>
      </div>
      <label className="grid gap-1">{tr('机型')}<input className={input+' w-28'} maxLength={128} value={filter.model} onChange={e=>update('model',e.target.value)}/></label>
      <label className="grid gap-1">{tr('命令 ID')}<input className={input+' w-32'} maxLength={64} value={filter.command} onChange={e=>update('command',e.target.value)}/></label>
      {report?.commands.length>0 && <SelectMenu compact disabled={busy} ariaLabel={tr('命令 ID')} className="w-36" isDark={dark}
        value={filter.command} onChange={id=>update('command',id)} options={[{value:'',label:tr('全部')},...report.commands.map(value=>({value,label:value}))]}/>}
      {['from','to'].map(key=><label key={key} className="grid gap-1">{key==='from'?tr('开始日期'):tr('结束日期')}
        <input type="date" className={input} value={filter[key]} onChange={e=>update(key,e.target.value)}/>
      </label>)}
      <button type="button" className={`rounded-lg px-3 py-2 ${theme.button.primary}`} onClick={()=>action(load)}>{busy?tr('读取中…'):tr('查看趋势')}</button>
    </fieldset>
    {message && <p role="status" className="break-all text-amber-500">{message}</p>}
    {api?.taskQualityPortfolio && <QualityProduct key={filter.taskId} taskId={filter.taskId} theme={theme} disabled={busy} onOpen={ref=>action(()=>open(ref))}/>}
    {report && !dirty && <>
      <fieldset disabled={busy} className="flex flex-wrap items-end gap-3">
        <span className="py-2 font-semibold">{tr('准入规则')} · v{report.rules.revision}</span>
        {['minRate','minSamples'].map(key=><label key={key} className="grid gap-1">
          {key==='minRate'?tr('最低成功率 (%)'):tr('最小样本数')}
          <input type="number" className={input+' w-28'} min={key==='minRate'?0:1} max={key==='minRate'?100:10000000}
            step={key==='minRate'?0.01:1} value={rules[key]} onChange={e=>setRules({...rules,[key]:e.target.value})}/>
        </label>)}
        <button type="button" className={button} disabled={rules===report.rules || rules.minRate==='' || rules.minSamples===''} onClick={()=>action(async()=>{
          check(await api.taskQualitySave({...rules,minRate:Number(rules.minRate),minSamples:Number(rules.minSamples)}));
          await load();
        })}>{tr('保存规则并重算')}</button>
        <button type="button" className={button} onClick={()=>action(async()=>{
          const response=check(await api.taskQualityExport(saved.reportRef));
          if(response.path) setMessage(response.path);
        })}>{tr('导出质量趋势')}</button>
      </fieldset>
      <p className={theme.textMuted}>{tr('成功率与超时率以实际轮数为分母。仅统计有耗时的最终响应。工位差异仅表示关联，准入判断不会发布版本。')}</p>
      {report.groups.length>0 ? <>
        {selected&&<QualityRelease key={saved.reportRef+selected.key} report={report} group={selected} theme={theme}
          disabled={busy} onOpen={ref=>action(()=>open(ref))} onAxis={axis=>action(()=>load({...filter,axis}))}/>}
        <RateChart groups={report.groups} rules={report.rules} active={active} disabled={busy}
          select={group=>{setActive(group.key);void action(()=>open(group.firstFailure));}}/>
        <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-right tabular-nums">
            <thead><tr>{[tr('分组'),tr('准入判断'),tr('计划轮次'),tr('总轮次'),tr('成功轮次'),tr('失败轮次'),tr('取消轮次'),tr('未覆盖'),
              tr('成功率'),tr('超时率'),'P50 (ms)','P95 (ms)',tr('有效样本'),tr('缺失样本'),tr('变化')].map(name=><th className="p-2" key={name}>{name}</th>)}</tr></thead>
            <tbody>{report.groups.map(group=><tr className={'border-t border-current/10 '+(active===group.key?'bg-emerald-500/10':'')} key={group.key}>
              <td><button className="max-w-52 truncate text-emerald-500 underline" type="button" title={group.key} disabled={busy}
                onClick={()=>{setActive(group.key);void action(()=>open(group.firstFailure));}}>{short(group.key)}</button></td>
              <td className={tone[group.decision]}>{decisions()[group.decision]}</td>
              {[group.planned,group.actual,group.success,group.failed,group.cancelled,group.uncovered,pct(group.rate),pct(group.timeoutRate),
                group.p50,group.p95,group.latencySamples,group.missingLatency,group.flags.map(flag=>changes()[flag]).join(' · ') || '—'].map((v,i)=>
                  <td className="p-2" key={i}>{v??'—'}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
        {selected && <Verdict group={selected} rules={report.rules} disabled={busy} onOpen={ref=>action(()=>open(ref))}/>}
      </> : <p>{tr('没有满足对照条件的运行。')}</p>}
      {report.excluded.length>0 && <details>
        <summary className="cursor-pointer">{tr('不可比原因')} · {report.excluded.length}</summary>
        {report.excluded.map(row=><p key={row.taskId} className="mt-2 break-all">{row.taskId} · {tr('待复核')} · {row.actual}/{row.planned??'—'} · {tr('未覆盖')} {row.uncovered??'—'} · {row.issues.join(' · ')}</p>)}
      </details>}
      <FirmwareBisect key={saved.reportRef} snapshot={saved} theme={theme}/>
    </>}
    {evidence && <div className="space-y-2">
      <p className="break-all font-semibold">{evidence.ref.taskId} · {tr('第 {0} 轮',{0:evidence.ref.round})} · {evidence.ref.stepId}</p>
      {evidence.row.steps.filter(step=>step.status==='failed').map(step=><p key={step.id} className="break-words text-red-500">{step.label} · {step.error}</p>)}
      <WireEvidence transactions={evidence.row.transactions}/>
    </div>}
  </section>;
}
