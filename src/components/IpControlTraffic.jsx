import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { formatHex } from '../shared/serialFormat.js';
import { tr, useLocale } from '../shared/i18n.js';
import { captureIpRecord, ipDirection, ipTransport, rowEndpoint } from '../shared/ipTrafficRecord.js';
import { ipResponseRecord } from '../shared/ipControlModel.js';
import { serialTransactionEvidence } from '../shared/serialTransactions.js';
import IpControlRecordDetail from './IpControlRecordDetail.jsx';
import IpControlRecordControls from './IpControlRecordControls.jsx';
import SerialTransactionsView from './SerialTransactionsView.jsx';

function focusRawRecord(node, id) {
  const target = node?.querySelector(`[data-ip-record-id="${id}"]`);
  if (!target) return false;
  target.scrollIntoView({ block: 'nearest', behavior: 'auto' }); target.focus({ preventScroll: true });
  return true;
}

function TrafficRow({ row, view, theme, clock, onSelect, highlighted }) {
  const dir = ipDirection(row.direction), address = rowEndpoint(row, view);
  return <li className="min-w-0 border-b border-slate-400/15 last:border-0">
    <button type="button" data-ip-record-id={row.id} aria-current={highlighted ? 'true' : undefined} aria-haspopup="dialog" aria-label={tr('查看 {0} 记录 {1}', { 0: dir, 1: row.id })}
      onClick={event => onSelect(row, event.currentTarget)}
      className={`block w-full min-w-0 px-3 py-2 text-left hover:bg-slate-400/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-500 ${highlighted ? 'bg-emerald-500/15 ring-1 ring-inset ring-emerald-500/70' : ''}`}>
      <span className={`flex min-w-0 items-center gap-2 text-[11px] ${theme.textMuted}`}>
        <span className={`shrink-0 font-semibold ${row.direction === 'RX' ? 'text-emerald-500' : 'text-sky-500'}`}>{dir}</span>
        <time className="shrink-0 tabular-nums">{clock.format(row.at)}</time>
        <span title={address} className="truncate font-mono">{address}</span><span className="shrink-0">{row.hex.length / 2} B</span>
        {row.protocol ? <span className="truncate text-emerald-500">{tr('完整报文')}</span> : <span className="truncate">{ipTransport(view?.mode)}</span>}
        <ChevronRight aria-hidden="true" size={13} className="ml-auto shrink-0" />
      </span>
      <code className="mt-1 block truncate font-mono text-xs">{row.hex ? formatHex(row.hex.slice(0, 128)) + (row.hex.length > 128 ? ' …' : '') : tr('空数据报（0 B）')}</code>
    </button>
  </li>;
}

