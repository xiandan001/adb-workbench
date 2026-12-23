import { useMemo, useState } from 'react';
import { FileSpreadsheet, GitCompare, Sparkles } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { isDarkTheme } from '../shared/theme';
import SelectMenu from './SelectMenu';
import { baselineSelection, baselineAudit } from '../shared/taskRunComparison.js';
import TaskBaselineHint from './TaskBaselineHint.jsx';
import TaskQualityTrends from './TaskQualityTrends.jsx';

function StressComparison({ result }) {
  const { before, after, delta, issues } = result;
  const rows = [
    [tr('总轮次'), 'total'], [tr('成功率'), 'rate'], [tr('失败轮次'), 'failed'], [tr('取消轮次'), 'cancelled'],
    [tr('回包超时'), 'timeout'], [tr('校验失败'), 'mismatch'], [tr('无法判定'), 'unverified'], [tr('其他'), 'other'],
    [tr('最终回包样本'), 'latencies'], [tr('平均响应 (ms)'), 'mean'], ['P95 (ms)', 'p95'], [tr('耗时 (ms)'), 'elapsed']
  ];
  function display(item, key) {
    const value = item[key] ?? item.reasons[key];
    if (!Number.isFinite(value)) return '—';
    return (item === delta && value > 0 ? '+' : '') + value + (key === 'rate' ? item === delta ? ' pp' : '%' : '');
  }
  return <div className="space-y-2 text-xs">
    {[[tr('基准'),before],[tr('本次'),after]].map(([label,item])=><p key={item.id} className="break-all leading-5">
      <strong>{label}</strong> · {item.name} · {tr('固件：{0}',{0:item.firmware?.join(' / ')||tr('未记录')})}
    </p>)}
    {issues.length > 0 && <p className="rounded-lg bg-amber-500/10 p-2 leading-5 text-amber-600">{tr('仅并列展示，不判定改善或退化。')} {issues.join(' · ')}</p>}
    <div className="overflow-x-auto"><table className="w-full text-right tabular-nums">
      <thead><tr className="bg-current/5"><th className="p-2 text-left">{tr('指标')}</th><th className="p-2">{tr('基准')}</th><th className="p-2">{tr('本次')}</th><th className="p-2">{tr('变化')}</th></tr></thead>
      <tbody>{rows.map(([label,key]) => <tr key={key} className="border-t border-current/10">
        <td className="p-2 text-left">{label}</td><td className="p-2">{display(before,key)}</td><td className="p-2">{display(after,key)}</td>
        <td className="p-2 font-medium">{result.comparable ? display(delta,key) : '—'}</td>
      </tr>)}</tbody>
    </table></div>
    <p className="leading-5 opacity-75">{tr('同轮同类仅计一次；仅以有耗时的最终回包统计延迟。')} {tr('成功率变化以百分点表示。')}</p>
  </div>;
}

