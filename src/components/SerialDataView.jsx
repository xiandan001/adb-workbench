import useTrafficHeight from '../shared/useTrafficHeight.js';
import { tr, useLocale, getLocale } from '../shared/i18n';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Copy, Pause, Play, X } from 'lucide-react';
import SelectMenu from './SelectMenu';
import { formatAscii, formatHex } from '../shared/serialFormat';
import { SERIAL_VIEW_LIMIT } from '../shared/serialWorkspace';
import { SUPPORTED_LOCALES } from '../shared/localeStore';
import SerialTransactionsView from './SerialTransactionsView.jsx';
import SerialRecordTabs from './SerialRecordTabs.jsx';
import ResultActionsMenu from './ResultActionsMenu.jsx';
import { serialTransactionRecord, serialTxGuidance } from '../shared/serialTransactions.js';
import { TrafficBytePreview, TrafficByteTable } from './TrafficBytes.jsx';
import TrafficRelation from './TrafficRelation.jsx';
import { replyLinks } from '../shared/trafficRecords.js';
import TrafficTools from './TrafficTools.jsx';
import { useTrafficFilter } from '../shared/useTrafficFilter.js';
import useSerialRecordView from '../shared/useSerialRecordView.js';

const ROW_HEIGHT = 56;
const timeFormats = new Map(SUPPORTED_LOCALES.map(locale => [locale, new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hour12: false })]));
const timeFormat = { format: value => timeFormats.get(getLocale()).format(value) };
const directionLabel = direction => direction === 'RX' ? tr("接收 RX") : tr("发送 TX");
const recordLabel = entry => entry.kind === 'frame' ? tr("完整报文") : entry.kind === 'pending' ? tr("待补齐") : entry.parts > 1 ? tr("合并 {0} 段", { 0: entry.parts }) : '';
const entryContent = (entry, mode, limited = false) => {
  const hex = limited ? entry.hex.slice(0, 160) : entry.hex;
  return mode === 'hex' ? formatHex(hex) : mode === 'ascii' ? formatAscii(hex) : entry.text;
};
const preview = value => [...String(value || '').slice(0, 240)].map(character => {
  const code = character.charCodeAt(0);
  return (code < 32 && ![9, 10, 13].includes(code)) || code === 127 ? `\\x${code.toString(16).padStart(2, '0')}` : character;
}).join('');

function resolveSerialRecord(entries, id, sessionId) {
  const entry = serialTransactionRecord(entries, id);
  return entry && (!sessionId || entry.sessionId === sessionId) ? entry : undefined;
}

function focusSerialRecord(node, id, top) {
  if (!node) return false;
  node.scrollTop = top;
  const row = node.querySelector(`[data-serial-entry-id="${id}"]`);
  row?.focus({ preventScroll: true });
  return Boolean(row);
}

