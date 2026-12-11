import { tr, useLocale, getLocale } from '../shared/i18n';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Copy, Eraser, ClipboardPaste, Save, Search, TerminalSquare, X } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import SelectMenu from './SelectMenu';
import AiContextButton from './AiContextButton';
import { localEchoTerminalInput, mapTerminalKey, normalizeTerminalNewlines, prepareTerminalPaste } from '../shared/serialTerminalInput';
import { createSerialTerminalReader, createSerialTerminalWriter } from '../shared/serialTerminalTransport';
import { createSerialTerminalSearch } from '../shared/serialTerminalSearch';

const SERIAL_TERMINAL_SCROLLBACK = 50_000;

function PasteConfirmation({ paste, theme, onConfirm, onCancel }) {
  useLocale();
  const ref = useRef(null);
  const titleId = useId();
  useEffect(() => { const dialog = ref.current; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onCancel(); }} className={`m-auto w-[min(640px,calc(100vw-32px))] rounded-xl border p-5 shadow-2xl backdrop:bg-black/50 ${theme.card} ${theme.text}`}>
    <h3 id={titleId} className="font-semibold">{tr("确认终端粘贴")}</h3>
    <p className={`mt-2 text-xs leading-5 ${theme.textMuted}`}>{tr("内容包含换行或控制字符，可能立即执行命令。请确认目标设备及内容；取消不会发送。")}</p>
    <textarea aria-label={tr("粘贴内容预览")} readOnly value={paste.content} rows={6} className={`mt-3 max-h-64 w-full resize-none rounded-lg border p-3 font-mono text-xs ${theme.input}`} />
    <p className={`mt-2 text-xs ${theme.textMuted}`}>{tr("{0} B（不含设备启用的粘贴包裹序列）；换行按当前回车设置处理。", { 0: paste.bytes.toLocaleString(getLocale()) })}</p>
    <div className="mt-4 flex justify-end gap-2"><button type="button" onClick={onCancel} className={`rounded-lg px-4 py-2 text-sm ${theme.button.secondary}`}>{tr("取消")}</button><button type="button" onClick={() => { ref.current.close(); onConfirm(); }} className={`rounded-lg px-4 py-2 text-sm ${theme.button.primary}`}>{tr("确认粘贴")}</button></div>
  </dialog>;
}