export default function TaskStressTools({ record, history = [], theme, fixedBase, fixedFirmwareOnly=false }) {
  const locale = useLocale();
  const candidates = history.filter(h => h.mode === 'stress' && h.id !== record.id && h.stressSummary);
  const [open,setOpen] = useState(Boolean(fixedBase));
  const [trends,setTrends] = useState(false);
  const [manual,setManual] = useState(null);
  const [allowFirmware,setAllowFirmware] = useState(false);
  const firmwareOnly=fixedBase ? fixedFirmwareOnly : allowFirmware;
  const selection=useMemo(()=>{
    void locale;
    return baselineSelection([record,...history.filter(row=>row.id!==record.id)],record.id,{tr,firmwareOnly});
  },[record,history,locale,firmwareOnly]);
  const base=fixedBase || (manual?.recordId===record.id && candidates.some(row=>row.id===manual.id) ? manual.id : selection.beforeId);
  const audit=baselineAudit(record,tr);
  const [busy,setBusy] = useState('');
  const [message,setMessage] = useState(null);
  const [result,setResult] = useState(null);
  const dark = isDarkTheme(theme);
  const button = 'inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm disabled:opacity-40 ' + theme.button.secondary;
  async function action(kind) {
    if (busy) return;
    setBusy(kind); setMessage(null);
    try {
      const api=window.electronAPI;
      if (kind === 'excel') {
        const value=await api.taskStressExcel(record.id);
        if (value?.cancelled) return;
        if (!value?.ok) throw Error(value?.error || tr('导出失败，请检查记录完整性、文件占用和保存位置。'));
        setMessage({warning:!value.complete,text:(value.complete?'':tr('逐轮证据不完整')+' · ')+tr('已导出 {0}/{1} 轮', {0:value.rows,1:value.total})+' · '+value.path});
      } else if (kind === 'compare') {
        setResult(null);
        const value=await api.taskStressCompare(base,record.id,firmwareOnly);
        if (!value?.ok) throw Error(value?.error || tr('无法核对压测记录，请重新选择。'));
        setResult(value.result);
      } else {
        const value=await api.aiHandoffCreate({reference:{kind:'stress-comparison',beforeId:base,afterId:record.id,...(firmwareOnly && {firmwareOnly:true})}});
        if (!value?.ok) throw Error(value?.error || tr('运行结果交接失败。'));
      }
    } catch (e) { setMessage({warning:true,text:e.message}); }
    finally { setBusy(''); }
  }
  return <section className={fixedBase ? 'space-y-3 rounded-xl border border-current/10 p-3' : 'run-detail-tools space-y-3'}>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} disabled={!!busy} onClick={()=>action('excel')}><FileSpreadsheet size={15}/>{busy==='excel'?tr('正在导出…'):tr('导出 Excel')}</button>
      {!fixedBase && <button type="button" className={button} aria-expanded={open} onClick={()=>setOpen(!open)}><GitCompare size={15}/>{tr('压测对比')}</button>}
      {!fixedBase && <button type="button" className={button} aria-expanded={trends} onClick={()=>setTrends(value=>!value)}>{tr('质量趋势')}</button>}
      <span className="text-xs opacity-75">{tr('表格含原始报文，请谨慎分享。')}</span>
    </div>
    {message && <p role="status" className={'break-all text-xs '+(message.warning?'text-amber-600':'text-emerald-500')}>{message.text}</p>}
    {!audit.eligible && <details className="run-audit" open={Boolean(fixedBase || open)}>
      <summary>{tr('基准资格')} · {tr('不符合基准条件')} ({audit.issues.length})</summary>
      <ul>{audit.issues.map((issue,i)=><li key={i}>{issue}</li>)}</ul>
    </details>}
    {trends && <TaskQualityTrends key={record.id} record={record} history={history} theme={theme}/>}
    {open && <div className="space-y-3 border-t border-current/10 pt-3">
      {!fixedBase && <TaskBaselineHint selection={selection} selected={base} firmwareOnly={firmwareOnly} disabled={!!busy}
        onChange={value=>{setAllowFirmware(value);setManual(null);setResult(null);setMessage(null);}}/>}
      {!fixedBase && !candidates.length && <p className="text-sm">{tr('需要另一条已保存的压测记录。')}</p>}
      {(fixedBase || candidates.length>0) && <div className="flex flex-wrap items-end gap-2">
        {!fixedBase && <div className="min-w-0 flex-1"><label htmlFor="stress-base" className="mb-2 block text-xs">{tr('基准运行')}</label>
          <SelectMenu id="stress-base" isDark={dark} disabled={!!busy} value={base} placeholder={tr('选择基准运行')}
            onChange={id=>{setManual({recordId:record.id,id});setResult(null);setMessage(null);}}
            options={candidates.map(h=>({value:h.id,label:[h.scriptName,new Date(h.startedAt||h.createdAt).toLocaleString(locale,{hour12:false}),h.stressSummary.totalRounds].join(' · ')}))}/></div>}
        <button type="button" disabled={!!busy || !base || base===record.id} className={button} onClick={()=>action('compare')}>{busy==='compare'?tr('读取中…'):tr('对比两次压测')}</button>
        {result?.before.id===base && result.after.id===record.id && <button type="button" disabled={!!busy} className={button} onClick={()=>action('ai')}><Sparkles size={14}/>{tr('带到 AI 中心')}</button>}
      </div>}
      {result?.before.id===base && result.after.id===record.id && <StressComparison result={result}/>}
    </div>}
  </section>;
}
