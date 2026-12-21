import { tr, getLocale, useLocale } from '../../shared/i18n.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Star, Trash2, X } from 'lucide-react';
import { inlinePlacement } from '../../shared/sshInlineCompletion';
import { isDarkTheme } from '../../shared/theme.js';

const ROW_HEIGHT = 30;
const WINDOW_ROWS = 22; // The entire popover is at most 280px tall, plus overscan.

export default function SshHistoryPanel({ anchorRef, history, busy, error, theme, onClose, onSelect, onAction, hint, onRetry }) {
  useLocale();
  const panel = useRef(null); const [position, setPosition] = useState(null);
  const [query, setQuery] = useState('');
  const [favorites, setFavorites] = useState(false);
  const needle = query.trim().toLocaleLowerCase();
  const entries = useMemo(() => history.entries.filter(entry => (!favorites || entry.favorite) &&
    (!needle || entry.command.toLocaleLowerCase().includes(needle))), [history.entries, favorites, needle]);
  const list = useRef(null);
  const [first, setFirst] = useState(0);
  const start = Math.max(0, Math.min(first, entries.length - WINDOW_ROWS));
  const end = Math.min(entries.length, start + WINDOW_ROWS);
  const resetScroll = () => {
    list.current.scrollTop = 0;
    setFirst(0);
  };
  const search = useRef(null);
  const button = 'wb-btn wb-compact';
  useLayoutEffect(() => {
    const place = event => {
      if (event?.type === 'scroll' && !event.target.contains?.(anchorRef.current)) return;
      const anchor = anchorRef.current?.getBoundingClientRect(); if (!anchor || !panel.current) return;
      setPosition(inlinePlacement({ x: anchor.left, y: anchor.top, lineHeight: anchor.height, width: 520,
        height: Math.min(280, panel.current.scrollHeight), viewportWidth: window.innerWidth, viewportHeight: window.innerHeight }));
    };
    place(); search.current?.focus({preventScroll:true});
    const observer = new ResizeObserver(place); observer.observe(panel.current);
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [anchorRef]);
  useEffect(() => {
    const outside = event => { if (!panel.current?.contains(event.target) && !anchorRef.current?.contains(event.target)) onClose(); };
    const escape = event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); anchorRef.current?.focus(); } };
    const visibility = () => { if (document.hidden) onClose(); };
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', escape, true); document.addEventListener('visibilitychange', visibility);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true); document.removeEventListener('visibilitychange', visibility); };
  }, [anchorRef, onClose]);
  return createPortal(<section ref={panel} data-dark={isDarkTheme(theme)} aria-label={tr("SSH 本地命令历史")} style={{ ...position, visibility: position ? 'visible' : 'hidden', width: position?.width || 'min(520px, calc(100vw - 16px))', maxHeight: 'min(280px, calc(100vh - 16px))' }} className={`fixed z-[500] flex flex-col overflow-hidden rounded-lg border p-2 shadow-xl ${theme.card} ${theme.text}`}>
    <div className="flex shrink-0 flex-wrap items-center gap-1"><input ref={search} aria-label={tr("搜索 SSH 命令历史")} placeholder={tr("搜索本地主机历史 · 点击只补入，不执行")} value={query} onChange={event => { resetScroll(); setQuery(event.target.value); }} className="wb-field wb-compact min-w-28 flex-1" />
      <button type="button" aria-pressed={favorites} title={tr('仅看收藏')} aria-label={tr('仅看收藏')} onClick={()=>{ resetScroll(); setFavorites(value=>!value); }} className="wb-icon-btn wb-compact">
        <Star size={13} className={favorites ? 'fill-amber-400 text-amber-500' : ''} />
      </button>
      <button type="button" disabled={busy} onClick={() => onAction('pause', { paused: !history.paused })} className={button}>{history.paused ? tr("开启记忆") : tr("关闭记忆")}</button>
      <button type="button" disabled={busy || !history.entries.length} onClick={() => onAction('clear')} className="wb-btn wb-compact wb-danger">{tr("清空历史")}</button><button type="button" aria-label={tr("收起 SSH 命令历史")} onClick={onClose} className="wb-icon-btn wb-compact wb-ghost"><X size={12} /></button></div>
    <div className={`mt-1 flex shrink-0 items-center gap-1 text-[11px] ${theme.textMuted}`}>
      <span className="min-w-0 flex-1 truncate" title={hint}>{hint}</span>
      {onRetry && <button type="button" title={tr('在新终端自动准备命令识别，不向当前运行的程序注入命令')} onClick={()=>{onClose();onRetry();}} className={button}>{tr("新终端重试")}</button>}
    </div>
    <p className={`mt-1 shrink-0 text-[10px] ${theme.textMuted}`}>{tr("新终端默认准备 Bash 命令记忆，按主机加密保存在本机；重复命令合并。Ctrl+R 使用远端历史。{0}{1}", { 0: history.persistent === false ? tr(" 当前仅保存在内存。") : '', 1: history.paused ? tr(" 已关闭新记录。") : '' })}</p>
    <p className={`mt-1 shrink-0 text-[10px] ${theme.textMuted}`}>{tr("密码输入、行首空格、远端明确忽略的命令及明显含凭据的命令不记录；远端关闭 history 时也不记录，不导入旧历史。")}</p>
    {(error || history.warning) && <p role="status" className="mt-1 max-h-12 shrink-0 overflow-auto text-[10px] text-amber-500">{tr(error || history.warning)}</p>}
    <div ref={list} className="mt-1 min-h-0 max-h-44 overflow-auto" style={{ overflowAnchor:'none' }}
      onScroll={event=>setFirst(Math.max(0, Math.floor(event.currentTarget.scrollTop / ROW_HEIGHT) - 6))}>
      {start>0 && <div aria-hidden="true" style={{height:start * ROW_HEIGHT}}/>}
      {entries.slice(start,end).map(entry => <div key={entry.id} style={{height:ROW_HEIGHT}} className="flex min-w-0 items-center gap-1 rounded hover:bg-emerald-500/10">
        <button type="button" aria-label={entry.favorite ? tr('取消收藏命令') : tr('收藏命令')}
          aria-pressed={Boolean(entry.favorite)} disabled={busy} onClick={() => onAction('favorite', { id:entry.id, favorite:!entry.favorite })}
          className="rounded p-1.5 hover:bg-amber-500/15 disabled:opacity-40">
          <Star size={13} className={entry.favorite ? 'fill-amber-400 text-amber-500' : theme.textMuted}/>
        </button>
        <button type="button" onClick={() => onSelect(entry.command)}
          title={tr("{0}\n{1} · 使用 {2} 次\n点击仅补入，不执行", { 0: entry.command, 1: new Date(entry.lastUsed).toLocaleString(getLocale()), 2: entry.count })}
          className="min-w-0 flex-1 truncate rounded px-1 py-1 text-left font-mono text-xs">{entry.command}</button>
        <button type="button" aria-label={tr("删除历史命令 {0}", { 0: entry.command })} disabled={busy} onClick={() => onAction('remove', { id: entry.id })} className="wb-icon-btn wb-compact wb-danger"><Trash2 size={11} /></button>
      </div>)}
      {end<entries.length && <div aria-hidden="true" style={{height:(entries.length-end) * ROW_HEIGHT}}/>}
      {!entries.length && <p className={'py-2 text-center text-xs ' + theme.textMuted}>
        {favorites && !needle ? tr('暂无收藏命令') : history.entries.length ? tr("没有匹配的历史命令") : history.paused ? tr("命令记忆已关闭，开启后会记录新命令") : tr("暂无记录；请查看终端状态是否显示“记忆已就绪”")}
      </p>}
    </div>
  </section>, document.body);
}
