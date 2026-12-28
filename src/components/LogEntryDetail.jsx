import { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, ChevronRight, Clock3, Copy, FileCode2, FileText, Filter, Sparkles, Terminal, WrapText, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { trapAppMessageFocus } from '../shared/appMessageDialog.js';
import { logEntryTimestamp } from '../shared/logWorkbenchModel.js';
import { logClockLabel, logTimeText } from '../shared/logTimeLabels.js';
import { logListPreview } from '../shared/logSessionSnapshot.js';
import LogBridgeActions from './LogBridgeActions.jsx';
import './LogEntryDetail.css';

export default function LogEntryDetail({ entry, context = [], bridgeRows, deviceId, scopeLabel = '', onClose, onFilter, onTimeWindow, onAnalyze, onMark, busy = false, theme, wrap: preferredWrap, onWrapChange, temporary = false }) {
  useLocale(); const dialog = useRef(null), [localWrap, setLocalWrap] = useState(true), [contextOpen, setContextOpen] = useState(temporary), [message, setMessage] = useState('');
  const wrap = preferredWrap ?? localWrap;
  useEffect(() => {
    if (!entry) return;
    const element = dialog.current, previous = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [entry]);
  useEffect(() => {
    if (!contextOpen) return;
    const list = dialog.current?.querySelector('.log-detail-neighbors');
    const anchor = list?.querySelector('[aria-current="true"]');
    if (!anchor) return;
    list.scrollTop = anchor.offsetTop - Math.max(0, (list.clientHeight - anchor.offsetHeight) / 2);
    list.scrollIntoView({ block: 'nearest' });
  }, [contextOpen, entry]);
  if (!entry) return null;
  const sourceTime = logEntryTimestamp(entry), received = logEntryTimestamp(entry, 'received');
  const filter = (field, value) => { onFilter?.({ field, value, mode: 'include' }); onClose(); };
  const pkg = entry.pkg || entry.processName || '';
  const heading = temporary ? tr('临时日志上下文') : tr('日志原文详情');
  async function locateSource() {
    const rows = context.slice(0, 11);
    const selected = rows.findIndex(row => row === entry || (entry.id != null && row.id === entry.id));
    if (selected < 0) rows.unshift(entry);
    else rows[selected] = entry;
    const text = rows.map(row => logListPreview(row.raw, row === entry ? 16384 : 4096).text).join('\n');
    try {
      const result = await window.electronAPI.logIde(text);
      setMessage(result?.ok ? '' : tr('操作失败，请重试'));
    } catch { setMessage(tr('操作失败，请重试')); }
  }
  async function copyOriginal() {
    try {
      await navigator.clipboard.writeText(entry.raw);
      setMessage(tr('原文已复制，未修改日志。'));
    } catch {
      setMessage(tr('复制失败，请手动选择原文复制。'));
    }
  }
  function chip(field, label, value, action) {
    return <button type="button" className="log-detail-chip" disabled={!onFilter} aria-label={action} title={action}
      onClick={() => filter(field, value)}>
      <span>{label}</span><strong className="truncate">{value}</strong>
    </button>;
  }
  const origin = [scopeLabel, entry.fileName && (entry.fileName + (entry.lineNumber ? ':' + entry.lineNumber : ''))].filter(Boolean).join(' · ');
  return <dialog ref={dialog} aria-label={heading} onKeyDown={trapAppMessageFocus} onCancel={event => { event.preventDefault(); onClose(); }}
    className="log-detail m-auto rounded-2xl border p-0 shadow-2xl backdrop:bg-black/55">
    <header className="log-detail-header">
      <span className="log-detail-symbol"><FileText size={19} /></span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h3 className="text-base font-semibold">{heading}</h3>
          {entry.level && <span className="log-detail-level" data-level={entry.level} title={tr('级别')}>{entry.level}</span>}
        </div>
        {origin && <p className="truncate" title={origin}>{origin}</p>}
      </div>
      <button type="button" autoFocus aria-label={temporary ? tr('返回原视图') : tr('关闭日志详情')} onClick={onClose}
        className={temporary ? 'wb-btn wb-ghost' : 'wb-icon-btn wb-ghost'}><X size={18} />{temporary && tr('返回原视图')}</button>
    </header>
    <div className="log-detail-body">
      {temporary && <p className="log-detail-notice">{tr('原日志被当前筛选隐藏。关闭这里会保留原筛选与视图。')}</p>}
      <div className="log-detail-times">
        {sourceTime.value !== null && <span>{logClockLabel(sourceTime.basis)} <time>{logTimeText(sourceTime.value, sourceTime.reliableDate)}</time></span>}
        {received.value !== null && <span>{tr('本机接收时间')} <time>{logTimeText(received.value)}</time></span>}
        {sourceTime.value === null && received.value === null && <span>{tr('时间未知')}</span>}
      </div>
      {!temporary && (pkg || entry.tag || Number.isSafeInteger(entry.pid)) && <div className="log-detail-filters" role="group" aria-label={tr('筛选')}>
        <span><Filter size={13}/>{tr('筛选')}</span>
        {pkg && chip('pkg', tr('应用'), pkg, tr('按应用筛选 {0}', { 0: pkg }))}
        {entry.tag && chip('tag', 'Tag', entry.tag, tr('按 Tag 筛选 {0}', { 0: entry.tag }))}
        {Number.isSafeInteger(entry.pid) && chip('pid', 'PID', entry.pid, tr('按 PID 筛选 {0}', { 0: entry.pid }))}
      </div>}
      <div className="log-detail-code">
        <div className="log-detail-tools wb-compact">
          <strong><Terminal size={15}/>{tr('原始日志')}</strong>
          <button type="button" className="wb-btn wb-ghost" aria-pressed={wrap}
            onClick={() => onWrapChange ? onWrapChange(!wrap) : setLocalWrap(!wrap)}>
            <WrapText size={14}/>{tr('原文自动换行')}
          </button>
          <button type="button" className="wb-btn wb-ghost" onClick={copyOriginal}><Copy size={14}/>{tr('复制原文')}</button>
        </div>
        <pre tabIndex={0} className={wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'}>{entry.raw}</pre>
      </div>
      <div className="log-detail-nearby wb-compact">
        {!!context.length && <button type="button" className="log-detail-expand" aria-expanded={contextOpen}
          aria-controls="log-detail-neighbors" onClick={() => setContextOpen(!contextOpen)}>
          <ChevronRight size={15} />{tr('查看冻结的相邻上下文')}<span>{Math.min(context.length, 11)}</span>
        </button>}
        {onTimeWindow && <button type="button" onClick={() => { onClose(); onTimeWindow(entry); }} className="wb-btn wb-ghost">
          <Clock3 size={14} />{tr('查看前后30秒')}
        </button>}
      </div>
      {!!context.length && <div id="log-detail-neighbors" hidden={!contextOpen} className="log-detail-neighbors">
        {contextOpen && context.slice(0, 11).map((row, index) => {
          const current = row === entry || (entry.id != null && row.id === entry.id && row.raw === entry.raw);
          return <pre key={index} aria-current={current ? 'true' : undefined}>{temporary ? logListPreview(row.raw).text : row.raw}</pre>;
        })}
      </div>}
    </div>
    {message && <p role="status" className="log-detail-feedback">{message}</p>}
    <footer className="log-detail-actions">
      {window.electronAPI?.logBridge ? <LogBridgeActions rows={bridgeRows?.length ? bridgeRows : context.length ? context : [entry]}
        sourceLabel={entry.fileName || scopeLabel} deviceId={deviceId || entry.deviceId} onSource={locateSource}
        partial theme={theme} className="log-detail-bridge wb-compact"/>
        : <button type="button" onClick={locateSource} className="wb-btn wb-ghost"><FileCode2 size={14}/>{tr('定位源码')}</button>}
      {!temporary && <div className="log-detail-primary">
        <button type="button" disabled={busy || !onMark} onClick={() => onMark(entry)} className="wb-btn wb-outline">
          <BookmarkPlus size={15}/>{tr('标记此问题')}
        </button>
        <button type="button" disabled={busy || !onAnalyze} onClick={() => onAnalyze(context.length ? context : [entry])} className="wb-btn wb-primary">
          <Sparkles size={15}/>{tr('分析这段上下文')}
        </button>
      </div>}
    </footer>
  </dialog>;
}