export default function SerialTerminal({ active = true, theme, isDark, snapshot, settings, onSettings, onSave, saving, busy, showToast }) {
  const locale = useLocale();
  const id = useId();
  const hostRef = useRef(null);
  const settingsButtonRef = useRef(null);
  const termRef = useRef(null);
  const readerRef = useRef(null);
  const writerRef = useRef(null);
  const actionsRef = useRef(null);
  const syncInputRef = useRef(null);
  const searchButtonRef = useRef(null);
  const searchInputRef = useRef(null);
  const searchTimer = useRef(null);
  const [focused, setFocused] = useState(false);
  const [replaying, setReplaying] = useState(Boolean(snapshot.sessionId));
  const [sendError, setSendError] = useState('');
  const [readError, setReadError] = useState('');
  const [notice, setNotice] = useState('');
  const [truncated, setTruncated] = useState(false);
  const [paste, setPaste] = useState(null);
  const [aiSelection, setAiSelection] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResult, setSearchResult] = useState('');
  const [searchCount, setSearchCount] = useState(null);
  const [searchHighlight, setSearchHighlight] = useState(false);
  const connected = snapshot.status === 'connected';
  const sessionId = snapshot.sessionId;
  const live = useRef({ active, activation: 0, connected, sessionId, settings, replaying: Boolean(sessionId), paused: false, readFailed: false, showToast });
  const button = `inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-40 ${theme.button.secondary}`;

  useEffect(() => { termRef.current?.textarea?.setAttribute('aria-label', tr("串口终端输入")); }, [locale]);
  useLayoutEffect(() => { if (searchOpen) searchInputRef.current?.focus(); }, [searchOpen]);

  useLayoutEffect(() => {
    if (live.current.active !== active) live.current.activation++;
    Object.assign(live.current, { active, connected, sessionId, settings, showToast });
    syncInputRef.current?.();
  }, [active, connected, sessionId, settings, showToast]);

  useEffect(() => {
    let disposed = false;
    let lastKey = null;
    let pasting = false;
    let frame;
    const host = hostRef.current;
    const term = new Terminal({ cursorBlink: true, cursorStyle: 'bar', scrollback: SERIAL_TERMINAL_SCROLLBACK, fontSize: 13, lineHeight: 1.2,
      fontFamily: '"Cascadia Mono", Consolas, monospace', convertEol: false, disableStdin: true, altClickMovesCursor: false,
      linkHandler: { activate: event => event.preventDefault() }, windowOptions: {} });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = term;
    const keywordSearch = createSerialTerminalSearch({
      term, onResult: (result, count) => { setSearchResult(result); setSearchCount(count); },
      onSearchSelection: () => setAiSelection(null), onHighlight: setSearchHighlight,
    });
    term.textarea.setAttribute('aria-label', tr("串口终端输入"));
    const canInput = () => !disposed && live.current.active && live.current.connected && !live.current.replaying && !live.current.paused && !live.current.readFailed && !document.hidden && document.hasFocus();
    let reportedFocus = false;
    const reportShortcutFocus = focused => {
      if (reportedFocus === focused) return;
      reportedFocus = focused;
      window.electronAPI?.serialTerminalFocus?.(focused);
    };
    const syncInput = () => {
      const disabled = !canInput();
      term.options.disableStdin = disabled;
      term.textarea.readOnly = disabled;
      term.textarea.setAttribute('aria-disabled', String(disabled));
      reportShortcutFocus(!disabled && document.activeElement === term.textarea);
    };
    syncInputRef.current = syncInput;
    syncInput();
    const copy = async () => {
      const text = term.getSelection();
      if (!text) { live.current.showToast?.(tr("请先在终端中选择文本")); return; }
      try { await navigator.clipboard.writeText(text); if (!disposed) live.current.showToast?.(tr("终端选区已复制")); }
      catch { if (!disposed) setNotice(tr("无法访问剪贴板，请使用系统复制操作")); }
    };
    const performPaste = content => {
      if (!canInput()) { setNotice(tr("请先连接串口并等待输出恢复，再粘贴")); return; }
      term.focus();
      lastKey = null;
      pasting = true;
      try { term.paste(content); } finally { pasting = false; }
    };
    const requestPaste = content => {
      if (disposed) return;
      if (!canInput()) { setNotice(tr("请先连接串口并等待输出恢复，再粘贴")); return; }
      try {
        const prepared = prepareTerminalPaste(content, live.current.settings.enter);
        setNotice('');
        if (!prepared.bytes) return;
        if (prepared.requiresConfirmation) setPaste({ content, bytes: prepared.bytes, sessionId: live.current.sessionId, activation: live.current.activation });
        else performPaste(content);
      } catch (error) { writerRef.current?.pause(error.message); }
    };
    const pasteClipboard = async () => {
      const requestedSession = live.current.sessionId;
      const requestedActivation = live.current.activation;
      try {
        const content = await navigator.clipboard.readText();
        if (!disposed && live.current.active && requestedActivation === live.current.activation && requestedSession === live.current.sessionId) requestPaste(content);
      } catch { if (!disposed) setNotice(tr("无法读取剪贴板，请使用系统粘贴操作")); }
    };
    const pasteEvent = event => {
      event.preventDefault();
      event.stopImmediatePropagation();
      requestPaste(event.clipboardData?.getData('text/plain') || '');
    };
    host.addEventListener('paste', pasteEvent, true);
    const focus = () => { setFocused(true); syncInput(); };
    const blur = () => { lastKey = null; setFocused(false); reportShortcutFocus(false); };
    term.textarea.addEventListener('focus', focus);
    term.textarea.addEventListener('blur', blur);
    const windowFocus = () => { syncInput(); setFocused(document.hasFocus() && document.activeElement === term.textarea); };
    window.addEventListener('focus', windowFocus);
    window.addEventListener('blur', windowFocus);
    term.attachCustomKeyEventHandler(event => {
      if (event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'c' &&
          canInput() && document.activeElement === term.textarea) {
        event.preventDefault();
        if (event.type === 'keydown' && !event.repeat) {
          lastKey = null;
          writerRef.current?.interrupt();
        }
        return false;
      }
      if (live.current.active && event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        if (event.type === 'keydown') {
          lastKey = null;
          term.selectAll();
        }
        return false;
      }
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'm') {
        event.preventDefault();
        if (event.type === 'keydown') settingsButtonRef.current?.focus();
        return false;
      }
      if (event.ctrlKey && event.shiftKey && ['c', 'v'].includes(event.key.toLowerCase())) {
        event.preventDefault();
        if (event.type === 'keydown') { if (event.key.toLowerCase() === 'c') void copy(); else void pasteClipboard(); }
        return false;
      }
      if (!canInput()) return false;
      return true;
    });
    const disposables = [
      term.parser.registerOscHandler(52, () => true),
      term.parser.registerOscHandler(8, () => true),
      term.onSelectionChange(() => {
        if (keywordSearch.selectionChanged()) setAiSelection({ sessionId: live.current.sessionId, selected: Boolean(term.getSelection().trim()) });
      }),
      term.onKey(event => { lastKey = event; }),
      term.onData(data => {
        const key = lastKey;
        lastKey = null;
        // Initial cache replay is readonly: terminal-generated query responses
        // must never turn historical output into a device write.
        if (!canInput() || document.activeElement !== term.textarea) return;
        const content = pasting ? normalizeTerminalNewlines(data, live.current.settings.enter)
          : key?.key === data ? mapTerminalKey(data, key.domEvent, live.current.settings) : data;
        if (!pasting && content === '\x03') writerRef.current?.interrupt();
        else writerRef.current?.enqueue(content);
      }),
    ];
    const resize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (!disposed && host.clientWidth && host.clientHeight) fit.fit(); });
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();
    const visibility = () => {
      syncInput();
      if (document.hidden || !live.current.active) readerRef.current?.pause();
      else { readerRef.current?.start(); resize(); }
    };
    document.addEventListener('visibilitychange', visibility);
    actionsRef.current = {
      copy, pasteClipboard, performPaste,
      search: keywordSearch,
      clearScreen() {
        clearTimeout(searchTimer.current);
        keywordSearch.clear();
        setSearchResult('');
        term.clear();
        term.write('\x1b[2J\x1b[H');
      },
      resize,
      deactivate() {
        lastKey = null;
        clearTimeout(searchTimer.current);
        keywordSearch.clear();
        readerRef.current?.pause();
        term.blur();
        Promise.resolve().then(() => { if (!disposed) { setPaste(null); setSearchOpen(false); setSearchQuery(''); setSearchResult(''); } });
      },
    };
    return () => {
      disposed = true;
      clearTimeout(searchTimer.current);
      keywordSearch.dispose();
      readerRef.current?.dispose();
      writerRef.current?.dispose();
      observer.disconnect();
      cancelAnimationFrame(frame);
      host.removeEventListener('paste', pasteEvent, true);
      reportShortcutFocus(false);
      term.textarea.removeEventListener('focus', focus);
      term.textarea.removeEventListener('blur', blur);
      window.removeEventListener('focus', windowFocus);
      window.removeEventListener('blur', windowFocus);
      document.removeEventListener('visibilitychange', visibility);
      disposables.forEach(disposable => disposable.dispose());
      term.dispose();
      termRef.current = null;
      actionsRef.current = null;
      syncInputRef.current = null;
    };
  }, []);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const colors = settings.style === 'classic'
      ? { background: '#000000', foreground: '#e5e7eb', cursor: '#e5e7eb', selectionBackground: '#64748b80' }
      : isDark ? { background: '#111827', foreground: '#e5e7eb', cursor: '#34d399', selectionBackground: '#2563eb80' }
        : { background: '#f8fafc', foreground: '#0f172a', cursor: '#059669', selectionBackground: '#93c5fd80' };
    term.options.theme = searchHighlight ? { ...colors, selectionBackground: '#925115',
      selectionInactiveBackground: '#925115', selectionForeground: '#ffffff' } : colors;
  }, [isDark, settings.style, searchHighlight]);

  useEffect(() => {
    const term = termRef.current;
    if (!sessionId || !term) return undefined;
    let disposed = false;
    term.reset();
    actionsRef.current?.search.reset();
    live.current.readFailed = false;
    const reader = createSerialTerminalReader({ sessionId,
      read: args => window.electronAPI.serialTerminalRead(args),
      write: data => new Promise(resolve => { if (disposed) resolve(); else term.write(data, resolve); }),
      onTruncated: () => { if (!disposed) { term.reset(); actionsRef.current?.search.reset(); syncInputRef.current?.(); setTruncated(true); } },
      onError: message => { if (!disposed) { live.current.readFailed = true; writerRef.current?.clearPending(); setReadError(tr("{0}；未发送输入已清除", { 0: message })); syncInputRef.current?.(); } },
      onReplayChange: value => { if (!disposed) { live.current.replaying = value; setReplaying(value); syncInputRef.current?.(); } },
    });
    readerRef.current = reader;
    Promise.resolve().then(() => { if (!disposed) { setReadError(''); setTruncated(false); } });
    if (live.current.active && !document.hidden) reader.start();
    return () => { disposed = true; reader.dispose(); if (readerRef.current === reader) readerRef.current = null; };
  }, [sessionId]);

  useEffect(() => {
    if (!connected || !sessionId) return undefined;
    let disposed = false;
    live.current.paused = false;
    const writer = createSerialTerminalWriter({ sessionId,
      write: args => window.electronAPI.serialTerminalWrite(args),
      canWrite: () => !disposed && live.current.connected && live.current.sessionId === sessionId,
      onError: message => { if (!disposed) { live.current.paused = true; setSendError(message); syncInputRef.current?.(); } },
      onSent: content => {
        if (disposed) return;
        if (content.includes('\x03')) live.current.showToast?.(tr("已写入中断字符 0x03，是否停止以设备端为准。"));
        if (live.current.settings.localEcho) termRef.current?.write(localEchoTerminalInput(content));
      },
    });
    writerRef.current = writer;
    syncInputRef.current?.();
    Promise.resolve().then(() => { if (!disposed) setSendError(''); });
    return () => { disposed = true; writer.dispose(); if (writerRef.current === writer) writerRef.current = null; };
  }, [connected, sessionId]);

  useEffect(() => {
    if (!active) actionsRef.current?.deactivate();
    else {
      if (!document.hidden) readerRef.current?.start();
      actionsRef.current?.resize();
    }
    syncInputRef.current?.();
  }, [active]);

  const confirmPaste = () => {
    const selected = paste;
    setPaste(null);
    if (!active || selected?.sessionId !== sessionId || selected.activation !== live.current.activation || !connected) { setNotice(tr("串口会话或界面已变化，未粘贴任何内容")); return; }
    actionsRef.current?.performPaste(selected.content);
  };
  const resume = () => {
    if (!writerRef.current?.resume()) { setNotice(tr("当前写入尚未完成，请稍后重试；旧输入不会重放")); return; }
    live.current.paused = false;
    setSendError('');
    setNotice('');
    syncInputRef.current?.();
  };
  const retryRead = () => {
    live.current.readFailed = false;
    setReadError('');
    readerRef.current?.start();
    syncInputRef.current?.();
  };
  const inputReady = active && connected && !replaying && !sendError && !readError;
  const aiSelected = aiSelection?.selected === true && aiSelection.sessionId === sessionId;
  const aiEmpty = !aiSelected && Array.isArray(snapshot.entries) && !snapshot.entries.some(row => row.sessionId === sessionId);
  const openSearch = () => {
    setSearchOpen(true);
    searchInputRef.current?.focus();
  };
  const closeSearch = () => {
    clearTimeout(searchTimer.current);
    actionsRef.current?.search.clear();
    setSearchOpen(false);
    setSearchResult('');
    setSearchQuery('');
    searchButtonRef.current?.focus();
  };
  const findMatch = previous => {
    clearTimeout(searchTimer.current);
    void actionsRef.current?.search.find(searchQuery, previous);
  };
  const updateQuery = value => {
    clearTimeout(searchTimer.current);
    actionsRef.current?.search.clear();
    setSearchQuery(value);
    setSearchResult('');
    if (value.trim()) searchTimer.current = setTimeout(() => actionsRef.current?.search.start(value), 120);
  };

  return <section aria-label={tr("串口终端")} className="space-y-3" onKeyDownCapture={event => {
    if (!active || paste || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return;
    event.preventDefault();
    event.stopPropagation();
    openSearch();
  }}>
    <div className="flex flex-wrap items-center gap-2"><AiContextButton disabled={!aiSelected && (!sessionId || aiEmpty)} context={() => {
      const text = actionsRef.current?.search.hasSearchSelection() ? '' : termRef.current?.getSelection() || '';
      return text.trim() ? { view: { origin: 'serial-selection', title: tr('串口终端选区'), question: tr('请分析这段已选择的串口上下文。'), text, deviceId: '' } }
        : { reference: { kind: 'serial', workspace: 'terminal', sessionId } };
    }} />{aiEmpty && <span className={`text-xs ${theme.textMuted}`}>{tr('没有可带入 AI 工作区的上下文。')}</span>}</div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p role="status" className={`inline-flex items-center gap-1.5 text-xs ${inputReady && focused ? 'text-emerald-500' : theme.textMuted}`}><TerminalSquare size={15} />{!connected ? tr("未连接 · 终端只读") : replaying ? tr("正在恢复最近输出，暂不可输入…") : sendError || readError ? tr("输入已暂停") : focused ? tr("输入已激活 · Ctrl+C 发送中断") : tr("已连接 · 点击终端后输入")}</p>
      <div className="flex flex-wrap gap-1.5"><button type="button" ref={searchButtonRef} onClick={openSearch} className={button} aria-expanded={searchOpen} aria-controls={searchOpen ? `${id}-search` : undefined} title={tr("查找（{0}）", { 0: 'Ctrl+F' })}><Search size={13} />{tr("查找")}</button><button type="button" onClick={() => actionsRef.current?.copy()} className={button} title="Ctrl+Shift+C"><Copy size={13} />{tr("复制选区")}</button><button type="button" onClick={() => actionsRef.current?.pasteClipboard()} disabled={!inputReady} className={button} title={tr("Ctrl+Shift+V；多行粘贴需确认")}><ClipboardPaste size={13} />{tr("粘贴")}</button><button type="button" onClick={() => actionsRef.current?.clearScreen()} className={button} title={tr("仅清理终端显示，不清除收发记录")}><Eraser size={13} />{tr("清屏")}</button><button type="button" onClick={onSave} disabled={busy || !snapshot.entries.length} className={button} title={tr("保存当前收发记录，可能包含敏感输入")}><Save size={13} />{saving ? tr("保存中…") : tr("保存收发记录")}</button></div>
    </div>
    {sendError && <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-amber-500"><span className="min-w-0 flex-1 break-words">{tr(sendError)}</span><button type="button" onClick={resume} disabled={!connected} className={button}>{tr("恢复输入")}</button></div>}
    {readError && <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-amber-500"><span className="min-w-0 flex-1 break-words">{tr(readError)}</span><button type="button" onClick={retryRead} className={button}>{tr("重试接收")}</button></div>}
    {notice && <p role="status" className="text-xs text-amber-500">{tr(notice)}</p>}
    {truncated && <p role="status" className="text-xs text-amber-500">{tr("终端较早输出已截断，仅恢复原始接收缓存中最近的内容；收发记录独立保留。")}</p>}
    {searchOpen && <div id={`${id}-search`} role="search" aria-label={tr("搜索终端输出")} className={`flex flex-wrap items-center gap-2 rounded-lg border p-2 ${theme.input}`}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSearch(); }
      }}>
      <div className="flex min-w-[12rem] flex-1 items-center gap-2">
        <Search size={14} aria-hidden="true" className={theme.textMuted} />
        <input ref={searchInputRef} value={searchQuery} maxLength={256} autoComplete="off" spellCheck={false} aria-label={tr("搜索终端输出")} placeholder={tr("搜索终端输出")}
          className={`min-w-0 flex-1 rounded border border-current/20 bg-transparent px-2 py-1.5 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-500 ${theme.text}`}
          onChange={event => updateQuery(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); findMatch(event.shiftKey); }
          }} />
      </div>
      {searchCount && <span data-serial-search-count className={`shrink-0 rounded-md bg-slate-400/10 px-2 py-1 text-xs font-medium tabular-nums ${theme.text}`}
        aria-label={tr("当前第 {0} 个匹配，共 {1} 个", { 0: searchCount.current, 1: searchCount.total })}>{searchCount.current}/{searchCount.total}</span>}
      <span role="status" className={`text-xs ${theme.textMuted}`}>{searchResult === 'found' ? tr("已定位匹配") : searchResult === 'none' ? tr("未找到匹配")
        : searchResult === 'unavailable' ? tr("未能加载终端搜索，请重试") : tr("仅查本地终端输出")}</span>
      <div className="flex gap-1">
        <button type="button" className={button} disabled={!searchQuery.trim()} onClick={() => findMatch(true)} title={tr("上一处匹配（{0}）", { 0: 'Shift+Enter' })} aria-label={tr("上一处匹配")}><ChevronUp size={14} /></button>
        <button type="button" className={button} disabled={!searchQuery.trim()} onClick={() => findMatch(false)} title="Enter" aria-label={tr("下一处匹配")}><ChevronDown size={14} /></button>
        <button type="button" className={button} onClick={closeSearch} title="Esc" aria-label={tr("关闭搜索")}><X size={14} /></button>
      </div>
    </div>}
    <div className={`rounded-lg border p-2 ${settings.style === 'classic' ? 'border-slate-600 bg-black' : isDark ? 'border-slate-600 bg-[#111827]' : 'border-slate-200 bg-slate-50'}`}><div ref={hostRef} className="h-[360px] min-w-0 overflow-hidden" /></div>
    <p className={`text-[11px] ${theme.textMuted}`}>{tr("终端最多回滚 {0} 个显示行，原始接收缓存上限 {1} MiB；较长文本可能折行。", { 0: SERIAL_TERMINAL_SCROLLBACK.toLocaleString(getLocale()), 1: 16 })}</p>
    <p className={`text-[11px] leading-5 ${theme.textMuted}`}>{tr("Tab 补全、方向键历史由设备端 Shell 支持；Ctrl+C / Ctrl+D / Ctrl+Z 原样交给设备，Ctrl+Shift+M 移出终端焦点。清屏只清显示，不清收发记录。保存的收发记录可能包含敏感输入。")}</p>
    <button ref={settingsButtonRef} type="button" aria-expanded={settings.expanded} aria-controls={`${id}-settings`} onClick={() => onSettings({ expanded: !settings.expanded })} className={`inline-flex items-center gap-1 rounded py-1 text-xs ${theme.textMuted}`}><ChevronDown size={13} className={settings.expanded ? '' : '-rotate-90'} />{tr("终端设置")}</button>
    {settings.expanded && <div id={`${id}-settings`} className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-400/20 p-3">
      <div className="w-40 space-y-1 text-xs"><label htmlFor={`${id}-style`}>{tr("终端样式")}</label><SelectMenu id={`${id}-style`} isDark={isDark} value={settings.style} onChange={style => onSettings({ style })} options={[{ value: 'current', label: tr("当前主题") }, { value: 'classic', label: tr("经典黑底") }]} /></div>
      <div className="w-40 space-y-1 text-xs"><label htmlFor={`${id}-enter`}>{tr("回车发送")}</label><SelectMenu id={`${id}-enter`} isDark={isDark} value={settings.enter} onChange={enter => onSettings({ enter })} options={[{ value: 'cr', label: tr("CR（默认）") }, { value: 'lf', label: 'LF' }, { value: 'crlf', label: 'CRLF' }]} /></div>
      <div className="w-40 space-y-1 text-xs"><label htmlFor={`${id}-backspace`}>{tr("退格发送")}</label><SelectMenu id={`${id}-backspace`} isDark={isDark} value={settings.backspace} onChange={backspace => onSettings({ backspace })} options={[{ value: 'del', label: tr("DEL（默认）") }, { value: 'bs', label: 'BS' }]} /></div>
      <label className="flex items-center gap-2 py-2 text-xs"><input type="checkbox" checked={settings.localEcho} onChange={event => onSettings({ localEcho: event.target.checked })} />{tr("本地回显")}</label><p className={`w-full text-[11px] ${theme.textMuted}`}>{tr("设备已回显字符时，请保持本地回显关闭，以免重复显示。改变设置不会发送数据。")}</p>
    </div>}
    {active && paste && connected && paste.sessionId === sessionId && <PasteConfirmation paste={paste} theme={theme} onConfirm={confirmPaste} onCancel={() => setPaste(null)} />}
  </section>;
}
