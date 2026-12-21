import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ChevronDown, ChevronLeft, ChevronRight, Loader2, Send, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import LogInlineAnalysisScope from './LogInlineAnalysisScope.jsx';
import { AiRateEstimate } from './AiCost.jsx';
import { plainTextWindow } from '../shared/aiContextTextWindow.js';

const FLOATING_USAGE_LINGER_MS = 4000;

export default function AiOutboundPreviewHost({ isDark = true, usageTarget = null, usagePlacement = 'floating', usageExpanded, onUsageExpandedChange, usageHidden = false, logScope }) {
  useLocale();
  const [state, setState] = useState({ pending: [], operations: [] });
  const [usageClock, setUsageClock] = useState(0);
  const [preview, setPreview] = useState(null);
  const [index, setIndex] = useState(0);
  const [visited, setVisited] = useState(new Set());
  const [confirmed, setConfirmed] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [usageOpen, setUsageOpen] = useState(false);
  const usageBodyId = useId(), showUsage = typeof usageExpanded === 'boolean' ? usageExpanded : usageOpen;
  function changeUsage(value) { if (typeof usageExpanded !== 'boolean') setUsageOpen(value); onUsageExpandedChange?.(value); }
  const usageToggle = useRef(null), dialog = useRef(null), epoch = useRef(0), listEpoch = useRef(0), alive = useRef(true);
  const selected = state.pending[0];
  const selectedId = selected?.id;
  const analysisPlan = selected?.analysisPlan;
  const previewReady = preview?.id === selectedId && preview?.destination !== undefined;
  const canSend = previewReady && !busy && !loading && (analysisPlan
    ? Boolean(preview.selectedRequest)
    : confirmed === selectedId && visited.size === selected.requestCount);
  const panel = isDark ? 'border-slate-600 bg-[#202124] text-slate-100' : 'border-slate-300 bg-white text-slate-800';
  const button = 'wb-btn';

  const refresh = useCallback(async () => {
    const request = ++listEpoch.current;
    try {
      const result = await window.electronAPI?.aiOutboundList?.();
      if (alive.current && request === listEpoch.current && result?.ok) {
        setState({ pending: result.pending || [], operations: result.operations || [], sampledAt: Date.now() });
      }
    } catch { /* Closing IPC cannot authorize a send. */ }
  }, []);
  useEffect(() => {
    alive.current = true;
    const invalidate = () => { epoch.current++; listEpoch.current++; };
    const off = window.electronAPI?.onAiOutboundChanged?.(refresh);
    void refresh();
    return () => { alive.current = false; invalidate(); off?.(); };
  }, [refresh]);
  useEffect(() => {
    setIndex(0); setVisited(new Set()); setConfirmed(null); setPreview(null); setError('');
    const modal = dialog.current;
    if (selectedId && !modal.open) modal.showModal();
    if (!selectedId && modal.open) modal.close();
  }, [selectedId]);
  useEffect(() => {
    const request = ++epoch.current;
    if (!selectedId) return;
    setLoading(true); setError(''); setPreview(null);
    window.electronAPI.aiOutboundGet({ previewId: selectedId, index }).then(result => {
      if (!alive.current || request !== epoch.current) return;
      if (!result?.ok || result.preview?.id !== selectedId || result.preview.destination === undefined) throw new Error(result?.error || tr('AI 发送预览已过期，请重新准备。'));
      setPreview(result.preview); setVisited(previous => new Set([...previous, index]));
    }).catch(failure => { if (alive.current && request === epoch.current) setError(failure.message); })
      .finally(() => { if (alive.current && request === epoch.current) setLoading(false); });
  }, [selectedId, index]);

  const usageNow = Math.max(usageClock, state.sampledAt ?? 0);
  const floatingOperations = state.operations.filter(item => item.status === 'running' ||
    (Number.isFinite(item.endedAt) && item.endedAt + FLOATING_USAGE_LINGER_MS > usageNow));
  const nextUsageExpiry = Math.min(...floatingOperations.filter(item => item.status !== 'running')
    .map(item => item.endedAt + FLOATING_USAGE_LINGER_MS));
  useEffect(() => {
    if (!Number.isFinite(nextUsageExpiry)) return;
    const timer = setTimeout(() => setUsageClock(Math.max(nextUsageExpiry, Date.now())), Math.max(0, nextUsageExpiry - Date.now()));
    return () => clearTimeout(timer);
  }, [nextUsageExpiry]);

  async function decide(decision) {
    if (!selectedId || busy) return;
    if (decision === 'send' && !canSend) return;
    setBusy(true); setError('');
    try {
      const result = await window.electronAPI.aiOutboundDecide({ previewId: selectedId,
        decision: decision === 'send' && analysisPlan ? 'send-analysis' : decision });
      if (!result?.ok) throw new Error(result?.error || tr('AI 发送确认失败。'));
      await refresh();
    } catch (failure) { if (alive.current) setError(failure.message); }
    finally { if (alive.current) setBusy(false); }
  }

  const inlineUsage = Boolean(usageTarget) || usagePlacement === 'inline';
  const usageOperations = inlineUsage ? state.operations : floatingOperations;
  const usageView = !usageHidden && usageOperations.length > 0 && <aside aria-label={tr('AI 发送与用量')} className={`${inlineUsage ? 'min-w-0 w-full' : 'fixed bottom-3 right-3 z-40 w-[min(24rem,calc(100vw-1.5rem))] shadow-lg'} flex min-h-0 flex-col rounded-xl border ${panel}`}>
    <div className="flex min-w-0 shrink-0 items-center"><button ref={usageToggle} type="button" aria-expanded={showUsage} aria-controls={usageBodyId} onClick={() => changeUsage(!showUsage)} className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-xs focus-visible:outline-2 focus-visible:outline-offset-2"><span className="min-w-0 break-words">{tr('AI 发送与用量')}</span><ChevronDown size={14} aria-hidden="true" className={`shrink-0 ${showUsage ? 'rotate-180' : ''}`} /></button>
      {showUsage && <button type="button" aria-label={tr('收起 AI 发送与用量')} onClick={() => { changeUsage(false); usageToggle.current?.focus({ preventScroll: true }); }} className="mr-1 shrink-0 rounded-lg p-2 focus-visible:outline-2 focus-visible:outline-offset-2"><X size={14} /></button>}</div>
    <div id={usageBodyId} hidden={!showUsage} className="min-h-0 max-h-[min(15rem,25vh)] space-y-3 overflow-y-auto break-words border-t border-slate-500/25 p-3">{showUsage && usageOperations.slice(-6).reverse().map(item => <OutboundUsage key={item.id} item={item} />)}</div>
  </aside>;
  return <>
    <dialog ref={dialog} aria-labelledby="ai-outbound-title" onCancel={event => { event.preventDefault(); void decide('cancel'); }}
      className={`m-auto w-[min(1000px,94vw)] max-h-[92vh] overflow-hidden rounded-xl border p-0 shadow-2xl backdrop:bg-black/60 ${panel}`}>
      {selected && <div className="flex max-h-[90vh] flex-col">
        <header className="flex shrink-0 items-center gap-3 border-b border-slate-500/30 p-4"><AlertTriangle className="text-amber-500" size={20} /><div className="min-w-0 flex-1"><h2 id="ai-outbound-title" className="font-semibold">{tr('确认 AI 发送预览')}</h2><p className="truncate text-xs opacity-70">{selected.title}</p></div><button type="button" disabled={busy} aria-label={tr('取消 AI 发送')} onClick={() => decide('cancel')}><X size={19} /></button></header>
        <div className="min-h-0 flex-1 overflow-y-auto space-y-3 p-4">
          <p className="text-sm leading-6">{analysisPlan
            ? tr('本次分析 · {0} 份材料 · 预计 {1} 个请求，初始分 {2} 批', { 0: analysisPlan.sourceCount, 1: analysisPlan.requestCount, 2: analysisPlan.initialBatchCount })
            : tr('请检查以下脱敏消息及接收方，确认后才会发送。')}</p>
          {logScope?.incidentCount > 0 && state.operations.some(item => item.id === selected.operationId && item.kind === 'analysis') &&
            <LogInlineAnalysisScope scope={logScope} isDark={isDark} />}
          {previewReady && <p className="break-words text-sm font-medium">{preview.destination ? tr('接收方：{0} · {1} · 模型 {2}', { 0: preview.destination.name, 1: preview.destination.host, 2: preview.destination.model }) : tr('接收方：内置 AI')}</p>}
          {selected.estimate && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-current/10 px-3 py-2 text-xs leading-5">
            {selected.estimate.reproduction && <strong className="break-all">{selected.estimate.reproduction}</strong>}
            {(!selected.estimate.reproduction || selected.estimate.scope!=='full') &&
              <strong>{selected.estimate.scope==='quick'?tr('快速抽样'):selected.estimate.scope==='focus'?tr('重点抽样'):selected.estimate.scope==='comparison'?tr('前后对比'):tr('全量分析')}</strong>}
            {selected.estimate.total>0&&<span>{tr('样本 {0} / {1}',{0:selected.estimate.included,1:selected.estimate.total})}</span>}
            {selected.estimate.comparison&&<span>{tr('基线 {0} 份 · 当前 {1} 份 · 可配对 {2} 组',{
              0:selected.estimate.comparison.before,1:selected.estimate.comparison.after,
              2:selected.estimate.comparison.comparable?selected.estimate.comparison.matched:0})}</span>}
            {selected.estimate.reused>0&&<span className="text-emerald-500">{tr('已复用 {0} 个通过校验的请求',{0:selected.estimate.reused})}</span>}
            <span>{tr('初步估算 {0}–{1} tokens，不含汇总及输出，实际费用以模型账单为准。',{0:selected.estimate.min,1:selected.estimate.max})}</span>
            {selected.estimate.costKey&&<AiRateEstimate key={selectedId} estimate={selected.estimate}/>}
          </div>}
          <p className="text-xs opacity-75">{analysisPlan
            ? tr('首批预览：{0} 个请求 · {1} KiB · 估算输入 {2} tokens · {3} 条消息已脱敏', { 0: selected.requestCount, 1: Math.ceil(selected.bytes / 1024), 2: selected.estimatedInputTokens, 3: selected.redactions })
            : tr('固定批次：{0} 个请求 · {1} KiB · 估算输入 {2} tokens · {3} 条消息已脱敏', { 0: selected.requestCount, 1: Math.ceil(selected.bytes / 1024), 2: selected.estimatedInputTokens, 3: selected.redactions })}</p>
          <p className="text-xs text-amber-500">{analysisPlan
            ? tr('自动脱敏可能遗漏敏感信息。请核对接收方和材料，下方仅展示首批请求。')
            : tr('自动脱敏不能保证识别所有敏感信息。请逐项检查；分块结果需要再次汇总时会生成新的预览，不会自动发送。')}</p>
          <nav className="wb-actions wb-compact"><button type="button" className={button} disabled={index === 0 || loading} onClick={() => setIndex(value => value - 1)} aria-label={tr('上一个请求')}><ChevronLeft size={15} /></button><span className="text-xs">{tr('请求 {0} / {1} · 已查看 {2}', { 0: index + 1, 1: selected.requestCount, 2: visited.size })}</span><button type="button" className={button} disabled={index + 1 === selected.requestCount || loading} onClick={() => setIndex(value => value + 1)} aria-label={tr('下一个请求')}><ChevronRight size={15} /></button></nav>
          {loading && <p className="flex items-center gap-2 text-sm"><Loader2 className="animate-spin" size={16} />{tr('正在读取完整发送预览…')}</p>}
          {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
          {preview?.selectedRequest && <>
            <p className="text-xs opacity-70">{tr('本请求：{0} KiB · {1} · 思考模式：{2}', { 0: Math.ceil(preview.selectedRequest.bytes / 1024), 1: preview.selectedRequest.parameters.stream ? tr('流式回复') : tr('完整回复'), 2: preview.selectedRequest.parameters.thinking ? tr('开启') : tr('关闭') })}</p>
            {preview.selectedRequest.messages.map((message, messageIndex) => <OutboundMessage key={`${selectedId}:${index}:${messageIndex}`} message={message} number={messageIndex+1} panel={panel}/>)}
          </>}
        </div>
        <footer className="shrink-0 border-t border-slate-500/30 p-4 space-y-3">
          {analysisPlan ? <p className="text-xs leading-5" id="ai-analysis-consent">
            {tr('仅授权本次分析。确认后将向上述模型自动分批发送所选材料并汇总，可随时取消后续请求。')}
            {analysisPlan.needsSummary && <span className="ml-1">{tr('汇总可能产生额外用量。')}</span>}
          </p> : <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={confirmed === selectedId} disabled={visited.size !== selected.requestCount || busy || !previewReady} onChange={event => setConfirmed(event.target.checked ? selectedId : null)} />{tr('我已检查本批次的所有请求，同意发送上述完整脱敏内容。')}</label>}
          <div className="wb-actions justify-end">
            <button type="button" className={button} disabled={busy} onClick={() => decide('cancel')}>{tr('取消，不发送')}</button>
            <button type="button" className="wb-btn wb-primary" disabled={!canSend} aria-describedby={analysisPlan ? 'ai-analysis-consent' : undefined} onClick={() => decide('send')}>
              <Send size={15} />{analysisPlan ? tr('确认并开始分析') : tr('明确发送本批次')}
            </button>
          </div>
        </footer>
      </div>}
    </dialog>
    {usageTarget ? createPortal(usageView, usageTarget) : usageView}
  </>;
}

// Bound layout cost for large frozen requests. Navigation never changes the
// reviewed request body, its identifier or the batch confirmation rules.
function OutboundMessage({message,number,panel}) {
  const [part,setPart]=useState(0);
  const view=plainTextWindow(message.content,part,32768);
  return <section className="min-w-0 space-y-1">
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <h3 className="mr-auto font-semibold">{message.role}</h3>
      {view.count>1&&<>
        <button type="button" disabled={!view.part} onClick={()=>setPart(view.part-1)} className="underline disabled:opacity-40">{tr('上一段文本')}</button>
        <span role="status">{tr('显示片段 {0}/{1}；不是原文行号。',{0:view.part+1,1:view.count})}</span>
        <button type="button" disabled={view.part+1===view.count} onClick={()=>setPart(view.part+1)} className="underline disabled:opacity-40">{tr('下一段文本')}</button>
      </>}
    </div>
    <textarea key={view.part} readOnly aria-label={tr('发送消息 {0}',{0:number})} value={view.text}
      className={`min-h-28 max-h-72 w-full resize-y rounded-lg border p-3 font-mono text-xs leading-5 ${panel}`}/>
  </section>;
}

function OutboundUsage({ item }) {
  useLocale();
  const usage = item.usage || {};
  const status = { running: tr('进行中'), completed: tr('已完成'), failed: tr('失败'), cancelled: tr('已取消') }[item.status];
  return <div className="text-xs space-y-1"><p className="font-medium">{item.title} · {status}</p><p className="opacity-70">{item.stage}</p>{usage.observedRequests > 0 && <p>{tr('已报告实际用量：输入 {0} / 输出 {1} / 合计 {2} tokens（{3}/{4} 请求）', { 0: usage.actual?.inputTokens, 1: usage.actual?.outputTokens, 2: usage.actual?.totalTokens, 3: usage.observedRequests, 4: usage.sentRequests })}</p>}{!usage.complete && <p className="opacity-70">{tr('完整实际用量不可用；预览输入估算 {0} tokens，不代表实际扣费。', { 0: usage.estimatedInputTokens || 0 })}</p>}</div>;
}
