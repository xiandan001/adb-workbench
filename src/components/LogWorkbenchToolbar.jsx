import { useEffect, useId, useRef, useState } from 'react';
import { Archive, ChevronDown, Copy, Download, Filter, FolderOpen, History, ListFilter, Loader2, Play, RefreshCw, Search, Settings, Sparkles, Square, Terminal, Trash2, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import SelectMenu from './SelectMenu.jsx';
import LogBufferPicker from './LogBufferPicker.jsx';

const PANEL_ID = 'log-workbench-side-panel';

function LogSessionMenu({ children, isDark, buttonClass }) {
  const id = useId(), trigger = useRef(null), popup = useRef(null);
  const [position, setPosition] = useState(null);
  const close = (restoreFocus = false) => {
    setPosition(null);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!position) return;
    popup.current?.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    const outside = event => {
      if (!trigger.current?.contains(event.target) && !popup.current?.contains(event.target)) setPosition(null);
    };
    const dismiss = () => setPosition(null);
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', dismiss);
    };
  }, [position]);
  function open() {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(240, window.innerWidth - 16), top = rect.bottom + 6;
    setPosition({ width, top, left: Math.max(8, rect.right - width), maxHeight: Math.max(0, window.innerHeight - top - 8) });
  }
  return <div className="shrink-0" onKeyDown={event => {
    if (position && event.key === 'Escape' && event.currentTarget.contains(event.target)) {
      event.preventDefault(); event.stopPropagation(); close(true);
    }
  }}>
    <button ref={trigger} type="button" data-log-session-trigger="" aria-expanded={Boolean(position)} aria-controls={id}
      className={buttonClass} onClick={() => position ? close() : open()}
      onKeyDown={event => { if (!position && event.key === 'ArrowDown') { event.preventDefault(); open(); } }}>
      <History size={14} />{tr('会话')}<ChevronDown size={12} />
    </button>
    <div id={id} ref={popup} hidden={!position} style={position || undefined}
      className={`fixed z-[240] overflow-y-auto overscroll-contain rounded-xl border p-2 shadow-xl ${isDark ? 'border-[#5F6368] bg-[#2D2F33] text-[#E8EAED]' : 'border-slate-200 bg-white text-slate-800'}`}
      onClick={event => {
        // The dialogs are portalled; their React events may bubble here, but their DOM is not part of the menu.
        const button = event.target.closest?.('button');
        if (button && !button.disabled && event.currentTarget.contains(button)) close(true);
      }}
      onBlur={event => {
        if (event.currentTarget.contains(event.target) && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) close();
      }}>
      <div className="grid gap-1 [&>button]:w-full [&>button]:justify-start">{children}</div>
    </div>
  </div>;
}

