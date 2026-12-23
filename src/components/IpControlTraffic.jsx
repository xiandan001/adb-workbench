import useTrafficHeight from '../shared/useTrafficHeight.js';
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { formatHex } from '../shared/serialFormat.js';
import { tr, useLocale } from '../shared/i18n.js';
import { captureIpRecord, ipDirection, ipTransport, rowEndpoint } from '../shared/ipTrafficRecord.js';
import { ipResponseRecord } from '../shared/ipControlModel.js';
import { serialTransactionEvidence } from '../shared/serialTransactions.js';
import IpControlRecordDetail from './IpControlRecordDetail.jsx';
import IpControlRecordControls from './IpControlRecordControls.jsx';
import SerialRecordTabs from './SerialRecordTabs.jsx';
import SerialTransactionsView from './SerialTransactionsView.jsx';
import { TrafficBytePreview } from './TrafficBytes.jsx';
import TrafficRelation from './TrafficRelation.jsx';
import { replyLinks } from '../shared/trafficRecords.js';
import TrafficTools from './TrafficTools.jsx';
import { useIpHistory, useTrafficFilter } from '../shared/useTrafficFilter.js';
import useSerialRecordView from '../shared/useSerialRecordView.js';

function focusRawRecord(node, id) {
  const target = node?.querySelector(`[data-ip-record-id="${id}"]`);
  if (!target) return false;
  target.scrollIntoView({ block: 'nearest', behavior: 'auto' }); target.focus({ preventScroll: true });
  return true;
}

const ROW_HEIGHT=56;

const TrafficRow = memo(function TrafficRow({ row, address, mode, theme, clock, onSelect, highlighted, verdict, top, linked, onJump, compare }) {
  const dir = ipDirection(row.direction);
  return <li data-linked={Boolean(linked)} style={{height:ROW_HEIGHT,top}} className="traffic-row min-w-0 border-b border-slate-400/15 last:border-0">
    <button type="button" data-ip-record-id={row.id} aria-current={highlighted ? 'true' : undefined} aria-haspopup="dialog" aria-label={tr('查看 {0} 记录 {1}', { 0: dir, 1: row.id })}
      onClick={event => onSelect(row, event.currentTarget)}
      className={`block w-full min-w-0 px-3 py-2 text-left hover:bg-slate-400/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-500 ${highlighted ? 'bg-emerald-500/15 ring-1 ring-inset ring-emerald-500/70' : ''}`}>
      <span className={`flex min-w-0 items-center gap-2 text-[11px] ${theme.textMuted}`}>
        <span className={`shrink-0 font-semibold ${row.direction === 'RX' ? 'text-emerald-500' : 'text-sky-500'}`}>{dir}</span>
        <time className="shrink-0 tabular-nums">{clock.format(row.at)}</time>
        <span title={address} className="truncate font-mono">{address}</span><span className="shrink-0">{row.hex.length / 2} B</span>
        {row.protocol ? <span className="truncate text-emerald-500">{tr('完整报文')}</span> : <span className="truncate">{ipTransport(mode)}</span>}
        {verdict && <span data-ip-reply-verdict={verdict} className={verdict === 'pass' ? 'font-semibold text-emerald-500' : 'font-semibold text-red-500'}>{verdict.toUpperCase()}</span>}
        <ChevronRight aria-hidden="true" size={13} className="ml-auto shrink-0" />
      </span>
      {compare && row.hex ? <TrafficBytePreview className="mt-1 font-mono text-xs" hex={row.hex}/> :
        <code className="mt-1 block truncate font-mono text-xs">{row.hex ? formatHex(row.hex.slice(0, 128)) + (row.hex.length > 128 ? ' …' : '') : tr('空数据报（0 B）')}</code>}
    </button>
    <TrafficRelation compact links={linked} onJump={onJump}/>
  </li>;
});

