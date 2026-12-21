import { useId, useLayoutEffect, useRef } from 'react';
import { tr, useLocale } from '../shared/i18n.js';
import { formatHex } from '../shared/serialFormat.js';
import { closeInlinePanel } from '../shared/inlineRepair.js';
import { serialTransactionEvidence, serialTransactionName, serialTransactionStatus } from '../shared/serialTransactions.js';

function firstDifference(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string') return null;
  for (let i = 0; i < Math.max(expected.length, actual.length); i += 2) {
    const before = expected.slice(i, i + 2), after = actual.slice(i, i + 2);
    if (before !== after) return { 0: i / 2 + 1, 1: before || '—', 2: after || '—' };
  }
  return null;
}

function payloadFormat({ minBytes, maxBytes, encoding }) {
  if (!Number.isSafeInteger(minBytes) || !Number.isSafeInteger(maxBytes) || minBytes < 0 || minBytes > maxBytes) return '';
  const length = minBytes === maxBytes ? tr('{0} 字节', { 0: minBytes }) : tr('{0}–{1} 字节', { 0: minBytes, 1: maxBytes });
  return encoding === 'ascii' ? `${length} · ${tr('可打印 ASCII')}` : length;
}

export default function SerialReplyCheckDetails({ item, caption, locale, theme, record, onClose, onRecord }) {
  useLocale();
  const titleId = useId(), dialog = useRef(null), opener = useRef(null);
  useLayoutEffect(() => {
    const element = dialog.current, previous = document.activeElement;
    opener.current = previous;
    element.show();
    element.scrollIntoView({ block:'nearest' });
    return () => closeInlinePanel(element, previous);
  }, [item.id, item.sessionId]);

  const check = item.replyCheck, compared = check.status === 'pass' || check.status === 'fail';
  const range = check.kind === 'range', payload = check.kind === 'payload', fields = check.kind === 'fields';
  const actualHex = compared && check.actualHex && `${formatHex(check.actualHex)}${check.actualHexTruncated ? ' …' : ''}`;
  const showValue = range && compared && Number.isInteger(check.actualValue);
  const expectedLabel = fields ? tr('预期数据字段') : payload ? tr('预期数据格式') : range ? tr('预期值范围') : tr('预期回包');
  const expected = fields ? check.expectedPattern : payload ? payloadFormat(check) : range ? `${check.min}–${check.max}` : check.expectedHex && formatHex(check.expectedHex);
  const actualLabel = range && (showValue || !actualHex) ? tr('实际值') : tr('实际回包');
  const actual = showValue ? String(check.actualValue) : actualHex;
  const actualLength = (payload || fields) && compared && Number.isSafeInteger(check.actualBytes) && check.actualBytes >= 0
    ? tr('实际数据长度：{0}', { 0: tr('{0} 字节', { 0: check.actualBytes }) }) : '';
  const difference = check.kind === 'exact' && check.status === 'fail' ? firstDifference(check.expectedHex, check.actualHex) : null;
  const close = () => {
    if (dialog.current?.open) dialog.current.close();
    if (opener.current?.isConnected) opener.current.focus({ preventScroll:true });
    onClose();
  };

  return <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); close(); }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }}
    className={`static m-0 max-h-[55vh] w-full max-w-full space-y-3 overflow-auto rounded-xl border p-4 ${theme.card} ${theme.text}`}>
    <header className="flex items-center justify-between gap-3">
      <h3 id={titleId} className="font-semibold">{tr('回包校验详情')}</h3>
      <button type="button" aria-label={tr('关闭')} onClick={close} className="wb-btn wb-compact">{tr('关闭')}</button>
    </header>
    <p className="break-words text-sm">{serialTransactionName(item, locale)} · {caption || serialTransactionStatus(item)}</p>
    {caption && <p className={`text-xs ${theme.textMuted}`}>{serialTransactionStatus(item)}</p>}
    <dl className="grid gap-2 sm:grid-cols-2">
      {[[expectedLabel, expected], [actualLabel, actual, actualLength]].map(([label, value, note]) => (
        <div key={label} className={`min-w-0 rounded-lg border p-2.5 ${theme.input}`}>
          <dt className={`mb-1 text-xs ${theme.textMuted}`}>{label}</dt>
          <dd><code className="whitespace-pre-wrap break-all text-sm">{value || '—'}</code>
            {note && <p className={`mt-1 text-xs ${theme.textMuted}`}>{note}</p>}
          </dd>
        </div>
      ))}
    </dl>
    {payload && <p className={`text-xs ${theme.textMuted}`}>{tr('此规则只校验数据格式，不判定业务值。')}</p>}
    {fields && check.status === 'fail' && Number.isSafeInteger(check.mismatchIndex) && <p className="text-xs" role="status">{tr('数据区第 {0} 字节开始不符合预期。', { 0: check.mismatchIndex })}</p>}
    {check.actualHexTruncated && <p className={`text-xs ${theme.textMuted}`}>{tr('仅显示回包开头，点击 RX 查看原文。')}</p>}
    {difference && <p className="text-xs" role="status">{tr('首处差异：第 {0} 字节，预期 {1}，实际 {2}', difference)}</p>}
    <footer className="flex flex-wrap gap-2">
      {serialTransactionEvidence(item).map(([label, id]) => {
        const available = Boolean(id && record(id, item.sessionId));
        return <button key={label} type="button" disabled={!available}
          aria-label={tr('查看事务 {0} 的 {1} 原文', { 0: item.id, 1: label })}
          title={id && !available ? tr('部分原始记录已移出当前缓存。') : undefined}
          onClick={() => { if (!id || !record(id, item.sessionId)) return; close(); onRecord(id, item.sessionId); }}
          className="wb-btn wb-compact">{label}</button>;
      })}
    </footer>
  </dialog>;
}
