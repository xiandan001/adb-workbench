import { tr, useLocale } from '../../shared/i18n.js';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { CaseSensitive, ChevronDown, ChevronUp, Ellipsis, History, Pause, Play, Search, X } from 'lucide-react';
import { createSshTerminalSearch, SSH_SCROLLBACK } from '../../shared/sshTerminalSearch.js';
import { installSshScrollback } from '../../shared/sshScrollback.js';
import { terminalShortcut, zoomFont } from '../../shared/sshTerminalShortcuts.js';
import './SshTerminal.css';
import AiContextButton from '../AiContextButton';
import { prepareTerminalPaste } from '../../shared/serialTerminalInput';
import { createSshTerminalReader, createSshTerminalWriter } from '../../shared/sshTerminalTransport';
import { sshResult } from '../../shared/sshWorkspace';
import { createSshInlineController } from '../../shared/sshInlineController';
import { acceptSshHistoryResult } from '../../shared/sshInlineHistory';
import { sshClipboardAction } from '../../shared/sshTerminalClipboard';
import SshInlineCompletion from './SshInlineCompletion';
import SshHistoryPanel from './SshHistoryPanel';
import SshFileContextMenu from './SshFileContextMenu';

function PasteDialog({ content, host, theme, onConfirm, onClose }) {
  useLocale();
  const ref = useRef(null); const id = useId();
  useEffect(() => { const dialog = ref.current; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} aria-labelledby={id} onCancel={event => { event.preventDefault(); onClose(); }} className={`m-auto w-[min(620px,calc(100vw-32px))] rounded-xl border p-4 backdrop:bg-black/50 ${theme.card} ${theme.text}`}>
    <h3 id={id} className="font-semibold">{tr("确认 SSH 粘贴")}</h3><p className={`mt-2 break-all text-xs leading-5 ${theme.textMuted}`}>{tr("目标：{0}。内容包含换行或控制字符，可能立即执行命令，请确认后继续。", { 0: host })}</p><textarea aria-label={tr("SSH 粘贴内容预览")} readOnly value={content} rows={6} className="wb-field mt-3 w-full resize-none font-mono text-xs" /><div className="mt-3 flex justify-end gap-2"><button type="button" onClick={onClose} className="wb-btn">{tr("取消")}</button><button type="button" onClick={() => { ref.current.close(); onConfirm(); }} className="wb-btn wb-primary">{tr("确认粘贴")}</button></div>
  </dialog>;
}

export default function SshTerminal({ session, terminal, active, historyRevision = 0, onNewTerminal, theme, isDark, showToast }) {
  const locale = useLocale();
  const id = useId();
  const hostRef = useRef(null); const searchRef = useRef(null); const apiRef = useRef(null);
  const [toolbarSlot, setToolbarSlot] = useState(null);
  const bindHost = useCallback(host => {
    hostRef.current = host;
    if (host) setToolbarSlot(host.closest('[data-ssh-terminal-pane]')?.querySelector('[data-ssh-toolbar-slot]') || null);
  }, []);
  const termRef = useRef(null); const readerRef = useRef(null); const writerRef = useRef(null);
  const inlineRef = useRef(null); const historyRef = useRef([]); const historyTicket = useRef(0); const alive = useRef(true);
  const historyAnchor = useRef(null); const findButton = useRef(null);
  const connected = session.status === 'connected' && terminal.status === 'ready';
  const live = useRef({ active, connected, generation: 0, replaying: true, paused: false, readFailed: false, showToast });
  const [replaying, setReplaying] = useState(true); const [error, setError] = useState('');
  const [notice, setNotice] = useState(''); const [paste, setPaste] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const [pausedScroll, setPausedScroll] = useState(false); const [query, setQuery] = useState('');
  const [style, setStyle] = useState('classic'); const paused = useRef(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [result, setResult] = useState(null);
  const [caseSensitive, setCaseSensitive] = useState(true);
  const [fontSize, setFontSize] = useState(13);
  const [copyOnSelect, setCopyOnSelect] = useState(false);
  const [popup, setPopup] = useState(null); const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState({ entries: [], paused: false, persistent: true });
  const loadedHistory = useRef(null);
  const [historyBusy, setHistoryBusy] = useState(false); const [historyError, setHistoryError] = useState('');
  const [shell, setShell] = useState(terminal.shellIntegration || { status: 'disabled', phase: 'unknown' });
  const [aiSelection, setAiSelection] = useState(null);
  const [aiOutput, setAiOutput] = useState('');
  useLayoutEffect(() => {
    live.current.hasOutput = aiOutput === `${session.id}/${terminal.id}` || terminal.endOffset > 0;
  }, [aiOutput, session.id, terminal.id, terminal.endOffset]);
  const button = 'ssh-term-button';
  const openSearch = () => {
    setHistoryOpen(false); setContextMenu(null);
    setSearchOpen(true);
    searchRef.current?.focus();
    searchRef.current?.select();
  };
  const closeSearch = () => {
    apiRef.current?.search.clear();
    setSearchOpen(false); setQuery('');
    termRef.current?.focus();
  };
  useLayoutEffect(() => { if (searchOpen) searchRef.current?.focus(); }, [searchOpen]);
  useLayoutEffect(() => { live.current.copyOnSelect = copyOnSelect; }, [copyOnSelect]);

  useLayoutEffect(() => {
    if (live.current.active !== active) live.current.generation++;
    Object.assign(live.current, { active, connected, showToast, integrating: terminal.shellIntegration?.status === 'enabling' });
    apiRef.current?.sync();
  }, [active, connected, showToast, terminal.shellIntegration?.status]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    historyRef.current = history.entries; inlineRef.current?.refresh();
  }, [history.entries]);
  useEffect(() => {
    if (!active) return undefined;
    const key = JSON.stringify([session.id, session.profileId, session.host, session.port, session.username, historyRevision]);
    if (loadedHistory.current === key) return undefined;
    let disposed = false; const ticket = ++historyTicket.current;
    Promise.resolve(window.electronAPI.sshHistoryList({ sessionId: session.id })).then(sshResult).then(result => {
      if (!disposed && ticket === historyTicket.current) {
        if (!result.cancelled) loadedHistory.current = key;
        setHistory(previous => acceptSshHistoryResult(previous, result)); setHistoryError('');
      }
    }).catch(failure => { if (!disposed && ticket === historyTicket.current) setHistoryError(failure.message); });
    return () => { disposed = true; };
  }, [active, historyRevision, session.id, session.profileId, session.host, session.port, session.username]);
  const historyAction = async (action, payload = {}) => {
    if (historyBusy) return; setHistoryBusy(true); setHistoryError(''); const ticket = ++historyTicket.current;
    loadedHistory.current = null;
    try {
      const method = { remove: 'sshHistoryRemove', clear: 'sshHistoryClear', pause: 'sshHistoryPause', favorite: 'sshHistoryFavorite' }[action];
      const result = sshResult(await window.electronAPI[method]({ sessionId: session.id, ...payload }));
      if (alive.current && ticket === historyTicket.current) {
        setHistory(previous => acceptSshHistoryResult(previous, result));
        if (action === 'pause') showToast?.(result.paused ? tr("已关闭此主机命令记忆，已有历史保留") : tr("已开启此主机命令记忆；未就绪的终端请新建后使用"));
      }
    } catch (failure) { if (alive.current) setHistoryError(failure.message); }
    finally { if (alive.current) setHistoryBusy(false); }
  };

  useEffect(() => {
    let disposed = false; let fitFrame; let resizeTimer; let clipboardPaste = false; let keyboardInput = false; let pasteRequest = 0;
    const host = hostRef.current;
    const term = new Terminal({ fontFamily: '"Cascadia Mono", Consolas, monospace', fontSize: 13, lineHeight: 1.15,
      scrollback: SSH_SCROLLBACK, cursorBlink: true, cursorStyle: 'bar', convertEol: false, scrollOnUserInput: false,
      disableStdin: true, altClickMovesCursor: false, windowOptions: {}, linkHandler: { activate: event => event.preventDefault() } });
    const fit = new FitAddon(); term.loadAddon(fit); term.open(host); termRef.current = term;
    const compactHistory = installSshScrollback(term);
    const search = createSshTerminalSearch({ term, host, onResult: value => {
      if (!disposed) setResult(previous => previous?.current === value?.current && previous?.total === value?.total &&
        previous?.unavailable === value?.unavailable ? previous : value);
    } });
    term.textarea.setAttribute('aria-label', tr("SSH 终端输入"));
    term.textarea.setAttribute('data-ssh-terminal-input', '');
    const inline = createSshInlineController({ term, host, getContext: () => live.current, getWriter: () => writerRef.current,
      getEntries: () => historyRef.current, onPopup: setPopup,
      onFocus: focused => { void window.electronAPI.sshTerminalFocus({ sessionId: session.id, terminalId: terminal.id, focused }).catch(() => {}); } });
    inlineRef.current = inline;
    const canInput = () => !disposed && live.current.active && live.current.connected && !live.current.integrating && !live.current.replaying && !live.current.paused && !live.current.readFailed && !document.hidden && document.hasFocus();
    const sync = () => { const disabled = !canInput(); term.options.disableStdin = disabled; term.textarea.readOnly = disabled; term.textarea.setAttribute('aria-disabled', String(disabled)); inline.sync(); };
    sync();
    const resizeRemote = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(async () => {
        if (disposed || !live.current.active || !live.current.connected || document.hidden) return;
        try { sshResult(await window.electronAPI.sshTerminalResize({ sessionId: session.id, terminalId: terminal.id, cols: term.cols, rows: term.rows })); }
        catch (failure) { if (!disposed) setNotice(failure.message); }
      }, 80);
    };
    const resize = () => {
      cancelAnimationFrame(fitFrame);
      fitFrame = requestAnimationFrame(() => { if (!disposed && host.clientWidth && host.clientHeight) { fit.fit(); resizeRemote(); } });
    };
    const copy = async (selected = term.getSelection(), silent = false) => {
      if (!selected) { live.current.showToast?.(tr("请先选择终端文本")); return; }
      try { await navigator.clipboard.writeText(selected); if (!disposed && !silent) live.current.showToast?.(tr("SSH 终端选区已复制")); }
      catch { if (!disposed) setNotice(tr("复制失败，请使用系统复制操作")); }
    };
    let selecting = false;
    const beginSelection = event => { selecting = event.isTrusted && event.button === 0 && live.current.copyOnSelect; };
    const endSelection = event => {
      if (!selecting) return;
      selecting = false;
      if (event.isTrusted && event.button === 0 && live.current.copyOnSelect && live.current.active &&
        !document.hidden && document.hasFocus() && term.hasSelection()) void copy(term.getSelection(), true);
    };
    const wheel = event => {
      if (!event.ctrlKey || event.altKey || event.metaKey || !live.current.active || !event.deltaY) return;
      event.preventDefault(); event.stopPropagation();
      setFontSize(value => zoomFont(value, event.deltaY < 0 ? 1 : -1));
    };
    host.addEventListener('mousedown', beginSelection, true);
    document.addEventListener('mouseup', endSelection);
    host.addEventListener('wheel', wheel, { capture: true, passive: false });
    const sendPaste = content => {
      if (!canInput()) return;
      term.focus(); clipboardPaste = true;
      try { term.paste(content); } finally { clipboardPaste = false; }
    };
    const requestPaste = content => {
      if (!canInput()) return;
      try {
        const checked = prepareTerminalPaste(content, 'cr');
        if (!checked.bytes) return;
        if (checked.requiresConfirmation) setPaste({ content, generation: live.current.generation }); else sendPaste(content);
      } catch (failure) { writerRef.current?.pause(failure.message); }
    };
    const pasteClipboard = async () => {
      if (!canInput()) return;
      term.focus(); const ticket = ++pasteRequest; const generation = live.current.generation;
      const stillIntended = () => ticket === pasteRequest && generation === live.current.generation && canInput() && document.activeElement === term.textarea;
      try { const text = await navigator.clipboard.readText(); if (stillIntended()) { if (!text) live.current.showToast?.(tr("剪贴板中没有文本")); else requestPaste(text); } }
      catch { if (stillIntended()) setNotice(tr("无法读取剪贴板，请使用系统粘贴操作")); }
    };
    const cancelClipboard = () => { pasteRequest++; };
    term.textarea.addEventListener('blur', cancelClipboard);
    const pasteEvent = event => { event.preventDefault(); event.stopImmediatePropagation(); requestPaste(event.clipboardData?.getData('text/plain') || ''); };
    host.addEventListener('paste', pasteEvent, true);
    term.attachCustomKeyEventHandler(event => {
      const shortcut = terminalShortcut(event);
      if (shortcut) {
        event.preventDefault();
        if (event.type !== 'keydown') return false;
        if (shortcut === 'search') openSearch();
        else if (shortcut === 'all') term.selectAll();
        else if (shortcut === 'leave') findButton.current?.focus();
        else if (canInput() && document.activeElement === term.textarea) {
          inline.invalidate(); writerRef.current?.enqueue(shortcut);
        }
        return false;
      }
      const clipboardAction = sshClipboardAction(event, term.hasSelection());
      if (clipboardAction) {
        event.preventDefault();
        if (event.type === 'keydown') { if (clipboardAction === 'copy') void copy(); else void pasteClipboard(); }
        return false;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'r') {
        event.preventDefault(); if (event.type === 'keydown') setHistoryOpen(value => !value); return false;
      }
      if (!canInput()) return false;
      if (inline.key(event)) { event.preventDefault(); return false; }
      return true;
    });
    const subscriptions = [term.parser.registerOscHandler(52, () => true), term.parser.registerOscHandler(8, () => true),
      term.onSelectionChange(() => {
        // With known output the AI button is already enabled. Materialize a
        // large selection only on copy or explicit handoff, not while dragging.
        if (!live.current.hasOutput) setAiSelection({ sessionId: session.id, terminalId: terminal.id, selected: Boolean(term.getSelection().trim()) });
      }),
      term.onKey(() => { keyboardInput = true; }),
      term.onData(data => { const userInput = keyboardInput || clipboardPaste; keyboardInput = false; if (!canInput() || document.activeElement !== term.textarea) return;
        if (!clipboardPaste && data === '\x03') writerRef.current?.interrupt(); else writerRef.current?.enqueue(data);
        inline.input(data, userInput);
      }),
      term.onResize(resizeRemote)];
    const visibility = () => { sync(); if (!live.current.active || document.hidden) { cancelClipboard(); readerRef.current?.pause(); } else { readerRef.current?.start(); resize(); } };
    const windowBlur = () => { cancelClipboard(); sync(); };
    document.addEventListener('visibilitychange', visibility); window.addEventListener('focus', sync); window.addEventListener('blur', windowBlur);
    const observer = new ResizeObserver(resize); observer.observe(host); resize();
    apiRef.current = { sync, resize, copy, pasteClipboard, sendPaste, search,
      clear() { inline.reset(); term.clear(); search.reset(); term.write('\x1b[2J\x1b[H'); },
      hide() {
        readerRef.current?.pause(); term.blur(); selecting = false;
        search.clear();
        Promise.resolve().then(() => {
          if (!disposed) { setPaste(null); setHistoryOpen(false); setContextMenu(null); setSearchOpen(false); setQuery(''); }
        });
      },
    };
    return () => {
      disposed = true; cancelClipboard(); readerRef.current?.dispose(); writerRef.current?.dispose();
      inline.dispose(); inlineRef.current = null; search.dispose();
      clearTimeout(resizeTimer); cancelAnimationFrame(fitFrame); observer.disconnect();
      subscriptions.forEach(item => item.dispose());
      host.removeEventListener('paste', pasteEvent, true); host.removeEventListener('wheel', wheel, true);
      host.removeEventListener('mousedown', beginSelection, true); document.removeEventListener('mouseup', endSelection);
      term.textarea.removeEventListener('blur', cancelClipboard);
      document.removeEventListener('visibilitychange', visibility); window.removeEventListener('focus', sync); window.removeEventListener('blur', windowBlur);
      compactHistory.dispose(); term.dispose(); apiRef.current = null; termRef.current = null;
    };
  }, [session.id, terminal.id]);

  useEffect(() => {
    termRef.current?.textarea?.setAttribute('aria-label', tr('SSH 终端输入'));
  }, [locale]);
  useEffect(() => {
    const term = termRef.current;
    if (!term || term.options.fontSize === fontSize) return;
    term.options.fontSize = fontSize;
    apiRef.current?.resize();
  }, [fontSize]);

  useEffect(() => {
    const term = termRef.current; if (!term) return;
    term.options.theme = style === 'classic' ? { background: '#000000', foreground: '#f1f5f9', cursor: '#5eead4', cursorAccent: '#000000', selectionBackground: '#24599d', selectionForeground: '#ffffff' }
      : isDark ? { background: '#111827', foreground: '#e5e7eb', cursor: '#34d399', selectionBackground: '#2563eb80' }
        : { background: '#f8fafc', foreground: '#0f172a', cursor: '#059669', selectionBackground: '#93c5fd80' };
  }, [isDark, style]);
  useEffect(() => {
    let disposed = false; const term = termRef.current;
    const reader = createSshTerminalReader({ sessionId: session.id, terminalId: terminal.id, api: window.electronAPI,
      write: data => new Promise(resolve => { const position = term.buffer.active.viewportY; term.write(data, () => {
        if (!disposed) { if (data.length) setAiOutput(`${session.id}/${terminal.id}`); if (paused.current) term.scrollToLine(position); } resolve(); }); }),
      onShellIntegration: value => { if (!disposed) { live.current.integrating = value.status === 'enabling'; setShell(previous => JSON.stringify(previous) === JSON.stringify(value) ? previous : value); inlineRef.current?.shell(value); apiRef.current?.sync(); } },
      onShellMarker: marker => { if (!disposed) inlineRef.current?.marker(marker); },
      onReplayChange: value => { if (!disposed) { live.current.replaying = value; setReplaying(value); apiRef.current?.sync(); } },
      onTruncated: () => { if (!disposed) { inlineRef.current?.reset(); term.reset(); apiRef.current?.search.reset(); apiRef.current?.sync(); setNotice(tr("SSH 较早输出已截断，仅恢复最近缓存")); } },
      onError: message => { if (!disposed) { live.current.readFailed = true; writerRef.current?.clearPending(); setError(message); apiRef.current?.sync(); } } });
    readerRef.current = reader;
    if (live.current.active && !document.hidden) reader.start();
    return () => { disposed = true; reader.dispose(); if (readerRef.current === reader) readerRef.current = null; };
  }, [session.id, terminal.id]);
  useEffect(() => {
    if (!connected) return undefined; let disposed = false;
    const writer = createSshTerminalWriter({ sessionId: session.id, terminalId: terminal.id, api: window.electronAPI,
      canWrite: () => !disposed && live.current.connected,
      onSent: () => { readerRef.current?.requestRead(); inlineRef.current?.refresh(); },
      onError: message => { if (!disposed) { live.current.paused = true; setError(message); apiRef.current?.sync(); } } });
    writerRef.current = writer; apiRef.current?.resize();
    return () => { disposed = true; writer.dispose(); if (writerRef.current === writer) writerRef.current = null; };
  }, [connected, session.id, terminal.id]);
  useEffect(() => { if (!active) apiRef.current?.hide(); else { if (!document.hidden) readerRef.current?.start(); apiRef.current?.resize(); } apiRef.current?.sync(); }, [active]);
  useEffect(() => {
    const textarea = termRef.current?.textarea; if (!textarea || !popup) return;
    textarea.setAttribute('aria-controls', `${id}-completion`); textarea.setAttribute('aria-activedescendant', `${id}-completion-${popup.index}`);
  }, [id, popup]);

  const aiSelected = aiSelection?.selected === true && aiSelection.sessionId === session.id && aiSelection.terminalId === terminal.id;
  const aiEmpty = !aiSelected && terminal.endOffset === 0 && aiOutput !== `${session.id}/${terminal.id}`;
  const historyHint = history.paused ? tr("不再记录新命令 · 已保存历史仍可使用")
    : shell.status === 'enabling' ? tr("正在自动准备命令记忆…") : shell.status === 'ready' ? tr("记忆已就绪 · Tab 只补入，Enter 执行")
      : tr(shell.error) || tr("此终端尚未识别命令 · 新终端自动准备（Bash 4.4+）");
  const status = !connected ? tr("只读 · 会话或终端未连接") : replaying ? tr("正在恢复输出…") : tr("选区 Ctrl+C 复制 · Ctrl+V 粘贴 · 右键更多");
  const toolbar = (
    <div className="ssh-term-toolbar flex shrink-0 items-center gap-1">
      <button type="button" ref={findButton} className={button} aria-label={tr("搜索 SSH 终端")} title={tr("搜索 SSH 终端") + ' · Ctrl+F'}
        aria-expanded={searchOpen} onClick={searchOpen ? closeSearch : openSearch}>
        <Search size={14} /><span className="ssh-term-label">{tr('查找')}</span>
      </button>
      <button type="button" ref={historyAnchor} aria-label={tr("命令历史")} aria-expanded={historyOpen} title={tr("Alt+R；Ctrl+R 仍是远端历史") + ' · ' + historyHint}
        onClick={() => setHistoryOpen(value => !value)} className={button}><History size={14} /><span className="ssh-term-label">{tr("命令历史")}</span></button>
      <button type="button" onClick={() => { paused.current = !pausedScroll; setPausedScroll(!pausedScroll); if (pausedScroll) termRef.current?.scrollToBottom(); }}
        className={button} aria-pressed={pausedScroll} aria-label={pausedScroll ? tr('跟随') : tr('暂停滚动')} title={tr("暂停只影响滚动，不停止接收")}>
        {pausedScroll ? <Play size={14} /> : <Pause size={14} />}<span className="ssh-term-label">{pausedScroll ? tr("跟随") : tr("暂停滚动")}</span>
      </button>
      <AiContextButton className="ssh-term-ai" label={<span className="ssh-ai-caption">{tr('准备 AI 分析')}</span>} disabled={!aiSelected && (!session.id || !terminal.id || aiEmpty)} context={() => {
        const text = termRef.current?.getSelection() || '';
        return text.trim() ? { view: { origin: 'ssh-selection', title: tr('SSH 终端选区'), question: tr('请分析这段已选择的 SSH 上下文。'), text, deviceId: '' } }
          : { reference: { kind: 'ssh', sessionId: session.id, terminalId: terminal.id } };
      }} />
      {aiEmpty && <span className="sr-only">{tr('没有可带入 AI 工作区的上下文。')}</span>}
      <button type="button" aria-label={tr("SSH 终端设置")} title={tr("更多操作") + ' · ' + tr("SSH 终端设置") + ' · ' + fontSize + 'px'} aria-haspopup="menu" aria-expanded={Boolean(contextMenu?.settings)}
        className={button} onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          setHistoryOpen(false);
          setContextMenu({ settings:true, x:rect.right - 210, y:rect.bottom + 4, selection:termRef.current?.getSelection() || '' });
        }}><Ellipsis size={17} /></button>
    </div>
  );
  return <section aria-label={tr("SSH 终端 {0}", { 0: tr(terminal.title) || terminal.id })} className="ssh-terminal-view flex h-full min-h-0 min-w-0 flex-col gap-1.5">
    {active && (toolbarSlot ? createPortal(toolbar,toolbarSlot) : toolbar)}
    {(!connected || replaying) && <p role="status" className={`shrink-0 text-xs ${theme.textMuted}`}>{status}</p>}
    {searchOpen && <div className={`ssh-term-search flex shrink-0 items-center gap-1 rounded-lg border p-1 ${theme.input}`}
      role="search" aria-label={tr("搜索 SSH 终端")} onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSearch(); }
        if (event.key.toLowerCase() === 'f' && event.ctrlKey) { event.preventDefault(); event.stopPropagation(); openSearch(); }
      }}>
      <Search size={14} aria-hidden="true" className={`ml-1 ${theme.textMuted}`} />
      <input ref={searchRef} aria-label={tr("搜索 SSH 终端")} value={query} maxLength={256} autoComplete="off" spellCheck={false}
        onChange={event => { setQuery(event.target.value); apiRef.current?.search.update(event.target.value, caseSensitive); }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault(); event.stopPropagation(); apiRef.current?.search.move(event.shiftKey);
          }
        }} placeholder={tr("搜索当前终端缓存")} className="min-w-0 flex-1 bg-transparent px-1 text-xs outline-none" />
      <span role="status" data-ssh-search-count="" className={`shrink-0 text-xs tabular-nums ${result?.total === 0 ? 'text-amber-500' : theme.textMuted}`}>
        {result?.unavailable ? tr('查找失败') : result ? `${result.current}/${result.total}` : query.trim() ? '…' : ''}
      </span>
      <button type="button" className={button} aria-label={tr('区分大小写')} title={tr('区分大小写')} aria-pressed={caseSensitive}
        onClick={() => { setCaseSensitive(!caseSensitive); apiRef.current?.search.update(query, !caseSensitive); }}><CaseSensitive size={16} /></button>
      <button type="button" aria-label={tr("上一处 SSH 终端匹配")} title={tr('上一处 SSH 终端匹配') + ' · Shift+Enter'} disabled={!query.trim()} onClick={() => apiRef.current?.search.move(true)} className={button}><ChevronUp size={15} /></button>
      <button type="button" aria-label={tr("下一处 SSH 终端匹配")} title="Enter" disabled={!query.trim()} onClick={() => apiRef.current?.search.move()} className={button}><ChevronDown size={15} /></button>
      <button type="button" aria-label={tr('关闭搜索')} title="Esc" onClick={closeSearch} className={button}><X size={14} /></button>
    </div>}
    {active && historyOpen && <SshHistoryPanel anchorRef={historyAnchor} history={history} busy={historyBusy} error={tr(historyError)} theme={theme} onClose={() => setHistoryOpen(false)} onAction={historyAction}
      hint={historyHint} onRetry={connected && !history.paused && !['ready', 'enabling'].includes(shell.status) ? onNewTerminal : null} onSelect={command => {
      termRef.current?.focus(); if (inlineRef.current?.accept(command)) { setHistoryOpen(false); showToast?.(tr("已补入终端，尚未执行")); } else showToast?.(tr("请在已识别的 Bash 提示符行尾输入匹配前缀，或清空当前输入后再补入"));
    }} />}
    {!historyOpen && historyError && <p role="status" className="shrink-0 text-[10px] text-amber-500">{tr(historyError)}</p>}
    {error && <div role="alert" className="flex shrink-0 items-center gap-2 text-xs text-amber-500"><span className="min-w-0 flex-1 break-words">{tr(error)}</span><button type="button" disabled={!connected} onClick={() => { if (!writerRef.current?.resume()) return; live.current.paused = false; live.current.readFailed = false; setError(''); readerRef.current?.start(); apiRef.current?.sync(); }} className={button}>{tr("恢复输入")}</button></div>}
    {notice && <p role="status" className={`shrink-0 text-[10px] ${theme.textMuted}`}>{tr(notice)}</p>}
    <div className={`min-h-0 flex-1 overflow-hidden rounded p-1 ${style === 'classic' ? 'bg-black' : isDark ? 'bg-[#111827]' : 'bg-slate-50'}`}><div ref={bindHost} className="h-full min-h-0 min-w-0" onContextMenuCapture={event => {
      event.preventDefault(); event.stopPropagation();
      setHistoryOpen(false); inlineRef.current?.invalidate();
      setContextMenu({ x: event.clientX, y: event.clientY, selection: termRef.current?.getSelection() || '' });
    }} /></div>
    {active && contextMenu?.settings && <SshFileContextMenu {...contextMenu} label={tr("SSH 终端设置")} theme={theme} onClose={() => setContextMenu(null)} items={[
      {id:'copy-selection',label:tr('复制选区 · Ctrl+C'),disabled:!contextMenu.selection},
      {id:'paste',label:tr('粘贴 · Ctrl+V'),disabled:!connected || replaying || shell.status === 'enabling' || Boolean(error)},
      {id:'select-all',label:tr('全选终端内容')+' · Ctrl+A'},
      {id:'clear',label:tr('清空 SSH 终端屏幕')},
      {id:'larger',separator:true,label:tr('放大字号 · Ctrl + 向上滚轮'),disabled:fontSize >= 28},
      {id:'smaller',label:tr('缩小字号 · Ctrl + 向下滚轮'),disabled:fontSize <= 9},
      {id:'default',label:tr('重置字号（当前 {0}px）',{0:fontSize}),disabled:fontSize===13},
      {id:'style',separator:true,label:style==='classic' ? tr("当前主题") : tr("经典黑底")},
      {id:'copy',label:copyOnSelect ? tr('选中即复制：开启') : tr('选中即复制：关闭')},
      {id:'help',separator:true,disabled:true,label:tr('Ctrl+Shift+A / F 发送到远端')},
    ]} onAction={action => {
      if (action==='copy-selection') void apiRef.current?.copy(contextMenu.selection);
      if (action==='paste') { void apiRef.current?.pasteClipboard(); return; }
      if (action==='select-all') termRef.current?.selectAll();
      if (action==='clear') apiRef.current?.clear();
      if (action==='copy') setCopyOnSelect(value=>!value);
      if (action==='style') setStyle(value=>value==='classic'?'current':'classic');
      if (action==='default') setFontSize(13);
      if (action==='larger' || action==='smaller') setFontSize(value=>zoomFont(value,action==='larger'?1:-1));
      termRef.current?.focus();
    }} />}
    {active && contextMenu && !contextMenu.settings && <SshFileContextMenu {...contextMenu} label={tr("SSH 终端操作")} theme={theme} onClose={() => setContextMenu(null)} items={[
      { id: 'copy', label: tr("复制选区 · Ctrl+C"), disabled: !contextMenu.selection },
      { id: 'paste', label: tr("粘贴 · Ctrl+V"), disabled: !connected || replaying || shell.status === 'enabling' || Boolean(error) },
      { id: 'selectAll', label: tr("全选终端内容"), separator: true },
    ]} onAction={action => {
      if (action === 'copy') { void apiRef.current?.copy(contextMenu.selection); termRef.current?.focus(); }
      else if (action === 'paste') void apiRef.current?.pasteClipboard();
      else if (action === 'selectAll') { termRef.current?.focus(); termRef.current?.selectAll(); }
    }} />}
    {active && popup && <SshInlineCompletion id={`${id}-completion`} popup={popup} theme={theme} onAccept={command => inlineRef.current?.accept(command)} />}
    {active && paste && <PasteDialog content={paste.content} host={`${session.username}@${session.host} · ${tr(terminal.title)}`} theme={theme} onClose={() => setPaste(null)} onConfirm={() => { const selected = paste; setPaste(null); if (selected.generation === live.current.generation) apiRef.current?.sendPaste(selected.content); }} />}
  </section>;
}
