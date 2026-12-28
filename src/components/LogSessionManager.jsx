import { tr, useLocale, getLocale } from '../shared/i18n';
import { useMemo, useRef, useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { History, Save, Search, GitCompare, X } from 'lucide-react';
import SelectMenu from './SelectMenu';
import { filterLogSessions } from '../shared/logMarkers';
import { freezeLogSnapshot, saveBeforeRestore } from '../shared/logSessionWorkflow';
import LogSessionComparison from './LogSessionComparison';
import LogSessionList from './LogSessionList.jsx';
import './LogLibraryDialogs.css';
import './LogSessions.css';

export default function LogSessionManager({ isDark, disabled = false, canRestore = !disabled, sourceIdentity, getSnapshot, onRestore, onSaved, onMessage, entryCount, truncated, markerCount = 0, hasUnsaved = false, defaultName = '', portalDialog = false, returnFocus, historyTrigger, onHistoryChanged }) {
  const locale = useLocale();
  const [mode, setMode] = useState('');
  const [name, setName] = useState('');
  const [sessions, setSessions] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [query, setQuery] = useState('');
  const [period, setPeriod] = useState('all');
  const [action, setAction] = useState('');
  const [comparison, setComparison] = useState(null);
  const [compareId, setCompareId] = useState('');
  const dialogRef = useRef(null);
  const epoch = useRef(0), activeRequest = useRef(''), alive = useRef(true), flight = useRef(false);
  const currentSource = useRef(sourceIdentity);
  useLayoutEffect(() => { currentSource.current = sourceIdentity; }, [sourceIdentity]);
  const [matches, setMatches] = useState(null);
  const term = query.trim().slice(0,128);
  const searching = mode === 'history' && !busy && !!term && matches?.term !== term;
  const baseline = useMemo(() => compareId ? sessions.find(item => item.id === compareId) : null, [compareId, sessions]);
  const visibleSessions = useMemo(() => {
    void locale;
    if (mode !== 'history') return [];
    return matches?.term === term && matches.items
      ? filterLogSessions(matches.items, '', period) : filterLogSessions(sessions, term, period);
  }, [matches, sessions, term, period, locale, mode]);
  useEffect(() => {
    if (!searching) return;
    let current = true, sent = false;
    const requestId = crypto.randomUUID();
    const timer = setTimeout(async () => {
      try {
        sent = true;
        const result = await window.electronAPI.logSessionList({ requestId, keyword:term });
        if (!current) return;
        if (!result?.ok) throw Error();
        setMatches({term,items:result.sessions});
        if (result.errors?.length) setError(tr('{0} 个会话文件无法读取，其余会话仍可打开', {0:result.errors.length}));
      } catch {
        if (current) {
          setMatches({term,items:null});
          setError(tr('会话检索失败，请重试。'));
        }
      } finally { sent = false; }
    }, 320);
    return () => {
      current = false;
      clearTimeout(timer);
      if (sent) void window.electronAPI.logSessionCancel?.({requestId});
    };
  }, [searching, term]);
  const button = 'wb-btn';
  const trigger = portalDialog ? 'flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-xs hover:bg-slate-400/10 disabled:opacity-40' : `${button} flex items-center gap-1`;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (mode && !dialog?.open) dialog?.showModal();
    if (!mode && dialog?.open) {
      dialog.close();
      if (portalDialog) returnFocus?.();
    }
  }, [mode, portalDialog, returnFocus]);
  useEffect(() => {
    alive.current = true;
    const lifetime = epoch;
    return () => { alive.current = false; lifetime.current++; if (activeRequest.current) void window.electronAPI.logSessionCancel?.({ requestId: activeRequest.current }); };
  }, []);
  const close = () => {
    epoch.current++; flight.current = false;
    if (activeRequest.current) void window.electronAPI.logSessionCancel?.({ requestId: activeRequest.current });
    activeRequest.current = ''; setBusy(false); setMode('');
  };
  const suggestedName = () => String(defaultName || tr('日志分析 {0}', { 0: new Date().toLocaleString(getLocale()) })).slice(0, 80);

  async function openHistory() {
    if (flight.current) return;
    const ticket = ++epoch.current, requestId = crypto.randomUUID();
    flight.current = true; activeRequest.current = requestId;
    setQuery(''); setPeriod('all'); setSessions([]); setCompareId(''); setMatches(null);
    setMode('history'); setError(''); setSelected(null); setAction(''); setBusy(true);
    try {
      const result = await window.electronAPI.logSessionList({ requestId });
      if (!alive.current || ticket !== epoch.current) return;
      if (!result.ok) throw new Error(result.error);
      setSessions(result.sessions);
      if (result.errors?.length) setError(tr("{0} 个会话文件无法读取，其余会话仍可打开", { 0: result.errors.length }));
    } catch (failure) { if (alive.current && ticket === epoch.current) setError(failure.message); }
    finally { if (ticket === epoch.current) { flight.current = false; activeRequest.current = ''; if (alive.current) setBusy(false); } }
  }

  async function save() {
    if (flight.current) return;
    let snapshot;
    try { snapshot = freezeLogSnapshot(getSnapshot, name); } catch (failure) { setError(failure.message); return; }
    const ticket = ++epoch.current, requestId = crypto.randomUUID();
    flight.current = true; activeRequest.current = requestId;
    setBusy(true); setError('');
    try {
      const result = await window.electronAPI.logSessionSave({ ...snapshot, requestId });
      if (!alive.current || ticket !== epoch.current) return;
      if (!result.ok) throw new Error(result.error);
      onSaved?.(snapshot, result.session);
      setMode('');
      onMessage(tr("已在本机保存会话“{0}”：{1} 条已加载日志", { 0: result.session.name, 1: result.session.entryCount.toLocaleString(getLocale()) }));
    } catch (failure) { if (alive.current && ticket === epoch.current) setError(failure.message); }
    finally { if (ticket === epoch.current) { flight.current = false; activeRequest.current = ''; if (alive.current) setBusy(false); } }
  }

  async function runAction(type, item = selected) {
    if (flight.current || type.startsWith('restore') && !canRestore || !item) return;
    const target = { ...item }; let snapshot = null;
    try { if (type === 'restore-save') snapshot = freezeLogSnapshot(getSnapshot, suggestedName()); } catch (failure) { setError(failure.message); return; }
    const expectedSourceIdentity = snapshot?.sourceIdentity ?? sourceIdentity;
    const ticket = ++epoch.current, requestId = crypto.randomUUID(), current = () => alive.current && ticket === epoch.current
      && (expectedSourceIdentity === undefined || currentSource.current === undefined || currentSource.current === expectedSourceIdentity);
    flight.current = true; activeRequest.current = requestId;
    setBusy(true); setError('');
    try {
      if (type.startsWith('restore')) {
        const response = await saveBeforeRestore({ snapshot, id: target.id, requestId, expectedSourceIdentity, saveCurrent: type === 'restore-save', api: window.electronAPI, isCurrent: current, onSaved });
        if (response) { onRestore(response.session, { ...response, keyword: Number.isInteger(item.turnIndex) ? term : undefined }); setMode(''); }
      } else if (type === 'rename') {
        const result = await window.electronAPI.logSessionRename({ id: target.id, name, requestId });
        if (!current()) return;
        if (!result.ok) throw new Error(result.error);
        setSessions(previous => previous.map(item => item.id === result.session.id ? result.session : item));
        setMatches(null); setSelected(null); setAction(''); onHistoryChanged?.();
        onMessage(tr("会话已重命名，原始日志与标记保持不变"));
      } else {
        const result = await window.electronAPI.logSessionDelete({ id: target.id, confirmed: true, requestId });
        if (!current()) return;
        if (!result.ok) throw new Error(result.error);
        setSessions(previous => previous.filter(item => item.id !== target.id));
        setMatches(null); setSelected(null); setAction(''); onHistoryChanged?.();
        onMessage(tr("会话已移至系统回收站，可从回收站恢复"));
      }
    } catch (failure) { if (current()) setError(failure.message); }
    finally { if (ticket === epoch.current) { flight.current = false; activeRequest.current = ''; if (alive.current) setBusy(false); } }
  }
  function dismissAction() {
    setSelected(null); setAction(''); setError('');
  }

  function choose(type, item) {
    if (busy) return;
    dismissAction();
    if (type === 'compare') {
      if (baseline && baseline.id !== item.id) setComparison({ beforeId:baseline.id, afterId:item.id });
      else setCompareId(baseline ? '' : item.id);
      return;
    }
    if (type === 'restore') {
      if (!canRestore) return;
      if (!hasUnsaved) { void runAction(type, item); return; }
    }
    if (type === 'rename') setName(item.name);
    setSelected(item); setAction(type);
  }

  function clearSearch() {
    setMatches(null);
    setQuery('');
    setPeriod('all');
    dismissAction();
  }

  function cancel(event) {
    event.preventDefault();
    if (!busy && action) dismissAction();
    else if (!busy && baseline) setCompareId('');
    else close();
  }

  const dialogs = (
    <>
      <dialog ref={dialogRef} onCancel={cancel} data-dark={isDark} data-mode={mode}
        aria-label={mode === 'save' ? tr("保存分析会话") : tr("恢复分析会话")} className="log-vault log-sessions">
        <header className="log-vault-head">
          <span className="log-vault-icon">{mode === 'save' ? <Save/> : <History/>}</span>
          <h2>{mode === 'save' ? tr("保存分析会话到本机") : tr("历史会话")}</h2>
          <button type="button" aria-label={tr("关闭会话窗口")} className="wb-icon-btn wb-ghost" onClick={close}><X size={18}/></button>
        </header>
        {mode === 'save' && <form className="log-session-save" onSubmit={event => {
          event.preventDefault();
          if (name.trim() && !busy) void save();
        }}>
            <label className="block text-xs mb-1" htmlFor="log-session-name">{tr("会话名称")}</label>
            <input id="log-session-name" autoFocus value={name} maxLength={80} onChange={event => setName(event.target.value)} className="wb-field w-full" />
            <p className="log-vault-feedback">{tr("保存当前已加载的 {0} 条日志（不受过滤影响）、{1} 个问题标记、已捕获的 AI 证据和对话。数据仅保存在本机，不自动上传。", { 0: entryCount.toLocaleString(getLocale()), 1: markerCount })}</p>
          {truncated && <p className="log-vault-feedback" role="alert">{tr("当前窗口的日志已受显示上限限制；更早、未加载的日志不包含在此次会话中。问题标记保留添加时的原文与上下文。")}</p>}
          <details><summary>{tr('保存范围与限制')}</summary>
            <p className="mt-2 text-xs opacity-80">{tr("每份上限：50,000 条已加载日志、100,000 条引用证据、500 个标记、500 轮对话、64 MB。超限会拒绝保存，不会截断。")}</p>
          </details>
          <div className="log-session-controls">
            <button type="button" className="wb-btn wb-ghost" onClick={close}>{tr('取消')}</button>
            <button type="button" disabled={busy || !name.trim()} onClick={save} className="wb-btn wb-primary">{busy ? tr("保存中…") : tr("确认保存")}</button>
          </div>
        </form>}
        {mode === 'history' && <>
          <div className="log-session-toolbar">
            <div className="log-vault-search">
              <Search/>
              <input autoFocus aria-label={tr("搜索会话、设备或对话内容")} placeholder={tr("搜索会话、设备或对话内容")}
                maxLength={128} value={query} disabled={busy && !!sessions.length}
                onChange={event => { dismissAction(); setMatches(null); setQuery(event.target.value); }} />
              {query && <button type="button" aria-label={tr('清空搜索')} className="wb-icon-btn wb-ghost" disabled={busy}
                onClick={() => { dismissAction(); setQuery(''); setMatches(null); }}><X/></button>}
            </div>
            <SelectMenu id="session-date-filter" ariaLabel={tr('全部日期')} value={period} disabled={busy} onChange={value => { dismissAction(); setPeriod(value); }} isDark={isDark} className="min-w-0" options={[{ value: 'all', label: tr("全部日期") }, { value: 'today', label: tr("今天") }, { value: '7', label: tr("最近 7 天") }, { value: '30', label: tr("最近 30 天") }, { value: '90', label: tr("最近 90 天") }]} />
          </div>
          <div className="log-session-caption">
            <span role="status">{busy ? tr('处理中…') : searching ? tr('搜索对话中…') :
              term || period !== 'all' ? tr('匹配 {0} 个会话', {0:visibleSessions.length}) : tr('本机已保存 {0} 个会话',{0:sessions.length})}</span>
            {(term || period !== 'all') && <button type="button" disabled={busy} onClick={clearSearch}>{tr('清除条件')}</button>}
          </div>
          {baseline && <div className="log-session-baseline">
            <GitCompare size={16}/>
            <div className="min-w-0 flex-1">
              <strong className="block truncate" title={baseline.name}>{tr('已选为基准')} · {baseline.name}</strong>
              <span>{tr('选择另一份会话进行比较')}</span>
            </div>
            <button type="button" className="wb-btn wb-compact wb-ghost" onClick={() => setCompareId('')}>{tr('取消')}</button>
          </div>}
          {visibleSessions.length ? <LogSessionList key={JSON.stringify([term,period])} items={visibleSessions} busy={busy}
            canRestore={canRestore} selectedId={selected?.id} baseline={baseline} onAction={choose} />
            : <div className="log-vault-blank"><History size={25}/>
              {busy || searching ? tr('处理中…') : sessions.length ? tr('没有符合条件的会话，试试其他关键词或日期。') : tr('还没有保存的会话。')}
            </div>}
          {selected && action ? <div className="log-session-prompt wb-compact" key={selected.id + action}>
            {action !== 'delete' && <strong className="block truncate" title={selected.name}>{tr('已选择：{0}',{0:selected.name})}</strong>}
            {action === 'rename' && <label className="block text-xs">{tr("新名称")}<input autoFocus disabled={busy} onFocus={event => event.target.select()} onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && name.trim()) void runAction('rename');
              }} aria-label={tr("会话新名称")} value={name} maxLength={80} onChange={event => setName(event.target.value)} className="wb-field mt-1 block w-full" /></label>}
            {action === 'restore' && <p className="log-vault-feedback">{hasUnsaved ? tr('当前有未保存更改。可以先保存当前快照，再恢复所选会话。保存失败不会替换当前内容。') : tr('恢复只替换当前视图，不抓日志、不调用 AI；历史 AI 对话为只读。')}</p>}
              {action === 'delete' && <p className="log-vault-feedback">{tr("确认将“{0}”移至系统回收站？当前已打开的视图不受影响，可从回收站恢复文件。", { 0: selected.name })}</p>}
            <div className="log-session-controls">
              <button type="button" disabled={busy} onClick={dismissAction} className="wb-btn wb-ghost">{tr("取消")}</button>
              <button type="button" disabled={busy || (action === 'restore' && !canRestore) || (action === 'rename' && !name.trim())} onClick={() => runAction(action)} className={action === 'delete' ? 'wb-btn wb-danger' : action === 'restore' && hasUnsaved ? button : 'wb-btn wb-primary'}>{action === 'restore' ? tr("替换视图并恢复") : action === 'rename' ? tr("保存名称") : tr("确认移至回收站")}</button>
              {action === 'restore' && hasUnsaved && <button type="button" disabled={busy || !canRestore} onClick={() => runAction('restore-save')} className="wb-btn wb-primary">{tr('先保存当前再恢复')}</button>}
            </div>
          </div> : !baseline && <p className="log-session-foot log-vault-feedback">
            {canRestore ? tr('恢复只替换当前视图，不抓日志、不调用 AI；历史 AI 对话为只读。') : tr('保存快照不会停止采集；恢复前请先停止采集和 AI。')}
          </p>}
        </>}
        {error && <p role="alert" className="log-vault-feedback log-session-error">{tr(error)}</p>}
      </dialog>
      {comparison && <LogSessionComparison isDark={isDark} request={comparison}
        onClose={() => { setComparison(null); setCompareId(''); }} />}
    </>
  );

  return <>
    <button type="button" className={trigger} disabled={disabled || (!entryCount && !markerCount)} onClick={() => {
      epoch.current++; setMode('save'); setName(suggestedName()); setError('');
    }} title={tr("保存已加载的原始日志、问题标记、过滤条件和 AI 对话")}><Save size={13} />{tr("保存会话")}</button>
    <button type="button" className={trigger} ref={historyTrigger} disabled={disabled} onClick={openHistory}><History size={13} />{tr("历史会话")}</button>
    {hasUnsaved && !portalDialog && <span className="text-xs text-amber-500" role="status">{tr('有未保存更改')}</span>}
    {portalDialog ? createPortal(dialogs, document.body) : dialogs}
  </>;
}
