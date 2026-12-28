import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowUpRight, BookOpen, Bookmark, ChevronLeft, ChevronRight, FileText, MapPin, RefreshCw, Search, Sparkles, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import './LogLibraryDialogs.css';
import './SharedAiReviews.css';

const origin = item => item.origin === 'logs' ? tr('AI 日志助手') : tr('AI 中心');

const ReviewList = memo(function ReviewList({ items, selected, busy, onPick }) {
  const locale = useLocale();
  const date = useMemo(() => new Intl.DateTimeFormat(locale, { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' }), [locale]);
  return <nav className="log-review-list" aria-label={tr('共享分析')}>
    {items.map(item => <button type="button" key={item.id} disabled={busy} aria-pressed={selected === item.id}
      onClick={() => onPick(item.id)} title={item.name || origin(item)}>
      <strong className="line-clamp-2">{item.name || origin(item)}</strong>
      <span>{item.origin === 'logs' ? tr('日志助手') : tr('AI 中心')}
        {item.saved && <Bookmark size={12} aria-label={tr('已保存')}/>}
        <time>{date.format(new Date(item.createdAt))}</time>
      </span>
    </button>)}
    {!items.length && <div className="log-vault-blank">{tr('没有匹配的分析记录')}</div>}
  </nav>;
});

function ReviewEvidence({ record, evidence, load, busy }) {
  useLocale();
  if (!evidence) return <p role="status" className="log-review-warning">{tr('原文缺失，已保留历史结论。未重新采集。')}</p>;
  const target = {id:record.id, ref:evidence.ref};
  return <section className="log-review-evidence">
    <div className="log-review-line">
      <FileText size={15}/><strong>{tr('证据原文')}</strong>
      <span className="log-vault-badge truncate" title={evidence.ref}>{evidence.ref}</span>
      <div className="log-evidence-pager">
        <button type="button" className="wb-icon-btn wb-ghost" aria-label={tr('上条证据')} title={tr('上条证据')}
          disabled={busy || !evidence.previous} onClick={() => load({id:record.id,ref:evidence.previous})}><ChevronLeft/></button>
        <span>{evidence.index + 1} / {evidence.count}</span>
        <button type="button" className="wb-icon-btn wb-ghost" aria-label={tr('下条证据')} title={tr('下条证据')}
          disabled={busy || !evidence.next} onClick={() => load({id:record.id,ref:evidence.next})}><ChevronRight/></button>
      </div>
    </div>
    <pre key={evidence.ref + ':' + evidence.offset} tabIndex={0}>{evidence.text}</pre>
    {evidence.total > 16384 && <div className="flex flex-wrap items-center gap-2">
      <span>{evidence.offset + 1}–{evidence.offset + evidence.text.length} / {evidence.total}</span>
      <button type="button" disabled={busy || !evidence.offset} className="wb-btn" onClick={() => load({...target,offset:evidence.offset-16384})}>{tr('上一页')}</button>
      <button type="button" disabled={busy || evidence.offset+16384 >= evidence.total} className="wb-btn" onClick={() => load({...target,offset:evidence.offset+16384})}>{tr('下一页')}</button>
    </div>}
  </section>;
}

// Both windows resolve the same ID in the main process. No prompt, transcript,
// authorization token or device request is attached to the navigation event.
export default function SharedAiReviews({ theme, active = true, logs = false, onLocate, onRecheck, onReport, triggerClassName }) {
  const locale = useLocale();
  const modal = useRef(null), revision = useRef(0);
  const [list, setList] = useState(null), [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [confirm, setConfirm] = useState('');
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('');
  const [reading, setReading] = useState(false);
  const needle = search.trim().toLowerCase();
  const items = useMemo(() => {
    void locale;
    return list?.items.filter(item => (!source || item.origin === source)
      && (!needle || (item.name || origin(item)).toLowerCase().includes(needle))) || [];
  }, [list, needle, source, locale]);
  function resetView() {
    setSearch(''); setSource(''); setReading(false); setConfirm('');
  }
  function close() {
    revision.current++;
    modal.current?.close();
    setDetail(null); setList(null); setBusy(false);
    resetView();
  }
  const load = useCallback(async (target, refresh = false, keep = false) => {
    const ticket = ++revision.current;
    setBusy(true); setError(''); setConfirm('');
    if (!modal.current.open) modal.current.showModal();
    try {
      const data = refresh ? await window.electronAPI.aiReviewList() : null;
      if (ticket !== revision.current) return;
      if (data && !data.ok) throw new Error(data.error);
      if (data) setList(data);
      const pick = target && (!keep || data?.items.some(item => item.id === target.id)) ? target
        : data?.items.length ? { id:data.items[0].id } : null;
      if (!pick) { setDetail(null); return; }
      const next = await window.electronAPI.aiReviewOpen(pick);
      if (ticket !== revision.current) return;
      if (!next.ok) throw new Error(next.error);
      setDetail(next);
    } catch (failure) {
      if (ticket === revision.current) { setDetail(null); setError(failure.message); }
    } finally { if (ticket === revision.current) setBusy(false); }
  }, []);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const dialog = modal.current;
    const invalidate = () => { revision.current++; };
    const receive = async () => {
      const response = await window.electronAPI?.aiReviewTake?.().catch(() => null);
      if (live && response?.ok && response.target) {
        resetView();
        setReading(true);
        void load(response.target, true);
      }
    };
    const off = window.electronAPI?.onAiReviewAvailable?.(receive);
    // Defer consuming the one-shot target until strict-mode mount stabilizes.
    queueMicrotask(() => { if (live) void receive(); });
    return () => { live = false; off?.(); invalidate(); dialog?.close(); };
  }, [active, load]);
  const record = detail?.record, evidence = detail?.evidence;
  const target = record && { id:record.id, ...(evidence && { ref:evidence.ref }) };
  const current = useMemo(() => record && items.some(item => item.id === record.id), [items, record]);
  const previous = target && { ...target, offset:evidence?.offset || 0 };
  const pick = useCallback(id => {
    setReading(true);
    setConfirm('');
    if (record?.id !== id) void load({id});
  }, [record?.id,load]);
  async function act(action) {
    const ticket = ++revision.current;
    setBusy(true); setError('');
    try {
      const result = await window.electronAPI[action](action === 'aiReviewJump' ? target : { id:record.id });
      if (ticket !== revision.current) return;
      if (!result.ok) throw new Error(result.error);
      if (action === 'aiReviewJump') close();
      else await load(previous, true, true);
    } catch (failure) { if (ticket === revision.current) setError(failure.message); }
    finally { if (ticket === revision.current) setBusy(false); }
  }
  function cancel(event) {
    event.preventDefault();
    if (confirm && !busy) setConfirm('');
    else if (reading && window.matchMedia('(max-width:760px)').matches) setReading(false);
    else close();
  }
  return <>
    <button type="button" className={triggerClassName || 'wb-btn'} onClick={() => { resetView(); void load(null,true); }}
      title={tr('共享分析')} aria-label={tr('共享分析')}>
      <BookOpen size={logs ? 14 : 16} aria-hidden="true"/><span>{tr('共享分析')}</span>
    </button>
    {createPortal(<dialog ref={modal} aria-label={tr('共享分析')} onCancel={cancel}
      className="log-vault log-reviews" data-dark={isDarkTheme(theme)} data-reading={reading && !!current}>
      <header className="log-vault-head">
        <span className="log-vault-icon"><BookOpen/></span>
        <h2>{tr('共享分析')}</h2>
        <button type="button" className="wb-btn wb-compact wb-ghost" disabled={busy} onClick={() => load(previous,true,true)}>
          <RefreshCw size={14} className={busy ? 'motion-safe:animate-spin' : ''}/>{tr('刷新')}
        </button>
        <button type="button" className="wb-icon-btn wb-ghost" aria-label={tr('关闭')} onClick={close}><X/></button>
      </header>
      {error && <p role="alert" className="log-vault-feedback log-review-warning">{error}</p>}
      {list?.skipped > 0 && <p className="log-review-warning">{tr('{0} 份历史材料无法读取，原文件已保留。',{0:list.skipped})}</p>}
      {busy && !list && <div className="log-vault-blank" role="status">{tr('正在整理本机分析记录…')}</div>}
      {list && !list.items.length && <div className="log-vault-blank"><BookOpen size={26}/>{tr('暂无可查看的分析记录')}</div>}
      {!!list?.items.length && <div className="log-review-grid">
        <div className="log-review-index">
          <div className="log-vault-search">
            <Search/>
            <input autoFocus aria-label={tr('搜索分析标题')} placeholder={tr('搜索分析标题')} value={search} maxLength={128}
              onChange={event => { setSearch(event.target.value); setConfirm(''); }} />
            {search && <button type="button" aria-label={tr('清空搜索')} className="wb-icon-btn wb-ghost" onClick={() => setSearch('')}><X/></button>}
          </div>
          <div className="log-vault-tabs" role="group" aria-label={tr('分析来源')}>
            {[['',tr('全部')],['logs',tr('日志助手')],['workspace',tr('AI 中心')]].map(([key,name]) =>
              <button key={key} type="button" aria-pressed={source === key} onClick={() => { setSource(key); setConfirm(''); }}>{name}</button>)}
          </div>
          <ReviewList items={items} selected={record?.id} busy={busy} onPick={pick}/>
        </div>
        {!current ? <div className="log-vault-blank">{busy ? tr('处理中…') : tr('选择一份分析查看详情')}</div> :
          <article className="log-review-detail" key={record.id}>
            <div className="log-review-body">
              <button type="button" className="wb-btn wb-compact wb-ghost log-review-back"
                onClick={() => { setReading(false); setConfirm(''); }}><ArrowLeft/>{tr('返回分析列表')}</button>
              <h3>{record.name || origin(record)}</h3>
              <p className="log-review-meta">{origin(record)} · {new Date(record.createdAt).toLocaleString(locale)} · {record.model.source === 'builtin' ? tr('内置 AI') : record.model.model || tr('历史模型未知')}</p>
              <details className="log-review-info">
                <summary>{tr('分析详情')} · {tr('材料 {0}/{1}', {0:record.range.count,1:record.range.total})}
                  {record.range.bytes != null && ' · ' + (record.range.bytes/1024).toFixed(1) + ' KiB'}
                  {record.range.partial && ' · ' + tr('局部范围')}</summary>
                <code>{record.id}</code>
              </details>
              {['unavailable','changed'].includes(detail.modelStatus) && <p role="status" className="log-review-warning">
                {tr('原模型已变更或不可用。请在工具管理中核对模型后刷新，不会自动切换服务。')}
              </p>}
              <section className="log-review-conclusion">
                <strong>{tr('分析结论')}</strong>
                <pre tabIndex={0}>{record.conclusion}</pre>
              </section>
              <ReviewEvidence record={record} evidence={evidence} busy={busy} load={load}/>
            </div>
            <footer className="log-review-tools wb-compact">
              {confirm ? <>
                <p>{detail.saved ? tr('仅移除单独保存的结论，原始会话与报告不变。') : tr('结论可能含敏感信息。仅保存到本机，不复制原始日志和发送授权。')}</p>
                <button type="button" disabled={busy} className="wb-btn wb-ghost ms-auto" onClick={() => setConfirm('')}>{tr('取消')}</button>
                <button type="button" disabled={busy} className={detail.saved ? 'wb-btn wb-danger' : 'wb-btn wb-primary'} onClick={() => act(confirm)}>{tr('确认')}</button>
              </> : <>
                <button type="button" disabled={busy} className="wb-btn wb-ghost" onClick={() => setConfirm(detail.saved ? 'aiReviewRemove' : 'aiReviewSave')}>
                  <Bookmark/>{detail.saved ? tr('移除独立保存') : tr('独立保存结论')}
                </button>
                {onReport && detail.historyId && <button type="button" disabled={busy} className="wb-btn" onClick={() => {close();onReport(detail.historyId);}}>{tr('只读打开原报告')}</button>}
                {onLocate && evidence?.sourceIdentity && <button type="button" disabled={busy} className="wb-btn" onClick={() => {close();onLocate(evidence);}}><MapPin/>{tr('定位原日志')}</button>}
                {onRecheck && evidence?.sourceIdentity && detail.modelStatus === 'current' && <button type="button" disabled={busy} className="wb-btn"
                  onClick={() => {close();onRecheck(evidence);}}><Sparkles/>{tr('核对并重新分析本条')}</button>}
                <button type="button" disabled={busy} className="wb-btn wb-primary" onClick={() => act('aiReviewJump')}>
                  <ArrowUpRight/>{logs ? tr('在 AI 中心查看') : tr('在日志助手查看')}
                </button>
              </>}
            </footer>
          </article>}
      </div>}
      <p className="log-vault-feedback log-review-note">{tr('只读查看，不调用模型。跨窗口仅传递引用，重新分析需要再次确认发送。')}</p>
    </dialog>, document.body)}
  </>;
}