export default function IpControlTraffic({ theme, entries, omitted, view, busy, onCleared, showToast }) {
  const locale = useLocale(), scroll = useRef(null), trigger = useRef(null);
  const [frozen, setFrozen] = useState(null), [selected, setSelected] = useState(null);
  const [viewMode, setViewMode] = useState('desk'), [highlighted, setHighlighted] = useState(null);
  const pendingRecord = useRef(null), liveScope = useRef(null), displayedScope = useRef(null);
  const liveSnapshot = useMemo(() => ({ ...view, entries, transactions: view?.transactions || [], omitted }), [view, entries, omitted]);
  const displayed = frozen || liveSnapshot, rows = displayed.entries, transactions = displayed.transactions;
  const showRaw = viewMode !== 'transactions', showResponses = viewMode !== 'raw';
  const evicted = transactions.some(item => serialTransactionEvidence(item).some(([, id]) => id && !ipResponseRecord(displayed, view, id)));
  const clock = useMemo(() => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hour12: false }), [locale]);
  useLayoutEffect(() => {
    liveScope.current = view; displayedScope.current = displayed;
    return () => { liveScope.current = null; displayedScope.current = null; };
  }, [view, displayed]);
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    if (pendingRecord.current !== null) {
      focusRawRecord(node, pendingRecord.current); pendingRecord.current = null;
    } else if (!frozen) node.scrollTop = node.scrollHeight;
  }, [rows, frozen, showRaw, highlighted]);
  function inspect(row, button) {
    const snapshot = displayedScope.current, existing = ipResponseRecord(snapshot, liveScope.current, row.id);
    if (!existing) return;
    trigger.current = button; setSelected(captureIpRecord(existing, snapshot));
  }
  function locate(id) {
    const snapshot = displayedScope.current;
    if (!ipResponseRecord(snapshot, liveScope.current, id)) return;
    setFrozen(snapshot); setHighlighted(id); pendingRecord.current = id;
    if (focusRawRecord(scroll.current, id)) pendingRecord.current = null;
    if (viewMode === 'transactions') setViewMode('desk');
  }
  return <section className="ip-control-records serial-records min-w-0 space-y-3">
    <div className="flex flex-wrap items-center gap-2"><h3 className="text-sm font-medium">{tr('收发记录')}</h3><span className={`rounded-lg border border-slate-400/20 px-2.5 py-1.5 text-xs ${theme.textMuted}`}>HEX</span>
      <IpControlRecordControls view={view} disabled={busy || !entries.length} theme={theme} onCleared={onCleared} showToast={showToast}
        paused={Boolean(frozen)} onTogglePause={() => { pendingRecord.current = null; setHighlighted(null); setFrozen(previous => previous ? null : liveSnapshot); }} /></div>
    <div role="group" aria-label={tr('IP Control 记录视图')} className="inline-flex max-w-full flex-wrap rounded-lg border border-slate-400/20 p-0.5">
      {[['desk', tr('协议应答台')], ['raw', tr('原始收发')], ['transactions', tr('命令响应')]].map(([value, label]) => <button key={value} type="button" aria-pressed={viewMode === value}
        onClick={() => { setViewMode(value); setHighlighted(null); pendingRecord.current = null; }} className={`rounded-md px-2.5 py-1 text-xs ${viewMode === value ? 'bg-emerald-500/15 text-emerald-500' : theme.textMuted}`}>{label}{value === 'transactions' && transactions.length ? ` ${transactions.length}` : ''}</button>)}
    </div>
    <div className="serial-record-panes" data-split={showRaw && showResponses}>
    {showRaw && <section aria-label={tr('原始收发')} className="min-w-0 space-y-2"><h4 className="text-xs font-medium">{tr('原始收发')}</h4>
    <div ref={scroll} role="region" aria-label={tr('网络收发记录')} tabIndex={-1} style={{ height: 308 }} className={`min-w-0 overflow-auto rounded-lg border ${theme.input}`}>
      {rows.length ? <ul>{rows.map(row => <TrafficRow key={row.id} row={row} view={displayed} theme={theme} clock={clock} onSelect={inspect} highlighted={row.id === highlighted} />)}</ul>
        : <p className={`flex h-full items-center justify-center px-5 text-center text-xs ${theme.textMuted}`}>{tr('暂无收发记录')}</p>}
    </div>
    <p className={`text-[11px] ${theme.textMuted}`}>{tr('最近 {0} 条 · HEX', { 0: rows.length })}{displayed.omitted && ' · ' + tr('较早的记录未显示。')}{tr(' · 点击记录查看完整内容')}</p>
    </section>}
    {showResponses && <section aria-label={tr('命令响应')} className="min-w-0 space-y-2"><h4 className="text-xs font-medium">{tr('命令响应')}</h4>
      <SerialTransactionsView transactions={transactions} entries={rows} following={!frozen} theme={theme} onRecord={locate}
        onFollowing={following => { if (!following) setFrozen(previous => previous || liveSnapshot); }} label={tr('IP Control 命令响应')}
        ambiguityHelp={view?.mode === 'udp' ? tr('TCL 通用回执不含指令编号；复用同一远端和本地端口仍可能混淆。超时或冲突后，请更换本地端口（或填 0 自动分配）再启用 UDP，不会自动重发。') : undefined}
        description={tr('显示最近 200 条已识别事务。网络写入不代表设备执行成功；状态以收到的协议回执为准，不会自动重发。')} />
      {evicted && <p className={`text-[11px] ${theme.textMuted}`}>{tr('部分原始记录已移出当前缓存。')}</p>}
      {view?.mode === 'udp' && <p className={`text-[11px] leading-5 ${theme.textMuted}`}>{tr('按数据报识别，未匹配不等于设备未执行。')}</p>}
    </section>}
    </div>
    <p role="status" className={`text-[11px] ${theme.textMuted}`}>{frozen ? tr('已暂停滚动，仍持续接收') : tr('跟随最新')}</p>
    {selected && <IpControlRecordDetail record={selected} clock={clock} theme={theme} trigger={trigger} fallback={scroll} onClose={() => setSelected(null)} />}
  </section>;
}