function SerialEntryDetail({ entry, mode, theme, onClose, onCopy, guidance, links, onJump, compare }) {
  useLocale();
  const dialog = useRef(null);
  const titleId = useId();
  const content = entryContent(entry, mode);
  useEffect(() => { const element = dialog.current; element.showModal(); return () => element.close(); }, []);
  return <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }} className={`m-auto w-[min(760px,calc(100vw-32px))] max-h-[80vh] overflow-auto rounded-xl border p-4 shadow-2xl backdrop:bg-black/50 ${theme.card} ${theme.text}`}>
    <div className="flex items-center justify-between gap-3"><h3 id={titleId} className="font-semibold">{tr("串口记录详情")}</h3><button type="button" aria-label={tr("关闭记录详情")} onClick={onClose} className="wb-icon-btn wb-ghost"><X size={18} /></button></div>
    <p className={`mt-2 break-all text-xs leading-5 ${theme.textMuted}`}>{directionLabel(entry.direction)} · {entry.path} · {new Date(entry.time).toLocaleDateString(getLocale())} {timeFormat.format(entry.time)}{entry.endTime > entry.time ? ` — ${timeFormat.format(entry.endTime)}` : ''} · {entry.bytes} B{recordLabel(entry) ? ` · ${recordLabel(entry)}` : ''}<br />{tr("会话：")}{entry.sessionId}<br />{tr("参数：")}{entry.config?.baudRate} / {entry.config?.dataBits} / {entry.config?.stopBits} / {entry.config?.parity} / {entry.config?.flowControl}</p>
    <TrafficRelation links={links} onJump={id=>{onClose();onJump(id,entry.sessionId);}}/>
    {entry.kind === 'frame' && entry.protocol === 'ab' && <p className="mt-2 text-xs text-emerald-500">{tr("本条 AB 响应的长度与 CRC 已校验，为完整报文。")}</p>}
    {entry.kind === 'frame' && ['tcl-nfc', 'tcl-extended'].includes(entry.protocol) && <p className="mt-2 text-xs text-emerald-500">{tr('本条 TCL 响应的长度与 CRC 已校验。')}</p>}
    {entry.kind === 'frame' && entry.protocol === 'xbh' && <p className="mt-2 text-xs text-emerald-500">{tr("本条 FE / XBHCMD 报文的长度、固定标识与包尾已校验，为完整报文。")}</p>}
    {entry.kind === 'pending' && <p className="mt-2 text-xs text-amber-500">{tr("疑似协议报文尚未接收完整，等待后续字节补齐；当前原始数据已保留。")}</p>}
    {entry.direction === 'RX' && (!entry.kind || entry.kind === 'raw') && <p className={`mt-2 text-xs ${theme.textMuted}`}>{tr("原始接收数据，未识别为完整的 AB 或 FE / XBHCMD 报文；显示合并不代表完整协议报文。")}</p>}
    {guidance && <div className="mt-3 rounded-lg border border-current/20 p-2.5 text-xs"><strong>{guidance.label}</strong>
      {Number.isSafeInteger(guidance.observedRxBytes) && <span className={`ml-2 ${theme.textMuted}`}>{tr('等待窗口内接收 {0} B', { 0: guidance.observedRxBytes })}</span>}
      <p className={`mt-1 leading-5 ${theme.textMuted}`}>{guidance.hint}</p></div>}
    <TrafficByteTable hex={entry.hex} expanded={compare}/>
    <div className="mt-3 flex items-center justify-between"><span className="text-sm">{mode === 'hex' ? tr("HEX 原始字节") : mode === 'ascii' ? tr("ASCII（不可见字节显示转义）") : tr("UTF-8 文本")}</span><button type="button" className="wb-btn wb-compact" onClick={() => onCopy(content)}><Copy size={13} />{tr("复制完整内容")}</button></div>
    <pre className={`mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg border p-3 text-xs ${theme.input}`}>{content || tr("（此记录没有完整 UTF-8 字符，请查看 HEX）")}</pre>
    {mode !== 'hex' && <details className="mt-3 text-xs"><summary className="cursor-pointer">{tr("查看对应 HEX 原始字节")}</summary><pre className="mt-2 whitespace-pre-wrap break-all">{formatHex(entry.hex)}</pre></details>}
  </dialog>;
}

function indexTransactions(transactions, showRaw) {
  const rxVerdicts = new Map(), rxAcknowledged = new Set(), txGuidance = new Map();
  if (showRaw) for (const item of transactions) {
    const { sessionId, txRecordId, rxRecordId, ackRecordId, protocol, status, writeState, replyCheck } = item;
    if (!sessionId || writeState !== 'written') continue;
    if (Number.isSafeInteger(txRecordId) && txRecordId > 0) {
      const guidance = serialTxGuidance(item);
      if (guidance) txGuidance.set(`${sessionId}:${txRecordId}`, { ...guidance, observedRxBytes: item.observedRxBytes });
    }
    if (protocol === 'tcl' && Number.isSafeInteger(ackRecordId) && ackRecordId > 0 && status !== 'ambiguous') {
      rxAcknowledged.add(`${sessionId}:${ackRecordId}`);
    }
    if (Number.isSafeInteger(rxRecordId) && rxRecordId > 0 && (status === 'matched' || protocol === 'tcl' && status === 'result')
      && (replyCheck?.status === 'pass' || replyCheck?.status === 'fail')) {
      rxVerdicts.set(`${sessionId}:${rxRecordId}`, replyCheck.status);
    }
  }
  return { rxVerdicts, rxAcknowledged, txGuidance };
}

