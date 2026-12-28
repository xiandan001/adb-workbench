import { useEffect, useId, useRef, useState } from 'react';
import { Archive, ChevronDown, Copy, Download, Filter, FolderOpen, History, ListFilter, Loader2, PanelRight, Play, RefreshCw, Search, Settings, Sparkles, Square, Terminal, Trash2, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import SelectMenu from './SelectMenu.jsx';
import LogBufferPicker from './LogBufferPicker.jsx';
import './LogLibraryDialogs.css';
import './LogCaptureSettings.css';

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
      <History size={14} />{tr('更多操作')}<ChevronDown size={12} />
    </button>
    <div id={id} ref={popup} hidden={!position} style={position || undefined}
      className={`log-commands fixed z-[240] overflow-y-auto overscroll-contain rounded-xl border p-2 shadow-xl ${isDark ? 'border-[#5F6368] bg-[#2D2F33] text-[#E8EAED]' : 'border-slate-200 bg-white text-slate-800'}`}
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

function LogCaptureSettings({ isDark, running, busy, analyzing, smartSearching, buffers, selectedBuffers, onToggleBuffer,
  archive, archiveState, onArchiveChange, onArchiveFolder, advancedControls }) {
  const id = useId(), titleId = useId(), dialog = useRef(null), trigger = useRef(null);
  const [open, setOpen] = useState(false);
  const effectiveArchive = running && typeof archiveState?.enabled === 'boolean' ? archiveState.enabled : archive.enabled;
  const show = () => {
    if (!dialog.current || dialog.current.open) return;
    dialog.current.showModal();
    setOpen(true);
  };
  return <>
    <button ref={trigger} type="button" className="wb-icon-btn wb-ghost" title={tr('设置')} aria-label={tr('设置')} aria-haspopup="dialog" aria-expanded={open} aria-controls={id} onClick={show}>
      <Settings size={16} /><span className="sr-only">{tr('设置')}</span>
    </button>
    <dialog id={id} ref={dialog} aria-labelledby={titleId}
      onClose={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); }}
      onClickCapture={event => {
        const action = event.target.closest?.('[data-log-settings-dismiss]');
        if (action && event.currentTarget.contains(action)) event.currentTarget.close();
      }}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      className="log-vault log-capture-settings" data-dark={isDark}>
      <header className="log-vault-head">
        <span className="log-vault-icon"><Settings/></span>
        <h2 id={titleId}>{tr('日志高级设置')}</h2>
        <button type="button" aria-label={tr('关闭')} className="wb-icon-btn wb-ghost" onClick={() => dialog.current?.close()}><X size={16}/></button>
      </header>
      <div className="log-settings-main">
        {running && <p className="log-settings-lock">{tr('抓取中，停止后可调整采集与归档设置。')}</p>}
        <section>
          <h3><Terminal size={16}/>{tr('日志类型')}<span className="log-vault-badge">{tr('已选择 {0} 项',{0:selectedBuffers.length})}</span></h3>
          <LogBufferPicker options={buffers} selected={selectedBuffers} onChange={onToggleBuffer} visible={open}
            disabled={running || busy || analyzing || smartSearching} />
        </section>
        <section>
          <h3><Archive size={16}/>{tr('本机归档')}</h3>
          <button type="button" role="switch" aria-checked={effectiveArchive} disabled={running || busy} className="log-settings-toggle"
            onClick={() => onArchiveChange({ ...archive, enabled: !effectiveArchive })}>
            {tr('同时保存完整原始日志到本机')}<i className="li-switch"/>
          </button>
          <div className="log-settings-quota wb-compact">
            <span>{tr('本机归档总配额')}</span>
            <SelectMenu ariaLabel={tr('本机归档总配额')} compact value={String(archive.maxBytes)} onChange={value => onArchiveChange({ ...archive, maxBytes: Number(value) })}
              disabled={running || busy} isDark={isDark} className="log-quota-pick" options={[128, 256, 512, 1024].map(value => ({ value: String(value * 1024 * 1024), label: tr('{0} MiB', { 0: value }) }))} />
            <button type="button" onClick={onArchiveFolder} className="wb-btn wb-ghost"><FolderOpen size={14}/>{tr('打开归档目录')}</button>
          </div>
          <p className="log-vault-feedback">{tr('达到配额将停止归档并提示，不自动删除旧日志；不调用 AI。')}</p>
        </section>
        {advancedControls && <section>
          <h3><ListFilter size={16}/>{tr('诊断与集成')}</h3>
          <div className="log-settings-tools wb-compact">{advancedControls}</div>
        </section>}
      </div>
    </dialog>
  </>;
}

