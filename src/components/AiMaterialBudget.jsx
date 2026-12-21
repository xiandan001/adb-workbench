import { tr, useLocale, formatNumber } from '../shared/i18n.js';

export default function AiMaterialBudget({ draft, collected, busy, onRetry, theme, traceBudget, traceConflict, running, strategy }) {
  useLocale(); const exact = collected?.local, plan = collected?.plan;
  const mib = bytes => formatNumber(bytes / 1024 / 1024, { maximumFractionDigits: 3 });
  const trace = exact?.perfetto || traceBudget;
  const sampling = strategy === 'quick' || strategy === 'focus';
  if (sampling && !traceConflict) return <div role="status" className={'flex min-w-0 flex-wrap gap-x-2 text-xs leading-5 '+theme.textMuted}>
    <span>{strategy === 'quick' ? tr('快速抽样') : tr('重点抽样')}</span>
    {trace && <span>{tr('Perfetto · {0} 条异常 · {1} MiB',{0:formatNumber(trace.total),1:mib(trace.bytes)})}</span>}
    <span>{tr('本地筛选样本，发送前显示实际覆盖范围。')}</span>
  </div>;
  if (trace) return <section aria-label={tr('完整材料预算')} className={`min-w-0 space-y-1 rounded-lg border px-3 py-2 text-xs leading-5 ${theme.card}`}>
    <p role="status" className="font-medium">{tr('Perfetto 全量分析 · {0} 条异常 · {1} MiB · {2} 个分片', {
      0: formatNumber(trace.total), 1: mib(trace.bytes), 2: formatNumber(trace.parts),
    })}</p>
    {traceConflict ? <p role="alert" className="text-amber-600">{tr('请单独分析一份 Perfetto 全量材料，其他材料已保留。')}</p>
      : running ? null
      : <p className={theme.textMuted}>{tr('确认一次后，自动分批分析并汇总。可随时取消后续请求。')} {tr('汇总可能产生额外用量。')}</p>}
    {!running && plan?.perfetto && <p className={theme.textMuted}>{tr('当前计划约 {0} 个请求，初始分 {1} 批；这不是费用保证。', { 0: formatNumber(plan.requestCount), 1: formatNumber(plan.initialBatchCount) })}</p>}
  </section>;
  const batch = exact?.batched;
  const size = bytes => bytes >= 1048576 ? mib(bytes) + ' MiB' : bytes >= 1024 ? formatNumber(bytes / 1024, {maximumFractionDigits: 1}) + ' KiB' : formatNumber(bytes) + ' B';
  const retry = !exact && ['invalid', 'unavailable'].includes(draft?.status);
  return <section aria-label={tr('完整材料预算')} className={`min-w-0 space-y-1 text-xs leading-5 ${theme.textMuted}`}>
    {exact ? <p role="status" className={`font-medium ${theme.text}`}>{batch
      ? tr('已准备 {0} 行 · {1} · {2} 个分片', { 0: formatNumber(batch.lines), 1: size(batch.bytes), 2: formatNumber(batch.parts) })
      : tr('完整本地证据 · {0}', { 0: size(exact.localBytes) })}</p>
      : retry ? <button type="button" disabled={busy} onClick={onRetry} className="underline disabled:opacity-40">{tr('重试预算核算')}</button>
        : draft?.status === 'ready' && <div role="status" className="flex flex-wrap gap-x-3">
          {draft.textBytes > 0 && <span>{tr('已知材料至少 {0}', { 0: size(draft.minimumBytes) })}</span>}
          {draft.unknownSources > 0 && <span>{tr('{0} 项来源尚未采集，大小未知；预算检查不会读取设备。', { 0: draft.unknownSources })}</span>}
        </div>}
    {!running && plan && <p role="status">{tr('当前计划约 {0} 个请求，初始分 {1} 批；这不是费用保证。', { 0: formatNumber(plan.requestCount), 1: formatNumber(plan.initialBatchCount) })}</p>}
    {!running && (!plan || plan.needsSummary) && <p>{tr('确认一次后，自动分批分析并汇总。可随时取消后续请求。')} {plan?.needsSummary && tr('汇总可能产生额外用量。')}</p>}
  </section>;
}