function LogCaptureSettings({ theme, isDark, running, busy, analyzing, smartSearching, buffers, selectedBuffers, onToggleBuffer,
  archive, archiveState, onArchiveChange, onArchiveFolder, advancedControls, buttonClass }) {
  const id = useId(), titleId = useId(), dialog = useRef(null), trigger = useRef(null);
  const [open, setOpen] = useState(false);
  const effectiveArchive = running && typeof archiveState?.enabled === 'boolean' ? archiveState.enabled : archive.enabled;
  const show = () => {
    if (!dialog.current || dialog.current.open) return;
    dialog.current.showModal();
    setOpen(true);
  };
  return <>
    <button ref={trigger} type="button" className={buttonClass} aria-haspopup="dialog" aria-expanded={open} aria-controls={id} onClick={show}>
      <Settings size={14} />{tr('设置')}
    </button>
    <dialog id={id} ref={dialog} aria-labelledby={titleId}
      onClose={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); }}
      onClickCapture={event => {
        const action = event.target.closest?.('[data-log-settings-dismiss]');
        if (action && event.currentTarget.contains(action)) event.currentTarget.close();
      }}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      className={`fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-[min(26rem,100vw)] max-w-none overflow-y-auto overscroll-contain border-l shadow-xl backdrop:bg-black/35 ${isDark ? 'border-[#3E4145] bg-[#202124] text-[#E8EAED]' : 'border-slate-200 bg-white text-slate-800'}`}>
      <div className="min-h-full bg-inherit">
        <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-current/10 bg-inherit px-4 py-3">
          <h2 id={titleId} className="font-semibold">{tr('日志高级设置')}</h2>
          <button type="button" aria-label={tr('关闭')} className={buttonClass} onClick={() => dialog.current?.close()}><X size={16} /></button>
        </header>
        <div className="space-y-3 p-4">
          <section className={`space-y-2 rounded-xl border p-3 ${theme.input}`}>
            <h3 className="text-sm font-semibold">{tr('日志缓冲区')}</h3>
            <LogBufferPicker options={buffers} selected={selectedBuffers} onChange={onToggleBuffer} disabled={running || busy || analyzing || smartSearching} isDark={isDark} />
          </section>
          <section className={`space-y-3 rounded-xl border p-3 ${theme.input}`}>
            <h3 className="flex items-center gap-2 text-sm font-semibold"><Archive size={14} />{tr('本机归档')}</h3>
            <label className="flex items-start gap-2 text-xs">
              <input type="checkbox" checked={effectiveArchive} disabled={running || busy} onChange={event => onArchiveChange({ ...archive, enabled: event.target.checked })} className="mt-0.5 accent-emerald-500" />
              {tr('同时保存完整原始日志到本机')}
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <SelectMenu ariaLabel={tr('本机归档总配额')} compact value={String(archive.maxBytes)} onChange={value => onArchiveChange({ ...archive, maxBytes: Number(value) })}
                disabled={running || busy} isDark={isDark} className="w-36" options={[128, 256, 512, 1024].map(value => ({ value: String(value * 1024 * 1024), label: tr('{0} MiB', { 0: value }) }))} />
              <button type="button" onClick={onArchiveFolder} className={buttonClass}>{tr('打开归档目录')}</button>
            </div>
            <p className={`text-xs leading-relaxed ${theme.textMuted}`}>{tr('达到配额将停止归档并提示，不自动删除旧日志；不调用 AI。')}</p>
          </section>
          {advancedControls && <section className={`space-y-2 rounded-xl border p-3 ${theme.input}`}>
            <h3 className="text-sm font-semibold">{tr('诊断与集成')}</h3>
            <div className="flex flex-wrap items-center gap-2 text-xs">{advancedControls}</div>
          </section>}
        </div>
      </div>
    </dialog>
  </>;
}