const EMPTY_TRANSACTIONS = [];
export default function SerialDataView({ theme, isDark, snapshot, receiveMode, onMode, following, onFollowing, onSave, onClear, saving, busy, showToast, extraActions, onCreateFlow, onMaximize, maximized, active = true }) {
  const locale = useLocale();
  const id = useId();
  const scrollRef = useRef(null);
  const [compare,setCompare] = useState(false);
  const [scrollRow, setScrollRow] = useState(0);
  const scrollFrame = useRef(null), pendingScroll = useRef(0);
  const [detailRef, setDetailRef] = useState(null);
  const [highlighted, setHighlighted] = useState(null);
  const pendingJump = useRef(null), live = useRef(null), clearAnchor = useRef(null);
  const [confirmClear, setConfirmClear] = useState(null);
  const { container, viewMode, wide, setViewMode } = useSerialRecordView();
  if (!active && detailRef) setDetailRef(null);
  if (!active && confirmClear) setConfirmClear(null);
  const transactions = snapshot.transactions || EMPTY_TRANSACTIONS;
  const owner = snapshot.sessionId;
  const filter = useTrafficFilter({entries:snapshot.entries,transactions,owner,active,locale});
  const entries = filter.rows;
  function updateFilter(patch) {
    setHighlighted(null);
    pendingJump.current = null;
    if (patch) filter.change(patch); else filter.reset();
    if (!following) { setScrollRow(0); if(scrollRef.current) scrollRef.current.scrollTop=0; }
  }
  const detail = detailRef && detailRef.owner === owner ? resolveSerialRecord(entries, detailRef.id, detailRef.sessionId) : undefined;
  const focused = highlighted && highlighted.owner === owner ? resolveSerialRecord(entries, highlighted.id, highlighted.sessionId) : undefined;
  const highlightedId = focused?.id;
  const showRaw = viewMode !== 'transactions';
  const showReply = viewMode !== 'raw';
  const { rxVerdicts, rxAcknowledged, txGuidance } = useMemo(() => {
    // Guidance is localized, so the same transaction snapshot may need fresh labels.
    void locale;
    return indexTransactions(transactions, showRaw);
  }, [transactions, showRaw, locale]);
  const links = useMemo(()=>replyLinks(transactions,snapshot.entries,owner),[transactions,snapshot.entries,owner]);
  const guidanceFor = entry => txGuidance.get(`${entry.sessionId}:${entry.id}`) ||
    (entry.unverifiedReply ? serialTxGuidance({ status: 'unconfigured', writeState: 'written' }) : null);
  const height = useTrafficHeight(scrollRef,active && showRaw);
  const maximumScroll = Math.max(0, entries.length * ROW_HEIGHT - height);
  const visibleTop = following ? maximumScroll : Math.min(scrollRow * ROW_HEIGHT, maximumScroll);
  const start = Math.max(0, Math.floor(visibleTop / ROW_HEIGHT) - 3);
  const rows = entries.slice(start, start + Math.ceil(height / ROW_HEIGHT) + 7);
  const button = 'wb-btn wb-compact';
  const clearCurrent = confirmClear && confirmClear.owner === owner && resolveSerialRecord(snapshot.entries, confirmClear.id, confirmClear.sessionId);

  useLayoutEffect(() => {
    live.current = active ? snapshot : null;
    if (!active) clearAnchor.current = null;
    return () => { live.current = null; };
  }, [active, snapshot]);

  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!active || !node) return;
    if (pendingJump.current !== null) {
      const target = pendingJump.current;
      pendingJump.current = null;
      if (target.owner === owner && resolveSerialRecord(entries, target.id, target.sessionId)) focusSerialRecord(node, target.id, target.top);
    }
    else if (following) node.scrollTop = node.scrollHeight;
  }, [active, entries, following, showRaw, scrollRow, owner, highlightedId, height]);
  useLayoutEffect(() => () => {
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = null;
  }, [active, owner, showRaw]);
  function onScroll(event) {
    if (!active) return;
    const el = event.currentTarget;
    pendingScroll.current = Math.floor(el.scrollTop / ROW_HEIGHT);
    if (following && el.scrollHeight - el.scrollTop - el.clientHeight > ROW_HEIGHT) {
      // Freezing follow must reveal the user's current position in the same render.
      setScrollRow(pendingScroll.current);
      onFollowing(false);
    }
    if (scrollFrame.current === null) scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null;
      setScrollRow(pendingScroll.current);
    });
  }

  const locateRecord = (recordId, sessionId) => {
    const current = live.current;
    if (!current || current.sessionId !== owner) return;
    const entry = resolveSerialRecord(current.entries, recordId, sessionId);
    if (!entry) return;
    const matched = entries.includes(entry);
    if (!matched) filter.reset();
    const targetRows = matched ? entries : current.entries;
    const maxScroll = Math.max(0, targetRows.length * ROW_HEIGHT - height);
    const targetTop = Math.max(0, Math.min(targetRows.indexOf(entry) * ROW_HEIGHT - ROW_HEIGHT, maxScroll));
    const target = { id: recordId, sessionId: entry.sessionId, owner };
    pendingJump.current = focusSerialRecord(scrollRef.current, recordId, targetTop) ? null : { ...target, top: targetTop };
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = null;
    setScrollRow(Math.floor(targetTop / ROW_HEIGHT));
    setHighlighted(target);
    if (viewMode === 'transactions') setViewMode('raw');
    if (following) onFollowing(false);
  };

  const openClear = () => {
    const current = live.current;
    if (!current || current.sessionId !== owner || busy) return;
    const entry = current.entries.at(-1);
    if (!entry) return;
    const anchor = { id: entry.id, sessionId: entry.sessionId, owner };
    clearAnchor.current = anchor;
    setConfirmClear(anchor);
  };
  const closeClear = () => { clearAnchor.current = null; setConfirmClear(null); };
  const submitClear = () => {
    const current = live.current;
    if (busy || !current || !confirmClear || clearAnchor.current !== confirmClear || current.sessionId !== confirmClear.owner
      || !resolveSerialRecord(current.entries, confirmClear.id, confirmClear.sessionId)) return;
    closeClear(); onClear();
  };

  const copy = async value => {
    try { await navigator.clipboard.writeText(value); showToast?.(tr("串口记录已复制")); }
    catch { showToast?.(tr("复制失败，请选择内容后手动复制")); }
  };

  return <section ref={container} className="serial-records min-w-0 space-y-2" aria-label={tr('收发记录')}>
    <div className="serial-record-toolbar wb-actions">
      <SerialRecordTabs label={tr('串口记录视图')} viewMode={viewMode} wide={wide} responseCount={filter.transactions.length} isDark={isDark}
        onViewMode={value => { setHighlighted(null); pendingJump.current = null; setViewMode(value); }} />
      {showRaw && <div className="ml-auto flex min-w-0 items-center"><label className="sr-only" htmlFor={`${id}-receive`}>{tr("接收显示格式")}</label><SelectMenu id={`${id}-receive`} isDark={isDark} compact value={receiveMode} onChange={onMode} options={[{ value: 'text', label: tr("文本 UTF-8") }, { value: 'hex', label: 'HEX' }, { value: 'ascii', label: 'ASCII（7-bit）' }]} className="w-32" /></div>}
      {snapshot.entries.length > 0 && extraActions}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <button type="button" onClick={() => onFollowing(!following)} className={button} aria-pressed={!following}>{following ? <Pause size={13} /> : <Play size={13} />}{following ? tr("暂停滚动") : tr("恢复跟随")}</button>
        <ResultActionsMenu isDark={isDark} disabled={!active} actions={[
          { id: 'save', label: tr('保存当前记录'), disabled: !snapshot.entries.length || busy || Boolean(clearCurrent), onSelect: () => { if (live.current?.sessionId === owner && live.current?.entries.length) return onSave(); } },
          { id: 'clear', label: tr('清空记录'), disabled: !snapshot.entries.length || busy || Boolean(clearCurrent), danger: true, onSelect: openClear },
        ]} />
      </div>
    </div>
    <TrafficTools compare={compare} onCompare={showRaw ? setCompare : null} filter={filter} total={snapshot.entries.length} active={active} isDark={isDark} onChange={updateFilter} onReset={()=>updateFilter(null)}
      onCreateFlow={onCreateFlow} onMaximize={onMaximize} maximized={maximized}/>
    {saving && <p role="status" className="text-xs">{tr('保存中…')}</p>}
    {active && confirmClear && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-xs"><span className="flex-1 basis-64">{clearCurrent ? tr("清空后无法恢复，请先保存。只清理当前记录和统计，不发送命令或清理硬件缓冲。") : tr('收发记录已变化，请核对当前会话后重试。')}</span>{clearCurrent && <button type="button" disabled={busy} onClick={submitClear} className="wb-btn wb-compact wb-danger">{tr("确认清空")}</button>}<button type="button" onClick={closeClear} className={button}>{tr("取消")}</button></div>}
    <div className="serial-record-panes" data-split={showRaw && showReply}>
    {showRaw && <section aria-label={tr('原始收发')} className="min-w-0 space-y-2">{showReply && <h4 className="text-xs font-medium">{tr('原始收发')}</h4>}<div ref={scrollRef} role="region" aria-label={tr("串口收发记录")} tabIndex={0} style={{ height: 'var(--serial-view-height,308px)' }} onScroll={onScroll} className={`serial-record-viewport overflow-auto rounded-lg border ${theme.input}`}>
      {!entries.length ? <div className={`flex h-full items-center justify-center px-5 text-center text-xs ${theme.textMuted}`}>{filter.scanning ? tr('搜索中…') : filter.filtered ? tr('当前筛选无匹配记录') : tr("暂无收发数据。连接串口后开始接收；发送操作不会自动执行。")}</div> : <div style={{ height: entries.length * ROW_HEIGHT, position: 'relative' }}>
        {rows.map((entry, index) => {
          const recordKey = entry.sessionId ? `${entry.sessionId}:${entry.id}` : '';
          const rxKey = entry.direction === 'RX' ? recordKey : '';
          const guidance = entry.direction === 'TX' ? guidanceFor(entry) : undefined;
          const timeout = guidance?.label;
          const acknowledged = rxAcknowledged.has(rxKey);
          const verdict = acknowledged ? undefined : rxVerdicts.get(rxKey);
          const label = acknowledged ? tr('已接收') : verdict?.toUpperCase();
          const linked = links.get(entry.id);
          return <div key={entry.id} className="traffic-row" data-linked={Boolean(linked)} style={{ height: ROW_HEIGHT, top: (start + index) * ROW_HEIGHT }}>
          <button type="button" data-serial-entry-id={entry.id} data-serial-entry-kind={entry.kind || 'raw'} data-serial-entry-protocol={entry.protocol || ''} onClick={() => setDetailRef({ id: entry.id, sessionId: entry.sessionId, owner })} className={`left-0 w-full min-w-0 border-b border-slate-400/15 px-3 text-left hover:bg-slate-400/10 ${timeout ? 'py-1.5' : 'py-2'} ${entry.id === highlightedId ? 'bg-emerald-500/15 ring-1 ring-inset ring-emerald-500/70' : ''}`} aria-current={entry.id === highlightedId ? 'true' : undefined} aria-label={tr("查看 {0} 记录 {1}", { 0: directionLabel(entry.direction), 1: entry.id }) + (label || timeout ? ` · ${label || timeout}` : '')}>
            <span className={`flex items-center gap-2 text-[11px] ${timeout ? 'leading-[14px]' : ''} ${theme.textMuted}`}><span className={`shrink-0 font-semibold ${entry.direction === 'RX' ? 'text-emerald-500' : 'text-sky-500'}`}>{directionLabel(entry.direction)}</span><span className="shrink-0">{timeFormat.format(entry.time)}</span><span className="truncate">{entry.path}</span><span className="shrink-0">{entry.bytes} B</span>{recordLabel(entry) && <span className={`shrink-0 ${entry.kind === 'frame' ? 'text-emerald-500' : entry.kind === 'pending' ? 'text-amber-500' : ''}`}>{recordLabel(entry)}</span>}
              {label && <span data-serial-rx-acknowledged={acknowledged ? 'true' : undefined} data-serial-rx-check-status={verdict} className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold text-white ${acknowledged ? 'bg-slate-600' : verdict === 'pass' ? 'bg-emerald-700' : 'bg-red-700'}`}>{label}</span>}
              <ChevronDown size={12} className="ml-auto shrink-0 -rotate-90" />
            </span>
            {compare ? <TrafficBytePreview hex={entry.hex} className={`font-mono text-xs ${timeout?'leading-[14px]':'mt-1'}`}/> :
              <span className={`block truncate font-mono text-xs ${timeout ? 'leading-[14px]' : 'mt-1'}`}>{preview(entryContent(entry, entry.id === highlightedId ? 'hex' : receiveMode, true)) || tr("（无完整文本，切换 HEX 查看）")}</span>}
            {guidance && <span title={guidance.hint} data-serial-tx-timeout={guidance.kind === 'timeout' ? 'true' : undefined} data-serial-tx-ambiguity={guidance.kind === 'ambiguous' ? 'true' : undefined} className={`block truncate text-[11px] font-medium leading-[14px] ${guidance.kind === 'info' ? theme.textMuted : guidance.kind === 'pass' ? (isDark ? 'text-emerald-300' : 'text-emerald-800') : guidance.kind === 'fail' ? (isDark ? 'text-red-300' : 'text-red-800') : (isDark ? 'text-amber-300' : 'text-amber-800')}`}>{guidance.label}</span>}
          </button>
          <TrafficRelation compact links={linked} onJump={id=>locateRecord(id,entry.sessionId)}/>
          </div>;
        })}
      </div>}
    </div>{focused && <p role="status" className="text-xs text-emerald-500">{tr('已定位到原始记录 {0}（HEX）', { 0: focused.id })}</p>}</section>}
    {showReply && <section aria-label={tr('命令响应')} className="min-w-0 space-y-2">{showRaw && <h4 className="text-xs font-medium">{tr('命令响应')}</h4>}<SerialTransactionsView diagnostics transactions={filter.transactions} entries={snapshot.entries} following={following} theme={theme} onRecord={locateRecord} onFollowing={onFollowing} active={active} resolveRecord={(recordId, sessionId) => resolveSerialRecord(snapshot.entries, recordId, sessionId)} /></section>}
    </div>
    <div className={`flex flex-wrap justify-between gap-1 text-[11px] ${theme.textMuted}`}><span>{tr("接收 ")}{snapshot.rxBytes.toLocaleString(getLocale())}{tr(" B · 发送 ")}{snapshot.txBytes.toLocaleString(getLocale())}{tr(" B · 缓存 ")}{snapshot.entries.length}{tr(" 条")}{snapshot.unsaved ? tr(" · 有未保存记录") : ''}</span><span>{following ? tr("跟随最新") : tr("已暂停滚动，仍持续接收")}{tr(" · 点击记录查看完整内容")}</span></div>
    {snapshot.evicted > 0 && <p role="status" className="text-xs text-amber-500">{tr("仅保留最近记录，较早的 {0} 条记录已移出缓存；保存仅包含当前缓存。", { 0: snapshot.evicted })}</p>}
    <details className={`text-[11px] leading-5 ${theme.textMuted}`}><summary className="cursor-pointer">{tr('记录说明')}</summary>
      <p>{tr("收发记录上限：{0} 条 / {1} MiB 原始字节；超限后保留最近记录。", { 0: SERIAL_VIEW_LIMIT.toLocaleString(getLocale()), 1: snapshot.bufferMiB || 64 })}</p>
      <p>{tr("AB 响应按长度与 CRC 校验分行，FE / XBHCMD 按长度、固定标识与包尾校验分行；未识别数据保留原样。")}{receiveMode === 'ascii' ? tr("ASCII 将不可见或高位字节显示为转义，原始数据保持不变。") : tr("文本不可读时可切换 HEX 查看原始字节。")}</p>
    </details>
    {active && detail && <SerialEntryDetail compare={compare} entry={detail} mode={detail.id === highlightedId ? 'hex' : receiveMode} theme={theme} onClose={() => setDetailRef(null)} onCopy={copy} links={links.get(detail.id)} onJump={locateRecord} guidance={detail.direction === 'TX' ? guidanceFor(detail) : null} />}
  </section>;
}
