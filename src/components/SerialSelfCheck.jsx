import { Activity, Loader2, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { serialTransactionStatus, serialTransactionValue, serialTxGuidance } from '../shared/serialTransactions.js';

export function SerialSelfCheckButton({ disabled, running, onCheck, theme, config }) {
  useLocale();
  const { baudRate, dataBits, stopBits, parity, flowControl } = config;
  const parameters = `${baudRate} / ${dataBits} / ${stopBits} / ${parity === 'none' ? tr('无校验') : parity} / ${flowControl === 'none' ? tr('无流控') : flowControl}`;
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
    <span className="text-[11px]" title={parameters}>{parameters}{' · '}{'XBHCMD'} {tr('获取电源状态')}</span>
    <button type="button" disabled={disabled || running} onClick={onCheck} title={tr('只发送一次电源状态查询，不修改设备。')}
      className={`inline-flex min-h-8 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs focus-visible:outline-2 focus-visible:outline-emerald-500 disabled:opacity-50 ${theme.button.secondary}`}>
      {running ? <Loader2 size={13} aria-hidden="true" className="motion-safe:animate-spin" /> : <Activity size={13} aria-hidden="true" />}
      {running ? tr('正在自检…') : tr('一键串口自检')}
    </button>
  </div>;
}

export default function SerialSelfCheck({ running, evidence, path, theme, onClose }) {
  useLocale();
  const item = evidence?.transaction;
  if (!running && !item) return null;
  const guidance = item && serialTxGuidance(item);
  const verdict = item?.replyCheck?.status;
  const receives = item && Number.isSafeInteger(item.observedRxBytes) ? `${item.observedRxBytes} B` : '—';
  const finalResult = item ? ['pass', 'fail'].includes(verdict) ? verdict.toUpperCase() : serialTransactionStatus(item, true) : '—';
  return <section aria-label={tr('串口自检结果')} className={`space-y-2 rounded-xl border p-3 text-xs ${theme.input}`}>
    <div className="flex items-start justify-between gap-2">
      <p className="font-semibold">{tr('串口自检结果')} · {path} · {tr('获取电源状态')}</p>
      {!running && <button type="button" onClick={onClose} aria-label={tr('关闭')} className="rounded border border-current/15 p-1"><X size={13} aria-hidden="true" /></button>}
    </div>
    <div role="status" aria-live="polite">
      {running ? <p className={theme.textMuted}>{tr('已打开串口，正在等待只读查询结果。')}</p> : <>
        <dl className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
          {[[tr('串口'), path], ['TX', item.writeState === 'written' ? tr('已写入') : tr('写入失败')],
            ['RX', receives], [tr('回包校验'), finalResult]].map(([label, value]) => <div key={label} className="min-w-0 rounded-md border border-current/15 px-2 py-1.5">
              <dt className={theme.textMuted}>{label}</dt><dd className="break-words font-medium">{value}</dd>
            </div>)}
        </dl>
        <p className={`mt-2 leading-5 ${theme.textMuted}`}>{verdict === 'pass' ? serialTransactionValue(item) : guidance?.hint}</p>
      </>}
    </div>
  </section>;
}
