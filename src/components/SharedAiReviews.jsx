import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, RefreshCw, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

// Both windows resolve the same ID in the main process. No prompt, transcript,
// authorization token or device request is attached to the navigation event.
export default function SharedAiReviews({ theme, active = true, logs = false, onLocate, onRecheck, onReport, triggerClassName }) {
  useLocale();
  const modal = useRef(null), revision = useRef(0);
  const [list, setList] = useState(null), [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [confirm, setConfirm] = useState('');
  const button = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs disabled:opacity-40 ' + theme.button.secondary;
  function close() {
    revision.current++;
    modal.current?.close();
    setDetail(null); setList(null); setConfirm(''); setBusy(false);
  }
  async function load(target, refresh = false) {
    const ticket = ++revision.current;
    setBusy(true); setError(''); setConfirm('');
    if (!modal.current.open) modal.current.showModal();
    try {
      const data = refresh ? await window.electronAPI.aiReviewList() : null;
      if (ticket !== revision.current) return;
      if (data && !data.ok) throw new Error(data.error);
      if (data) setList(data);
      const pick = target || (data?.items.length ? { id:data.items[0].id } : null);
      if (!pick) { setDetail(null); return; }
      const next = await window.electronAPI.aiReviewOpen(pick);
      if (ticket !== revision.current) return;
      if (!next.ok) throw new Error(next.error);
      setDetail(next);
    } catch (failure) {
      if (ticket === revision.current) { setDetail(null); setError(failure.message); }
    } finally { if (ticket === revision.current) setBusy(false); }
  }
  useEffect(() => {
    if (!active) return;
    let live = true;
    const dialog = modal.current;
    const invalidate = () => { revision.current++; };
    const receive = async () => {
      const response = await window.electronAPI?.aiReviewTake?.().catch(() => null);
      if (live && response?.ok && response.target) void load(response.target, true);
    };
    const off = window.electronAPI?.onAiReviewAvailable?.(receive);
    // Defer consuming the one-shot target until strict-mode mount stabilizes.
    queueMicrotask(() => { if (live) void receive(); });
    return () => { live = false; off?.(); invalidate(); dialog?.close(); };
  }, [active]);
  const record = detail?.record, evidence = detail?.evidence;
  const target = record && { id:record.id, ...(evidence && { ref:evidence.ref }) };
  async function act(action) {
    const ticket = ++revision.current;
    setBusy(true); setError('');
    try {
      const result = await window.electronAPI[action](action === 'aiReviewJump' ? target : { id:record.id });
      if (ticket !== revision.current) return;
      if (!result.ok) throw new Error(result.error);
      if (action === 'aiReviewJump') close();
      else await load(action === 'aiReviewRemove' ? null : target,true);
    } catch (failure) { if (ticket === revision.current) setError(failure.message); }
    finally { if (ticket === revision.current) setBusy(false); }
  }
  const origin = item => item.origin === 'logs' ? tr('AI 日志助手') : tr('AI 中心');
  return <>
    <button type="button" className={triggerClassName || button} onClick={() => load(null,true)} title={tr('共享分析')} aria-label={tr('共享分析')}>
      <BookOpen size={logs ? 14 : 16} aria-hidden="true"/><span>{tr('共享分析')}</span>
    </button>
    <dialog ref={modal} aria-label={tr('共享分析')} onCancel={event => { event.preventDefault(); close(); }}
      className={'m-auto w-[min(980px,94vw)] max-h-[87vh] overflow-y-auto rounded-xl border p-4 text-sm shadow-xl backdrop:bg-black/55 ' + theme.card}>
      <div className="flex flex-wrap items-center gap-2">
        <strong className="mr-auto text-base">{tr('共享分析')}</strong>
        <button type="button" className={button} disabled={busy} onClick={() => load(null,true)}><RefreshCw size={13} className={busy ? 'animate-spin' : ''}/>{tr('刷新')}</button>
        <button type="button" className={button} aria-label={tr('关闭')} onClick={close}><X size={14}/></button>
      </div>
      <p className={'mb-3 mt-1 text-xs leading-5 ' + theme.textMuted}>{tr('只读查看，不调用模型。跨窗口仅传递引用，重新分析需要再次确认发送。')}</p>
      {error && <p role="alert" className="my-2 break-all text-red-500">{error}</p>}
      {list?.skipped > 0 && <p className="my-2 text-amber-600">{tr('{0} 份历史材料无法读取，原文件已保留。',{0:list.skipped})}</p>}
      {busy && !list && <p role="status">{tr('正在整理本机分析记录…')}</p>}
      {list && !list.items.length && <p className="py-10 text-center">{tr('暂无可查看的分析记录')}</p>}
      {!!list?.items.length && <div className="grid min-w-0 gap-4 sm:grid-cols-[minmax(180px,28%)_minmax(0,1fr)]">
        <nav className="max-h-44 space-y-1 overflow-auto sm:max-h-[65vh]">
          {list.items.map(item => <button type="button" key={item.id} disabled={busy} onClick={() => load({id:item.id})}
            className={'block w-full rounded-lg border p-2 text-left text-xs ' + (record?.id === item.id ? 'border-emerald-500/60 bg-emerald-500/10' : 'border-transparent hover:bg-current/5')}>
            <span className="block truncate font-medium">{item.name || origin(item)}</span>
            <span className={'mt-1 block truncate ' + theme.textMuted}>{origin(item)} · {new Date(item.createdAt).toLocaleDateString()}</span>
          </button>)}
        </nav>
        {record && <article className="min-w-0 space-y-3 break-words text-xs">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">{origin(record)} · {tr('已完成')}</h3>
            <p className={'break-all font-mono ' + theme.textMuted}>{record.id}</p>
            <p>{record.model.source === 'builtin' ? tr('内置 AI') : record.model.model || tr('历史模型未知')} · {tr('材料 {0}/{1}', {0:record.range.count,1:record.range.total})}
              {record.range.bytes != null && ' · ' + (record.range.bytes/1024).toFixed(1) + ' KiB'}{record.range.partial && ' · ' + tr('局部范围')}</p>
            {['unavailable','changed'].includes(detail.modelStatus) && <p role="status" className="text-amber-600">{tr('原模型已变更或不可用。请在工具管理中核对模型后刷新，不会自动切换服务。')}</p>}
          </div>
          <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-current/5 p-3 font-sans leading-5">{record.conclusion}</pre>
          {detail.missing ? <p role="status" className="text-amber-600">{tr('原文缺失，已保留历史结论。未重新采集。')}</p> :
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <strong className="mr-auto">{evidence.ref} · {evidence.index + 1}/{evidence.count}</strong>
                {['previous','next'].map(direction => <button key={direction} type="button" className={button} disabled={busy || !evidence[direction]}
                  onClick={() => load({id:record.id,ref:evidence[direction]})}>{direction === 'previous' ? tr('上条证据') : tr('下条证据')}</button>)}
              </div>
              <pre className={'max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-lg border p-3 ' + theme.input}>{evidence.text}</pre>
              {evidence.total > 16384 && <div className="flex flex-wrap items-center gap-2">
                <span>{evidence.offset + 1}–{evidence.offset + evidence.text.length} / {evidence.total}</span>
                <button type="button" disabled={busy || !evidence.offset} className={button} onClick={() => load({...target,offset:evidence.offset-16384})}>{tr('上一页')}</button>
                <button type="button" disabled={busy || evidence.offset+16384 >= evidence.total} className={button} onClick={() => load({...target,offset:evidence.offset+16384})}>{tr('下一页')}</button>
              </div>}
            </div>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={button} onClick={() => act('aiReviewJump')}><ArrowUpRight size={14}/>{logs ? tr('在 AI 中心查看') : tr('在日志助手查看')}</button>
            {onReport && detail.historyId && <button type="button" disabled={busy} className={button} onClick={() => {close();onReport(detail.historyId);}}>{tr('只读打开原报告')}</button>}
            {onLocate && evidence?.sourceIdentity && <button type="button" disabled={busy} className={button} onClick={() => {close();onLocate(evidence);}}>{tr('定位原日志')}</button>}
            {onRecheck && evidence?.sourceIdentity && detail.modelStatus === 'current' && <button type="button" disabled={busy} className={button} onClick={() => {close();onRecheck(evidence);}}>{tr('核对并重新分析本条')}</button>}
            <button type="button" disabled={busy} className={button} onClick={() => setConfirm(detail.saved ? 'aiReviewRemove' : 'aiReviewSave')}>{detail.saved ? tr('移除独立保存') : tr('独立保存结论')}</button>
          </div>
          {confirm && <div className="space-y-2 rounded-lg border border-current/15 p-3">
            <p>{detail.saved ? tr('仅移除单独保存的结论，原始会话与报告不变。') : tr('结论可能含敏感信息。仅保存到本机，不复制原始日志和发送授权。')}</p>
            <button type="button" disabled={busy} className={button} onClick={() => act(confirm)}>{tr('确认')}</button>
            <button type="button" disabled={busy} className={button} onClick={() => setConfirm('')}>{tr('取消')}</button>
          </div>}
        </article>}
      </div>}
    </dialog>
  </>;
}
