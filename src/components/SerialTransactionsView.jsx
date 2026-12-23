import useTrafficHeight from '../shared/useTrafficHeight.js';
import { useLayoutEffect, useRef, useState } from 'react';
import { getLocale, tr, useLocale } from '../shared/i18n.js';
import { serialTransactionName, serialTransactionStatus, serialTransactionValue, serialTransactionRecord, serialTransactionEvidence, serialTxGuidance } from '../shared/serialTransactions.js';
import SerialReplyCheckDetails from './SerialReplyCheckDetails.jsx';

const ROW_HEIGHT = 90;
const success = new Set(['matched', 'completed', 'result']);
const warning = new Set(['timeout', 'ambiguous', 'write-failed', 'rejected', 'transport-error']);
function replyCaption(status) {
  if (status === 'pass') return 'PASS';
  if (status === 'fail') return 'FAIL';
  if (status === 'pending') return tr('等待校验');
  if (status === 'unverified') return tr('无法判定');
  return '';
}
export default function SerialTransactionsView({ transactions, entries, following, theme, onRecord, onFollowing, resolveRecord, active = true,
  diagnostics = false,
  label = tr('RS232 命令响应'), description = tr('显示最近 200 条已识别事务。写入端口不代表设备执行成功；状态以收到的协议回执为准。'),
  ambiguityHelp = tr('TCL 通用回执不含指令编号；超时或冲突后请重新连接，系统不会自动重发。') }) {
  const locale = useLocale(), region = useRef(null), [scrollTop, setScrollTop] = useState(0);
  const [selection, setSelection] = useState(null);
  const detail = active && selection && transactions.find(item => item.id === selection.id && item.sessionId === selection.sessionId && item.replyCheck);
  if (selection && !detail) setSelection(null);
  const height = useTrafficHeight(region,active);
  const maximum = Math.max(0, transactions.length * ROW_HEIGHT - height), top = following ? maximum : Math.min(scrollTop, maximum);
  const start = Math.max(0, Math.floor(top / ROW_HEIGHT) - 2), rows = transactions.slice(start, start + Math.ceil(height / ROW_HEIGHT) + 5);
  useLayoutEffect(() => { if (active && following && region.current) region.current.scrollTop = region.current.scrollHeight; }, [active, transactions, following, height]);
  const record = resolveRecord || (id => serialTransactionRecord(entries, id));
  return <div className="space-y-2">
    <div ref={region} role="region" aria-label={label} tabIndex={0} style={{ height: 'var(--serial-view-height,308px)' }} className={`overflow-auto rounded-lg border ${theme.input}`}
      onScroll={event => { if (!active) return; const node = event.currentTarget; setScrollTop(node.scrollTop); if (following && node.scrollHeight - node.scrollTop - node.clientHeight > ROW_HEIGHT) onFollowing(false); }}>
      {!transactions.length ? <p className={`flex h-full items-center justify-center p-4 text-center text-xs ${theme.textMuted}`}>{entries.length ? tr('暂无匹配应答') : tr('尚无已识别命令。未识别报文保留在原始收发中。')}</p>
        : <div style={{ height: transactions.length * ROW_HEIGHT, position: 'relative' }}>{rows.map((item, index) => {
          const evidence = serialTransactionEvidence(item);
          const evicted = evidence.some(([, id]) => id && !record(id, item.sessionId));
          const value = serialTransactionValue(item), status = serialTransactionStatus(item, diagnostics), verdict = item.replyCheck?.status;
          const guidance = diagnostics ? serialTxGuidance(item) : null;
          const observed = diagnostics && Number.isSafeInteger(item.observedRxBytes) && !['waiting', 'accepted', 'writing'].includes(item.status)
            ? tr('等待窗口内接收 {0} B', { 0: item.observedRxBytes }) : '';
          const caption = item.protocol === 'tcl' && item.status === 'accepted' ? '' : replyCaption(verdict);
          const badge = verdict === 'pass' ? 'bg-emerald-700 text-white' : verdict === 'fail' ? 'bg-red-700 text-white' : `border border-current/20 ${theme.textMuted}`;
          return <article key={item.id} data-serial-transaction-id={item.id} data-serial-transaction-status={item.status} data-serial-reply-check-status={verdict} style={{ height: ROW_HEIGHT, top: (start + index) * ROW_HEIGHT, position: 'absolute' }} className="left-0 w-full min-w-0 space-y-1 border-b border-slate-400/15 px-3 py-2 text-xs">
            <div className="flex min-w-0 items-center gap-2"><span className="min-w-0 flex-1 truncate font-medium" title={serialTransactionName(item, locale)}><span className="me-1.5 font-mono text-[11px] opacity-70">#{item.id}</span>{serialTransactionName(item, locale)}</span>{item.protocol === 'tcl' && <span className={`rounded border border-current/15 px-1.5 text-[10px] ${theme.textMuted}`}>TCL</span>}
              {caption && <button type="button" aria-haspopup="dialog" aria-expanded={detail === item} title={tr('查看回包校验详情')} disabled={!active} onClick={() => setSelection(detail === item ? null : { id: item.id, sessionId: item.sessionId })}
                className={`max-w-[50%] shrink-0 truncate rounded px-1.5 py-0.5 text-[10px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 ${badge}`}>{caption}</button>}
            </div>
            <div className="flex min-w-0 items-center gap-2"><span className={`min-w-0 flex-1 truncate ${success.has(item.status) && verdict !== 'fail' ? 'text-emerald-500' : warning.has(item.status) ? 'text-amber-500' : theme.textMuted}`} title={[status, guidance?.hint].filter(Boolean).join(' · ')}>{status}</span><span className={`shrink-0 text-[10px] ${theme.textMuted}`}>{item.writeState==='written' && Number.isFinite(item.elapsedMs) && item.status!=='ambiguous' ? `${item.elapsedMs} ms` : new Date(item.requestAt).toLocaleTimeString(getLocale())}</span></div>
            <div className={`flex min-w-0 items-center gap-1 ${theme.textMuted}`}><span className="min-w-0 flex-1 truncate font-mono text-[10px]" title={[value || observed, guidance?.hint].filter(Boolean).join(' · ') || undefined}>{value || observed || (evicted ? tr('部分原始记录已移出当前缓存。') : '')}</span>
              {evidence.map(([label, id]) => {
                const available = !!record(id, item.sessionId);
                return <button key={label} type="button" disabled={!available} onClick={() => onRecord(id, item.sessionId)} className="shrink-0 rounded border border-current/20 px-1.5 py-0.5 text-[11px] disabled:opacity-30" title={id && !available ? tr('部分原始记录已移出当前缓存。') : undefined} aria-label={tr('查看事务 {0} 的 {1} 原文', { 0: item.id, 1: label })}>{label}</button>;
              })}</div>
          </article>;
        })}</div>}
    </div>
    <p className={`text-[11px] leading-5 ${theme.textMuted}`}>{description}</p>
    {transactions.some(item => item.protocol === 'tcl' && ['ambiguous', 'timeout'].includes(item.status)) && <p className="text-[11px] leading-5 text-amber-500">{ambiguityHelp}</p>}
    {detail && <SerialReplyCheckDetails item={detail} caption={replyCaption(detail.replyCheck.status)} locale={locale} theme={theme}
      record={record} onClose={() => setSelection(null)} onRecord={onRecord} />}
  </div>;
}
