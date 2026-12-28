import { useEffect, useRef, useState } from 'react';
import { GitCompare, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { logTimeText } from '../shared/logTimeLabels.js';

const labels=()=>({added:tr('新增'),absent:tr('未再出现'),more:tr('增加'),fewer:tr('减少'),same:tr('持平')});
const number=n=>Number.isFinite(n) ? n.toLocaleString(undefined,{maximumFractionDigits:3}) : '—';

function RetestScope({item,after}) {
  const cells=[['cpu','CPU %'],['memory',tr('内存')+' %'],['fps','FPS'],['temperature','°C']]
    .filter(([key])=>Number.isFinite(item.metrics?.[key]));
  return <section className="min-w-0 rounded-xl border border-current/15 p-3 text-sm">
    <p className="text-xs opacity-70">{after ? tr('之后') : tr('之前')}</p>
    <h3 className="mt-1 break-all font-medium">{item.name}</h3>
    <p className="mt-1 break-all text-xs opacity-70">{item.deviceId || tr('身份未知')} · {item.entryCount.toLocaleString()}{tr(' 条')}
      {item.durationMs>0 && ' · '+number(item.durationMs/1000)+' s'}{item.rounds && ' · '+tr('{0} 轮',{0:item.rounds})}</p>
    {item.scene && <p className="mt-1 break-all text-xs">{tr('复测场景')} · {item.scene}</p>}
    {!!cells.length && <div className="mt-2 flex flex-wrap gap-2 text-xs">
      <span className="opacity-70">{tr('打点附近样本')}</span>
      {cells.map(([key,label])=><span key={key}>{label} <b>{number(item.metrics[key])}</b></span>)}
    </div>}
  </section>;
}

function CompareEvidence({side,preview,stamp,minute,round}) {
  return <div className="min-w-0">
    <p className="mb-1 break-all">{side} · {preview ? logTimeText(stamp?.value) : tr('未命中')}{preview?.file && ' · '+preview.file}</p>
    {Number.isFinite(minute) && <p className="mb-1">{tr('每分钟 {0} 条',{0:number(minute)})}
      {Number.isFinite(round) && ' · '+tr('每轮 {0} 条',{0:number(round)})}</p>}
    {preview?.context.map((row,index)=><p key={index} className={`p-1.5 font-mono whitespace-pre-wrap break-all ${row.match?'rounded bg-amber-500/10 font-semibold':'opacity-70'}`}>
      {row.line} · {row.text}</p>)}
  </div>;
}


export default function LogSessionComparison({ request, isDark, onClose }) {
  useLocale();
  const dialog = useRef(null), [result, setResult] = useState(null), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [kind,filter]=useState('');
  useEffect(() => { const node = dialog.current, previous = document.activeElement; node.showModal(); return () => { node.close(); previous?.focus?.({ preventScroll: true }); }; }, []);
  useEffect(() => {
    let current = true; const requestId = crypto.randomUUID();
    void window.electronAPI.logSessionCompare({ ...request, requestId }).then(response => {
      if (!current) return;
      if (!response?.ok) throw new Error(response?.error || tr('会话比较失败，请重试。'));
      setResult(response.comparison); setError('');
    }).catch(failure => { if (current) setError(failure.message); });
    return () => { current = false; void window.electronAPI.logSessionCancel?.({ requestId }); };
  }, [request, retry]);
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); onClose(); }} aria-label={tr('本地会话比较')}
    className="log-vault log-session-compare" data-dark={isDark}>
    <header className="log-vault-head"><span className="log-vault-icon"><GitCompare/></span>
      <h2>{tr('本地会话比较')}</h2>
      <button type="button" className="wb-icon-btn wb-ghost" autoFocus aria-label={tr('关闭')} onClick={onClose}><X size={18} /></button>
    </header>
    <div className="log-compare-main">
    {!result && !error && <p role="status" className="mt-4 text-sm">{tr('正在本机比较，不调用 AI…')}</p>}
    {error && <div role="alert" className="mt-4 text-sm text-red-500"><p>{tr(error)}</p><button type="button" className="mt-2 underline" onClick={() => setRetry(value => value + 1)}>{tr('重试')}</button></div>}
    {result && <div className="mt-4 space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">{[result.before,result.after].map((item,index)=><RetestScope item={item} after={index===1} key={item.id}/>)}</div>
      <p className="text-sm font-medium" style={{color:result.rateComparable?'var(--control-accent)':'var(--control-danger)'}}>
        {result.rateComparable ? tr('按相同场景和窗口比较命中频次，不代表已修复。') : tr('来源不可直接比较，结论为无法判断。')}
      </p>
      {result.warnings.map(warning => <p key={warning} className="text-xs leading-5 opacity-75">{warning}</p>)}
      {result.firstDifference && <section className="rounded-xl border border-current/15 p-3 text-xs">
        <h3 className="mb-2 font-semibold">{tr('异常序列首个差异 · 第 {0} 条',{0:result.firstDifference.position})}</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          <CompareEvidence side={tr('之前')} {...result.firstDifference.before}/>
          <CompareEvidence side={tr('之后')} {...result.firstDifference.after}/>
        </div>
      </section>}
      <div className="wb-actions wb-compact">
        {Object.entries(result.summary||{}).map(([key,count])=><button type="button" className={kind===key?'wb-btn wb-primary':'wb-btn'}
          aria-pressed={kind===key} key={key} disabled={!count} onClick={()=>filter(kind===key?'':key)}>{labels()[key]} {count}</button>)}
      </div>
      <p className="text-xs opacity-70">{tr('按保存范围统计。展开查看首次命中和相邻原文预览。')}</p>
      <div className="text-xs divide-y divide-current/10">
        {result.groups.filter(group=>!kind || group.change===kind).map(group=><details key={group.id} className="py-2">
          <summary className="cursor-pointer">
            <span className="inline-block w-4/5 align-middle">
              <span className="flex flex-wrap items-center gap-3 font-medium">
                <b>{labels()[group.change]}</b>
                {group.beforeCount} → {group.afterCount}
                {Number.isFinite(group.beforePerMinute) && <span className="opacity-70">{tr('每分钟')} {number(group.beforePerMinute)} → {number(group.afterPerMinute)}</span>}
              </span>
              <span className="mt-1 block break-all font-mono">{group.signature}</span>
            </span>
          </summary>
          <div className="grid gap-2 mt-2 rounded-lg bg-current/5 p-3 sm:grid-cols-2">
            <CompareEvidence side={tr('之前')} preview={group.beforeEvidence} stamp={group.beforeFirst} minute={group.beforePerMinute} round={group.beforePerRound}/>
            <CompareEvidence side={tr('之后')} preview={group.afterEvidence} stamp={group.afterFirst} minute={group.afterPerMinute} round={group.afterPerRound}/>
          </div>
        </details>)}
      </div>
      {!result.groups.length && <p className="text-sm opacity-70">{tr('所保存范围内没有匹配的错误线索；不代表设备没有问题。')}</p>}
      {result.groupsLimited && <p className="text-xs text-amber-500">{tr('仅显示数量最多的 100 组；原始会话保持完整。')}</p>}
    </div>}
    </div>
  </dialog>;
}