export default function IpControlTraffic({ theme, isDark, entries, omitted, view, busy, onCleared, showToast, extraActions, api, onCreateFlow, onMaximize, maximized, active = true }) {
  const locale = useLocale(), scroll = useRef(null), trigger = useRef(null);
  const [frozen, setFrozen] = useState(null), [selected, setSelected] = useState(null);
  const { container, viewMode, wide, setViewMode } = useSerialRecordView();
  const [compare,setCompare] = useState(false);
  const [scrollTop,setScrollTop] = useState(0);
  const [archiveTarget,setArchiveTarget] = useState(null);
  const showRaw = viewMode !== 'transactions', showResponses = viewMode !== 'raw';
  const [highlighted, setHighlighted] = useState(null);
  if (!active && selected) setSelected(null);
  const pendingRecord = useRef(null), liveScope = useRef(null), displayedScope = useRef(null);
  const liveSnapshot = useMemo(() => ({ ...view, entries, transactions: view?.transactions || [], omitted }), [view, entries, omitted]);
  const freezeCurrent = frozen?.sessionId === view?.sessionId && (frozen?.recordEpoch ?? 0) === (view?.recordEpoch ?? 0) ? frozen : null;
  const archive=useIpHistory(archiveTarget?.snapshot===freezeCurrent ? freezeCurrent : null,active,api);
  const displayed=useMemo(()=>archive?.entries && !archive.pending ? {...freezeCurrent, entries:archive.entries} : freezeCurrent || liveSnapshot,
    [archive, freezeCurrent, liveSnapshot]);
  const transactions = displayed.transactions;
  const filter = useTrafficFilter({entries:displayed.entries,transactions,owner:displayed.sessionId,active,locale});
  const rows = filter.rows;
  function updateFilter(patch) {
    setHighlighted(null);
    pendingRecord.current=null;
    const next = {...filter.criteria,...patch};
    if (patch && (next.direction || next.status || next.query.trim())) {
      filter.change(patch);
      const target=freezeCurrent || liveSnapshot;
      if (!archiveTarget && target.firstId && target.firstId < target.entries[0]?.id) {
        setFrozen(target);
        setArchiveTarget({snapshot:target, resume:!freezeCurrent});
      }
    } else {
      filter.reset();
      if (freezeCurrent && archiveTarget?.snapshot===freezeCurrent && archiveTarget.resume) setFrozen(null);
      setArchiveTarget(null);
    }
  }
  const height=useTrafficHeight(scroll,active && showRaw);
  const maximum=Math.max(0,rows.length*ROW_HEIGHT-height);
  const start=Math.max(0, Math.floor((freezeCurrent?Math.min(scrollTop,maximum):maximum)/ROW_HEIGHT)-3);
  const visibleRows=rows.slice(start,start+Math.ceil(height/ROW_HEIGHT)+7);
  const links = useMemo(()=>replyLinks(transactions,displayed.entries,displayed.sessionId),[transactions,displayed.entries,displayed.sessionId]);
  const verdicts = useMemo(() => new Map(transactions.filter(t => t.writeState === 'written' && t.rxRecordId && ['pass','fail'].includes(t.replyCheck?.status))
    .map(t => [t.rxRecordId, t.replyCheck.status])), [transactions]);
  const evicted = showResponses && transactions.some(item => serialTransactionEvidence(item).some(([, id]) => id && !ipResponseRecord(displayed, view, id)));
  const highlightedId = highlighted?.sessionId === displayed.sessionId && highlighted?.epoch === (displayed.recordEpoch ?? 0) ? highlighted.id : null;
  const clock = useMemo(() => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hour12: false }), [locale]);
  useLayoutEffect(() => {
    liveScope.current = active ? view : null; displayedScope.current = active ? displayed : null;
    return () => { liveScope.current = null; displayedScope.current = null; };
  }, [active, view, displayed]);
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!active || !node) return;
    if (pendingRecord.current !== null) {
      const { scope, id } = pendingRecord.current;
      if (ipResponseRecord(scope, liveScope.current, id)) focusRawRecord(node, id);
      pendingRecord.current = null;
    } else if (!freezeCurrent) node.scrollTop = node.scrollHeight;
  }, [active, rows, freezeCurrent, showRaw, highlightedId, height]);
  const inspect = useCallback((row, button) => {
    const snapshot = displayedScope.current, existing = ipResponseRecord(snapshot, liveScope.current, row.id);
    if (!existing || existing !== row) return;
    trigger.current = button; setSelected(captureIpRecord(existing, snapshot));
  }, []);
  function locate(id) {
    const snapshot = displayedScope.current;
    // A callback belongs to the view (live or frozen) that rendered the
    // evidence. A reuse of the same row ID after reconnect/clear is not evidence.
    if (snapshot?.sessionId !== displayed.sessionId || (snapshot?.recordEpoch ?? 0) !== (displayed.recordEpoch ?? 0)
      || !ipResponseRecord(snapshot, liveScope.current, id)) return;
    setArchiveTarget(null);
    const reset = !rows.some(row=>row.id===id);
    if (reset) filter.reset();
    const displayedRows=reset ? snapshot.entries : rows;
    const nextTop = Math.max(0,(displayedRows.findIndex(row=>row.id===id)-1)*ROW_HEIGHT);
    setScrollTop(nextTop);
    if (scroll.current) scroll.current.scrollTop=nextTop;
    setFrozen(snapshot); setHighlighted({ id, sessionId: snapshot.sessionId, epoch: snapshot.recordEpoch ?? 0 });
    pendingRecord.current = { scope: snapshot, id };
    if (focusRawRecord(scroll.current, id)) pendingRecord.current = null;
    if (viewMode === 'transactions') setViewMode('raw');
  }
  return <section ref={container} className="ip-control-records serial-records min-w-0 space-y-2" aria-label={tr('收发记录')}>
    <div className="serial-record-toolbar wb-actions">
      <SerialRecordTabs label={tr('IP Control 记录视图')} viewMode={viewMode} wide={wide} responseCount={filter.transactions.length} isDark={isDark}
        onViewMode={value => { setViewMode(value); setHighlighted(null); pendingRecord.current = null; }} />
      <span className={`ml-auto rounded-lg border border-slate-400/20 px-2.5 py-1.5 text-xs ${theme.textMuted}`}>HEX</span>
      {entries.length > 0 && extraActions}
      <IpControlRecordControls api={api} view={view} disabled={!active || busy || !entries.length} isDark={isDark} onCleared={onCleared} showToast={showToast}
        paused={Boolean(freezeCurrent)} onTogglePause={() => { pendingRecord.current = null; setHighlighted(null); setArchiveTarget(null); setFrozen(freezeCurrent ? null : liveSnapshot); }} />
    </div>
    <TrafficTools compare={compare} onCompare={showRaw ? setCompare : null} filter={filter} total={displayed.entries.length} pending={archive?.pending} partial={archive?.partial} active={active} isDark={isDark}
      onChange={updateFilter} onReset={()=>updateFilter(null)} onCreateFlow={onCreateFlow} onMaximize={onMaximize} maximized={maximized}/>
    <div className="serial-record-panes" data-split={showRaw && showResponses}>
    {showRaw && <section aria-label={tr('原始收发')} className="min-w-0 space-y-2">{showResponses && <h4 className="text-xs font-medium">{tr('原始收发')}</h4>}
    <div ref={scroll} role="region" aria-label={tr('网络收发记录')} tabIndex={0} style={{ height: 'var(--serial-view-height,308px)' }} onScroll={event=>{
      const node=event.currentTarget;
      if (!active || !freezeCurrent && node.scrollHeight-node.scrollTop-node.clientHeight<=ROW_HEIGHT) return;
      if (!freezeCurrent) setFrozen(displayed);
      setScrollTop(Math.floor(node.scrollTop/ROW_HEIGHT)*ROW_HEIGHT);
    }} className={`serial-record-viewport min-w-0 overflow-auto rounded-lg border ${theme.input}`}>
      {rows.length ? <ul style={{height:rows.length*ROW_HEIGHT,position:'relative'}}>{visibleRows.map((row,index) => <TrafficRow key={row.id} top={(start+index)*ROW_HEIGHT} row={row} mode={displayed.mode} address={rowEndpoint(row, displayed)}
        theme={theme} clock={clock} onSelect={inspect} compare={compare} linked={links.get(row.id)} onJump={links.has(row.id)?locate:undefined} highlighted={row.id === highlightedId}
        verdict={row.direction === 'RX' ? verdicts.get(row.id) : undefined} />)}</ul>
        : <p className={`flex h-full items-center justify-center px-5 text-center text-xs ${theme.textMuted}`}>{filter.scanning ? tr('搜索中…') : filter.filtered ? tr('当前筛选无匹配记录') : tr('暂无收发记录')}</p>}
    </div>
    </section>}
    {showResponses && <section aria-label={tr('命令响应')} className="min-w-0 space-y-2">{showRaw && <h4 className="text-xs font-medium">{tr('命令响应')}</h4>}
      <SerialTransactionsView transactions={filter.transactions} entries={displayed.entries} following={!freezeCurrent} theme={theme} onRecord={locate} active={active}
        resolveRecord={id => ipResponseRecord(displayed, view, id)}
        onFollowing={following => { if (!following && !freezeCurrent) setFrozen(liveSnapshot); }} label={tr('IP Control 命令响应')}
        ambiguityHelp={view?.mode === 'udp' ? tr('TCL 通用回执不含指令编号；复用同一远端和本地端口仍可能混淆。超时或冲突后，请更换本地端口（或填 0 自动分配）再启用 UDP，不会自动重发。') : undefined}
        description={tr('显示最近 200 条已识别事务。网络写入不代表设备执行成功；状态以收到的协议回执为准，不会自动重发。')} />
      {evicted && <p className={`text-[11px] ${theme.textMuted}`}>{tr('部分原始记录已移出当前缓存。')}</p>}
      {view?.mode === 'udp' && <p className={`text-[11px] leading-5 ${theme.textMuted}`}>{tr('按数据报识别，未匹配不等于设备未执行。')}</p>}
    </section>}
    </div>
    <div className={`flex flex-wrap justify-between gap-1 text-[11px] ${theme.textMuted}`}><span>{tr('最近 {0} 条 · HEX', { 0: displayed.entries.length })}{compare?' / ASCII':''}{displayed.omitted && ' · ' + tr('较早的记录未显示。')}{highlightedId !== null && ' · ' + tr('已定位到原始记录 {0}（HEX）', { 0: highlightedId })}</span>
      <span role="status">{freezeCurrent ? tr('已暂停滚动，仍持续接收') : tr('跟随最新')}</span></div>
    {active && selected?.sessionId === view?.sessionId && selected?.recordEpoch === (view?.recordEpoch ?? 0) && <IpControlRecordDetail compare={compare} record={selected} clock={clock} theme={theme} trigger={trigger} fallback={scroll} onClose={() => setSelected(null)} links={links.get(selected.row.id)} onJump={locate} />}
  </section>;
}