export default function LogWorkbenchToolbar({ theme, isDark, devices, deviceId, onDeviceChange, onRefresh, running, busy,
  buffers, selectedBuffers, onToggleBuffer, onStart, onStop, onOpenFile, archive, archiveState,
  onArchiveChange, onArchiveFolder, sessionControls, markerControls, onExport, onCopy, copiedDisabled, onClear, clearDisabled, clearTitle, shownCount,
  text, onText, smartQuery, onSmartQuery, onSmartSearch, onSmartStop, smartSearching, smartResult, onSmartClear, isVip,
  onAnalyze, analyzing, onStopAnalyze, analysisStatus, panelOpen, onPanelToggle, historyReadOnly, analysisPending, filterOpen, onFilterToggle,
  filterCount, issuesCount, issuesOpen, onIssuesToggle, queryPending, advancedControls }) {
  useLocale();
  const [searchMode, setSearchMode] = useState('text');
  const semantic = isVip && searchMode === 'semantic';
  const toolbarButton = variant => `inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-2 text-xs focus-visible:outline-2 focus-visible:outline-emerald-500 disabled:cursor-not-allowed disabled:opacity-40 ${variant}`;
  const secondary = toolbarButton(theme.button.secondary);
  const accent = toolbarButton(isDark ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15' : 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100');
  const activeDevice = devices.find(device => device.id === deviceId);
  return <header className={`shrink-0 space-y-2 border-b px-4 py-3 ${isDark ? 'border-[#3E4145] bg-[#2D2F33]' : 'border-slate-200 bg-white'}`}>
    <div data-log-toolbar-row="capture" className="flex min-w-0 flex-wrap items-center gap-2">
      <div className="mr-1 flex shrink-0 items-center gap-2"><Terminal size={18} className="text-emerald-500" /><h1 className={`text-sm font-semibold ${theme.text}`}>{tr('设备日志分析')}</h1></div>
      <div className="flex min-w-[min(12rem,100%)] flex-1 items-center gap-1.5 sm:max-w-72">
        <SelectMenu ariaLabel={tr('采集设备')} value={deviceId} onChange={onDeviceChange} disabled={running || busy || analyzing || smartSearching} isDark={isDark} compact className="flex-1 [&>button]:min-h-9"
          options={[{ value: '', label: devices.length ? tr('选择设备') : tr('无设备连接') }, ...(deviceId && !activeDevice ? [{ value: deviceId, label: deviceId + ' · ' + tr('已离线'), disabled: true }] : []), ...devices.map(device => ({ value: device.id, label: device.label || device.model || device.id }))]} />
        <button type="button" onClick={onRefresh} disabled={running || busy} aria-label={tr('刷新设备列表')} title={tr('刷新设备列表')} className={secondary}><RefreshCw size={14} /></button>
      </div>
      <button type="button" onClick={running ? onStop : onStart} disabled={busy || (!running && (!activeDevice || analyzing || smartSearching))}
        className={`inline-flex min-h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 py-2 text-xs font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:cursor-not-allowed disabled:opacity-40 ${running ? 'bg-red-600 hover:bg-red-700' : 'bg-emerald-700 hover:bg-emerald-800'}`}>
        {busy ? <Loader2 size={14} className="animate-spin" /> : running ? <Square size={13} /> : <Play size={14} />}{running ? tr('停止抓取') : archive.enabled ? tr('抓取并归档') : tr('开始抓取')}
      </button>
      <button type="button" onClick={onOpenFile} disabled={running || busy || analyzing || smartSearching} title={running ? tr('请先停止抓取，再打开日志文件。') : tr('打开 .log 日志文件')} className={secondary}><FolderOpen size={14} />{tr('打开文件')}</button>
      <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
        <LogSessionMenu isDark={isDark} buttonClass={secondary}>
          {sessionControls}{markerControls}
          <button type="button" onClick={onExport} disabled={busy || !shownCount || queryPending} className={secondary}><Download size={14} />{tr('导出当前筛选')}</button>
          {onCopy && <button type="button" onClick={onCopy} disabled={copiedDisabled} className={secondary}><Copy size={14} />{tr('复制当前筛选')}</button>}
        </LogSessionMenu>
        <LogCaptureSettings theme={theme} isDark={isDark} running={running} busy={busy} analyzing={analyzing} smartSearching={smartSearching}
          buffers={buffers} selectedBuffers={selectedBuffers} onToggleBuffer={onToggleBuffer} archive={archive} archiveState={archiveState}
          onArchiveChange={onArchiveChange} onArchiveFolder={onArchiveFolder} advancedControls={advancedControls} buttonClass={secondary} />
        <button type="button" disabled={busy || clearDisabled} onClick={onClear} title={clearTitle}
          className={`${secondary} enabled:hover:border-red-500/50`}><Trash2 size={14} aria-hidden="true" />{tr('清理日志')}</button>
      </div>
    </div>
    <div data-log-toolbar-row="find" className="flex min-w-0 flex-wrap items-center gap-2">
      <div className={`flex min-h-9 min-w-[min(16rem,100%)] flex-1 items-center gap-2 rounded-lg border px-2 ${theme.input}`}>
        <Search size={14} className="shrink-0 opacity-60" />
        <input aria-label={semantic ? tr('自然语言搜索日志') : tr('包含文本')} value={semantic ? smartQuery : text}
          onChange={event => semantic ? onSmartQuery(event.target.value) : onText(event.target.value, event.nativeEvent?.isComposing ? 'composing' : 'typing')}
          onCompositionEnd={event => { if (!semantic) onText(event.currentTarget.value, 'commit'); }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            if (!semantic) onText(event.currentTarget.value, 'commit');
            else if (!smartSearching) onSmartSearch();
          }}
          placeholder={semantic ? tr('自然语言搜索日志，如「所有内存相关的错误」') : tr('过滤日志文本，或点击包名 / Tag 快速筛选')} maxLength={1000} className="min-w-0 flex-1 bg-transparent py-2 text-xs outline-none" />
        {isVip && <SelectMenu ariaLabel={tr('搜索方式')} compact value={searchMode} isDark={isDark} className="w-24 shrink-0" onChange={value => { setSearchMode(value); if (value === 'text') onSmartClear(); }} options={[{ value: 'text', label: tr('文本过滤') }, { value: 'semantic', label: tr('AI 搜索') }]} />}
        {semantic && <button type="button" onClick={smartSearching ? onSmartStop : onSmartSearch} disabled={!smartSearching && !smartQuery.trim()} className="shrink-0 rounded px-2 py-1 text-xs text-emerald-500 disabled:opacity-40">{smartSearching ? tr('中止') : tr('搜索')}</button>}
      </div>
      <div className="flex max-w-full flex-wrap items-center gap-2">
        {smartResult && <button type="button" onClick={onSmartClear} className={secondary}>{tr('返回原日志')}</button>}
        <button type="button" data-log-panel-trigger="filters" onClick={onFilterToggle} aria-controls={PANEL_ID} aria-expanded={Boolean(filterOpen)} className={filterOpen ? accent : secondary}><Filter size={14} />{tr('过滤')}{filterCount > 0 && <span className="text-emerald-500">{filterCount}</span>}</button>
        <button type="button" data-log-panel-trigger="issues" onClick={onIssuesToggle} aria-controls={PANEL_ID} aria-expanded={Boolean(issuesOpen)} className={issuesOpen ? accent : secondary}><ListFilter size={14} />{tr('问题列表')}{issuesCount > 0 && <span className="text-amber-500">{issuesCount}</span>}</button>
        {analyzing && !panelOpen && analysisStatus && <span role="status" className={`text-xs ${theme.textMuted}`}>{analysisStatus}</span>}
        <button type="button" onClick={analyzing ? onStopAnalyze : historyReadOnly ? onPanelToggle : onAnalyze}
          data-log-panel-trigger={historyReadOnly ? 'analysis' : undefined} aria-controls={historyReadOnly ? PANEL_ID : undefined}
          aria-expanded={historyReadOnly ? Boolean(panelOpen) : undefined} disabled={!analyzing && !historyReadOnly && (!shownCount || (analysisPending ?? queryPending))}
          className={analyzing ? toolbarButton(isDark ? 'border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/15' : 'border-red-300 bg-red-50 text-red-700 hover:bg-red-100') : accent}>
          {analyzing ? <Square size={13} /> : <Sparkles size={14} />}{analyzing ? tr('停止分析') : historyReadOnly ? panelOpen ? tr('收起分析') : tr('查看历史分析') : tr('分析当前筛选')}
        </button>
        {!historyReadOnly && <button type="button" data-log-panel-trigger="analysis" onClick={onPanelToggle} aria-controls={PANEL_ID} aria-expanded={Boolean(panelOpen)} className={secondary}>{panelOpen ? tr('收起分析') : tr('查看分析')}</button>}
      </div>
    </div>
  </header>;
}
