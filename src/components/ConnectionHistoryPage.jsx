import { memo, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Clock3, Copy, History, Loader2, Search, SearchX, Smartphone, Trash2, Wifi, X } from 'lucide-react';
import { membershipReadState } from '../shared/membershipEntitlements.js';
import MembershipLimitNotice from './MembershipLimitNotice.jsx';
import { tr, useLocale } from '../shared/i18n.js';
import { connectionHistoryView } from '../shared/connectionHistoryView.js';
import { assetNumber, historyGroups } from '../shared/deviceChannels.js';
import limits from '../../electron/lib/membership-limits.json' with { type: 'json' };

const ConnectionCard = memo(function ConnectionCard({ item, address, identifier, platform, title, result, theme: t, timeFormat, changing, onRemove, onConnect, showToast }) {
  const wireless = item.type === 'wifi';
  const Icon = wireless ? Wifi : Smartphone;
  const copyLabel = address ? tr('复制 IP') : tr('复制序列号');
  const time = new Date(item.timestamp);
  const pending = result?.status === 'loading';
  async function copy() {
    try {
      await navigator.clipboard.writeText(identifier);
      showToast(address ? tr('IP 已复制') : tr('序列号已复制'));
    } catch { showToast(tr('复制失败，请手动选择原文复制。')); }
  }
  return (
    <article className={`workbench-history-card group rounded-xl border p-4 transition-colors hover:border-emerald-500/60 focus-within:border-emerald-500/60 ${t.card}`}>
      <div className="flex items-start gap-3">
        <span className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${wireless ? 'bg-emerald-500/10 text-emerald-500' : 'bg-sky-500/10 text-sky-500'}`}>
          <Icon size={18} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          {title && <h4 className="workbench-history-name line-clamp-2 font-semibold leading-6" title={title}>{title}</h4>}
          <div className="workbench-history-address flex items-center">
            <code className={title ? `text-xs ${t.textMuted}` : 'text-sm font-semibold leading-6'}>{identifier}</code>
            <button type="button" onClick={copy} aria-label={copyLabel} title={copyLabel}
              className={`rounded-md p-1.5 transition-colors hover:bg-emerald-500/10 hover:text-emerald-500 ${t.textMuted}`}>
              <Copy size={14} aria-hidden="true" />
            </button>
          </div>
          <p className={`workbench-history-platform text-xs ${t.textMuted}`}>{platform} · {wireless ? 'Wi-Fi' : 'USB'}</p>
        </div>
        <button type="button" disabled={changing} onClick={() => onRemove(item)}
          aria-label={tr('删除连接记录 {0}', {0:item.deviceId})} title={tr('删除连接记录 {0}', {0:item.deviceId})}
          className={`inline-flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:opacity-50 ${t.textMuted}`}>
          <Trash2 size={15} aria-hidden="true" />
        </button>
      </div>
      {result && <p role={result.status === 'error' ? 'alert' : 'status'} className={`mt-2 break-all text-xs ${result.status === 'error' ? 'text-red-500' : 'text-emerald-500'}`}>{result.message}</p>}
      <div className="mt-auto pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-current/10 pt-3">
          <time className={`inline-flex items-center gap-1.5 text-xs tabular-nums ${t.textMuted}`}>
            <Clock3 size={13} aria-hidden="true" />{Number.isNaN(time.getTime()) ? '—' : timeFormat.format(time)}
          </time>
          {address ? <button type="button" disabled={pending} onClick={() => onConnect(address, item)}
            className={`inline-flex min-h-8 items-center justify-center gap-2 rounded-lg px-5 py-1.5 text-sm font-medium transition-colors disabled:opacity-50 ${t.button.primary}`}>
            {pending && <Loader2 size={14} className="animate-spin" />}{pending ? tr('连接中…') : tr('连接')}
          </button> : <span className={`text-xs ${t.textMuted}`}>{tr('USB 设备请重新插拔')}</span>}
        </div>
      </div>
    </article>
  );
});

export default function ConnectionHistoryPage({ entries, membership, names, results, theme: t, changing, onBack, onClear, onRemove, onConnect, onMembership, onRetryMembership, showToast, unlinked }) {
  const locale = useLocale();
  const [query, setQuery] = useState('');
  const [grouped, setGrouped] = useState(true);
  const search = useRef(null);
  const { matches, visibleCount, lockedCount, filtering } = connectionHistoryView(entries, membership, names, query);
  const membershipState = membershipReadState(membership);
  const countsReady = !lockedCount || membershipState === 'ready';
  const groups = historyGroups(matches,unlinked);
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(locale, {year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}), [locale]);
  const hint = tr('搜索设备名称、IP、端口或序列号');
  const clear = () => { setQuery(''); search.current?.focus(); };
  const card = row => <ConnectionCard key={JSON.stringify([row.item.id,row.item.deviceId])} {...row}
    theme={t} timeFormat={timeFormat} result={results[row.item.deviceId || row.address]} changing={changing}
    onRemove={onRemove} onConnect={onConnect} showToast={showToast} />;
  return (
    <section aria-label={tr('连接历史')} className={`workbench-history space-y-4 ${t.text}`}>
      <div className={`flex flex-wrap items-center gap-3 rounded-xl border p-4 ${t.card}`}>
        <button type="button" onClick={onBack}
          className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${t.button.secondary}`}>
          <ArrowLeft size={16} aria-hidden="true" />{tr('返回设备列表')}
        </button>
        <span role="status" aria-live="polite" className={`rounded-md bg-current/5 px-2 py-1 text-xs font-medium tabular-nums ${t.textMuted}`}>
          {!countsReady ? '—' : filtering ? `${matches.length} / ${visibleCount}` : visibleCount}{countsReady && !filtering && tr(' 条')}
        </span>
        {visibleCount > 0 && <>
          <div className="workbench-history-search relative min-w-0 flex-1">
            <Search size={16} aria-hidden="true" className={`pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 ${t.textMuted}`} />
            <input ref={search} type="search" autoComplete="off" spellCheck={false} aria-label={hint} value={query} placeholder={hint}
              onChange={event=>setQuery(event.target.value)} onKeyDown={event=>{if(event.key==='Escape' && !event.nativeEvent.isComposing){event.preventDefault();clear();}}}
              className={`h-10 w-full min-w-0 rounded-lg border pl-9 pr-10 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 [&::-webkit-search-cancel-button]:hidden ${t.input}`} />
            {query && <button type="button" aria-label={tr('清空搜索')} onClick={clear}
              className={`absolute right-1 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-md hover:bg-current/10 ${t.textMuted}`}><X size={16} /></button>}
          </div>
          {groups.length<matches.length && <button type="button" aria-pressed={grouped}
            onClick={()=>setGrouped(value=>!value)} className={`rounded-lg px-3 py-2 text-sm ${t.button.secondary}`}>
            {grouped ? tr('查看 {0} 条连接',{0:matches.length}) : tr('按设备查看')}
          </button>}
          <button type="button" disabled={changing || filtering} onClick={onClear}
            className={`ml-auto inline-flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-sm transition-colors enabled:hover:bg-red-500/10 enabled:hover:text-red-500 disabled:opacity-40 ${filtering ? 'invisible' : ''} ${t.textMuted}`}>
            <Trash2 size={14} aria-hidden="true" />{tr('清除历史')}
          </button>
        </>}
      </div>
      {countsReady && !matches.length && <div className={`flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed px-4 py-14 text-center ${t.card}`}>
        {filtering ? <SearchX size={30} className={t.textMuted} /> : <History size={30} className={t.textMuted} />}
        <p className="font-medium">{filtering ? tr('没有匹配的连接记录') : tr('暂无连接历史')}</p>
        {filtering ? <button type="button" onClick={clear} className={`rounded-lg px-3 py-2 text-sm ${t.button.secondary}`}>{tr('清空搜索')}</button>
          : <p className={`text-sm ${t.textMuted}`}>{tr('通过 Wi-Fi 连接设备后会显示在这里')}</p>}
      </div>}
      <div className="workbench-history-grid">
        {!grouped ? matches.map(card) : groups.map(group=>group.length===1 ? card(group[0]) :
          <details key={group[0].item.assetKey} className={`min-w-0 self-start rounded-xl border p-4 ${t.card}`}>
            <summary className="cursor-pointer break-words text-sm font-medium">
              {group[0].title || tr('资产号 {0}',{0:assetNumber(group[0].item.assetKey)})}
              <span className={`ml-2 text-xs ${t.textMuted}`}>{tr('查看 {0} 条连接',{0:group.length})}</span>
            </summary>
            <div className="mt-3 space-y-2">{group.map(card)}</div>
          </details>)}
      </div>
      {lockedCount > 0 && <MembershipLimitNotice state={membershipState} onRetry={onRetryMembership} onMembership={onMembership}
        className={`flex flex-wrap items-center justify-center gap-2 rounded-xl border border-dashed p-4 text-sm ${t.card} ${t.textMuted}`}>
        {tr('基础版可查看最近 {0} 条连接记录。本机还保存了 {1} 条。', {0:limits.freeConnectionHistoryLimit,1:lockedCount})}
      </MembershipLimitNotice>}
    </section>
  );
}