export default function LogWorkbenchToolbar({ theme, isDark, devices, deviceId, onDeviceChange, onRefresh, running, busy,
  buffers, selectedBuffers, onToggleBuffer, onStart, onStop, onOpenFile, archive, archiveState, idle, incidentControls, sourceControls, modeSelector, modeName,
  onArchiveChange, onArchiveFolder, sessionControls, markerControls, reviewControls, onExport, onCopy, copiedDisabled, onClear, clearDisabled, clearTitle, shownCount,
  text, onText, smartQuery, onSmartQuery, onSmartSearch, onSmartStop, smartSearching, smartResult, onSmartClear, isVip,
  onAnalyze, analyzing, onStopAnalyze, analysisStatus, panelOpen, onPanelToggle, historyReadOnly, analysisPending, filterOpen, onFilterToggle,
  filterCount, issuesCount, issuesOpen, onIssuesToggle, queryPending, advancedControls }) {
  useLocale();
  const [searchMode, setSearchMode] = useState('text');
  const [within, setWithin] = useState(false);
  const search = () => onSmartSearch(Boolean(smartResult && shownCount && within));
  const semantic = isVip && searchMode === 'semantic';
  const secondary = theme.button.secondary;
  const accent = 'wb-btn log-toolbar-accent';
  const activeDevice = devices.find(device => device.id === deviceId);
  return <header className={`shrink-0 space-y-2 border-b px-4 py-3 ${isDark ? 'border-[#3E4145] bg-[#2D2F33]' : 'border-slate-200 bg-white'}`}>
    <div data-log-toolbar-row="capture" className="wb-actions">
      <div className="mr-1 flex shrink-0 items-center gap-2"><Terminal size={18} className="text-emerald-500" /><h1 className={`text-sm font-semibold ${theme.text}`}>{tr('设备日志分析')}</h1></div>
      <div className="flex min-w-[min(12rem,100%)] flex-1 items-center gap-1.5 sm:max-w-72">
        <SelectMenu ariaLabel={tr('采集设备')} value={deviceId} onChange={onDeviceChange} disabled={running || busy || analyzing || smartSearching} isDark={isDark} className="min-w-0 flex-1"
          options={[{ value: '', label: devices.length ? tr('选择设备') : tr('无设备连接') }, ...(deviceId && !activeDevice ? [{ value: deviceId, label: deviceId + ' · ' + tr('已离线'), disabled: true }] : []), ...devices.map(device => ({ value: device.id, label: device.label || device.model || device.id }))]} />
        {!running && <button type="button" onClick={onRefresh} disabled={running || busy} aria-label={tr('刷新设备列表')} title={tr('刷新设备列表')} className="wb-icon-btn"><RefreshCw size={14} /></button>}
      </div>
      {!idle && <button type="button" onClick={running ? onStop : onStart} disabled={busy || (!running && (!activeDevice || analyzing || smartSearching))}
        className={running ? 'wb-btn wb-danger' : 'wb-btn wb-primary'}>
        {busy ? <Loader2 size={14} className="animate-spin" /> : running ? <Square size={13} /> : <Play size={14} />}{running ? tr('停止抓取') : archive.enabled ? tr('抓取并归档') : tr('开始抓取')}
      </button>}
      {incidentControls}
      {!idle && !running && <button type="button" onClick={onOpenFile} disabled={running || busy || analyzing || smartSearching} title={running ? tr('请先停止抓取，再打开日志文件。') : tr('打开 .log 日志文件')} className={secondary + ' log-pick-file'}><FolderOpen size={14} />{tr('打开文件')}</button>}
      {idle && sourceControls}
      <div className="wb-actions ml-auto max-w-full">
        <LogSessionMenu isDark={isDark} buttonClass="wb-btn wb-ghost">
          {!idle && sourceControls}
          {sessionControls}{markerControls}
          {reviewControls}
          <hr className="log-command-divider"/>
          <button type="button" onClick={onExport} disabled={busy || !shownCount || queryPending} className={secondary}><Download size={14} />{tr('导出当前筛选')}</button>
          {onCopy && <button type="button" onClick={onCopy} disabled={copiedDisabled} className={secondary}><Copy size={14} />{tr('复制当前筛选')}</button>}
          {!idle && <><hr className="log-command-divider"/>
            <button type="button" disabled={busy || clearDisabled} onClick={onClear} title={clearTitle}
              className="wb-btn wb-ghost log-delete"><Trash2 size={14} />{tr('清理日志')}</button></>}
        </LogSessionMenu>
        <LogCaptureSettings isDark={isDark} running={running} busy={busy} analyzing={analyzing} smartSearching={smartSearching}
          buffers={buffers} selectedBuffers={selectedBuffers} onToggleBuffer={onToggleBuffer} archive={archive} archiveState={archiveState}
          onArchiveChange={onArchiveChange} onArchiveFolder={onArchiveFolder} advancedControls={advancedControls} />
      </div>
    </div>
    {!idle && <div data-log-toolbar-row="find" className="wb-actions">
      <div className="log-toolbar-search">
        <Search size={14} className="shrink-0 opacity-60" />
        <input aria-label={semantic ? tr('自然语言搜索日志') : tr('包含文本')} value={semantic ? smartQuery : text}
          onChange={event => semantic ? onSmartQuery(event.target.value) : onText(event.target.value, event.nativeEvent?.isComposing ? 'composing' : 'typing')}
          onCompositionEnd={event => { if (!semantic) onText(event.currentTarget.value, 'commit'); }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            if (!semantic) onText(event.currentTarget.value, 'commit');
            else if (!smartSearching) search();
          }}
          placeholder={semantic ? tr('自然语言搜索日志，如「所有内存相关的错误」') : tr('过滤日志文本，或点击包名 / Tag 快速筛选')} maxLength={1000} className="min-w-0 flex-1 bg-transparent py-1 text-[length:var(--control-font)] outline-none" />
        {isVip && <SelectMenu ariaLabel={tr('搜索方式')} compact value={searchMode} isDark={isDark} className="w-24 shrink-0" onChange={value => { setSearchMode(value); if (value === 'text') onSmartClear(); }} options={[{ value: 'text', label: tr('文本过滤') }, { value: 'semantic', label: tr('AI 搜索') }]} />}
        {semantic && smartResult && shownCount > 0 && <button type="button" aria-pressed={within} className="wb-btn wb-compact" onClick={() => setWithin(!within)}>{tr('结果内搜索')}</button>}
        {semantic && <button type="button" onClick={smartSearching ? onSmartStop : search} disabled={!smartSearching && !smartQuery.trim()} className="wb-btn wb-compact wb-ghost">{smartSearching ? tr('中止') : tr('搜索')}</button>}
      </div>
      <div className="wb-actions max-w-full">
        {smartResult && <button type="button" onClick={onSmartClear} className={secondary}>{tr('返回原日志')}</button>}
        <button type="button" data-log-panel-trigger="filters" onClick={onFilterToggle} aria-controls={PANEL_ID} aria-expanded={Boolean(filterOpen)} className={filterOpen ? accent : secondary}><Filter size={14} />{tr('过滤')}{filterCount > 0 && <span className="text-emerald-500">{filterCount}</span>}</button>
        <button type="button" data-log-panel-trigger="issues" onClick={onIssuesToggle} aria-controls={PANEL_ID} aria-expanded={Boolean(issuesOpen)} className={issuesOpen ? accent : secondary}><ListFilter size={14} />{tr('问题列表')}{issuesCount > 0 && <span className="text-amber-500">{issuesCount}</span>}</button>
        {analyzing && !panelOpen && analysisStatus && <span role="status" className={`text-xs ${theme.textMuted}`}>{analysisStatus}</span>}
        <div className="log-run-group">
        <button type="button" title={tr('分析当前筛选')} onClick={analyzing ? onStopAnalyze : historyReadOnly ? onPanelToggle : onAnalyze}
          data-log-panel-trigger={historyReadOnly ? 'analysis' : undefined} aria-controls={historyReadOnly ? PANEL_ID : undefined}
          aria-expanded={historyReadOnly ? Boolean(panelOpen) : undefined} disabled={!analyzing && !historyReadOnly && (!shownCount || (analysisPending ?? queryPending))}
          className={analyzing ? 'wb-btn wb-danger' : accent}>
          {analyzing ? <Square size={13} /> : <Sparkles size={14} />}{analyzing ? tr('停止分析') : historyReadOnly ? panelOpen ? tr('收起分析') : tr('查看历史分析') : modeName || tr('分析当前筛选')}
        </button>
          {!analyzing && modeSelector}
        </div>
        {!historyReadOnly && <button type="button" data-log-panel-trigger="analysis" onClick={onPanelToggle} aria-controls={PANEL_ID} aria-expanded={Boolean(panelOpen)}
          title={panelOpen ? tr('收起分析') : tr('查看分析')} className="wb-icon-btn wb-ghost"><PanelRight size={16}/><span className="sr-only">{panelOpen ? tr('收起分析') : tr('查看分析')}</span></button>}
      </div>
    </div>}
  </header>;
}
