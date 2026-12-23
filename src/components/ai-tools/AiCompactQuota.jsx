import { tr, getLocale, useLocale } from '../../shared/i18n.js';
import { useRef } from 'react';
import { Loader2, RefreshCw, Wallet } from 'lucide-react';
import { quotaValue, quotaView, quotaMetricText } from './aiToolsModel';
import { quotaDisplay } from './aiQuotaPolling';
import useQuotaPolling from './useQuotaPolling';

const time = value => Number.isFinite(new Date(value).getTime()) && value !== null && value !== undefined ? new Date(value).toLocaleString(getLocale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
export function AiCompactQuotaMetrics({ metrics, provider, balance = false, stale = false, theme }) {
  useLocale();
  return <>{metrics.map((metric, index) => {
      const {ratio,remaining,low} = quotaDisplay(metric, stale);
      const value = remaining != null ? tr("剩余 {0}", { 0: quotaValue(remaining) }) : metric.used !== undefined ? tr("已用 {0}", { 0: quotaValue(metric.used) }) : '—';
      const label = balance ? tr("余额") : quotaMetricText(provider, metric.label) || tr("额度");
      const reset = metric.resetAt ? tr("重置 {0}", { 0: time(metric.resetAt) })
        : ratio && metric.unit !== '%' ? `${quotaValue(Math.round(ratio.value * 10) / 10)}%` : '';
      return <div key={`${metric.label}-${index}`} data-low={low} className="ai-quota-line text-xs tabular-nums">
        <span title={label} className={`truncate ${theme.textMuted}`}>{label}</span>
        <span className="font-medium">{low && <span className="ai-quota-low">{tr('额度偏低')}</span>}{value} {quotaMetricText(provider, metric.unit) || ''}</span>
        {ratio && <div role="progressbar" aria-label={tr("{0}{1}比例", { 0: label, 1: ratio.kind === 'remaining' ? tr("剩余") : tr("已用") })}
          aria-valuenow={Math.round(ratio.value * 10) / 10} aria-valuemin={0} aria-valuemax={100}
          className="ai-quota-track wb-meter">
          <div style={{transform:`scaleX(${ratio.value/100})`}} />
        </div>}
        {reset && <span className={`ai-quota-reset text-right text-[11px] ${stale ? 'text-amber-500' : theme.textMuted}`}
          title={metric.resetAt ? tr("重置时间：{0}", { 0: new Date(metric.resetAt).toLocaleString(getLocale()) }) : undefined}>{reset}</span>}
      </div>;
    })}</>;
}

export default function AiCompactQuota({ provider, result, error, busy, canQuery, onQuery, theme, active = true, revision, autoRefresh, onAutoRefresh }) {
  useLocale();
  const elementRef = useRef(null);
  const poll = useQuotaPolling({ elementRef, provider, result, error, busy, canQuery, onQuery, active, revision, autoRefresh, onAutoRefresh });
  const quota = quotaView(result, provider.id); const metrics = error ? [] : quota.metrics.slice(0, 2); const stale = quota.status === 'stale';
  const reason = error || quota.reason || tr("未知不代表零或无限");
  if (!poll.configured) return <section ref={elementRef} aria-label={tr("额度摘要 {0}", { 0: provider.name })} className={`flex items-center gap-1.5 border-t border-slate-400/15 pt-2 text-[11px] ${theme.textMuted}`}><Wallet size={12} />{provider.quota?.adapter ? tr("先保存额度查询凭据") : tr("未配置额度查询")}</section>;
  return <section ref={elementRef} aria-label={tr("额度摘要 {0}", { 0: provider.name })} className="ai-source-quota space-y-2 border-t border-slate-400/20 pt-2">
    <div className={`flex flex-wrap items-center gap-2 text-[11px] ${theme.textMuted}`}>
      <h4 className={`mr-auto text-xs font-medium ${theme.text}`}>{tr("供应商额度")}</h4>
      <span className={`min-w-0 truncate ${stale ? 'text-amber-500' : ''}`} title={tr(reason)}>{poll.cooling ? tr("限流等待至 {0}", { 0: time(poll.retryAt) }) : `${stale ? tr("上次数据 · ") : ''}${quota.observedAt === null || quota.observedAt === undefined ? tr("尚无观测") : tr("{0} 更新", { 0: time(quota.observedAt) })}${quota.metrics.length > 2 ? tr(" · 另 {0} 项见额度页", { 0: quota.metrics.length - 2 }) : ''}`}</span>
      <label title={tr("开启后每 60 秒刷新；页面、窗口或卡片不可见时暂停")} className="inline-flex shrink-0 cursor-pointer items-center gap-1"><input type="checkbox" aria-label={tr("自动刷新 {0} 额度", { 0: provider.name })} checked={poll.automatic} onChange={event => poll.setAutomatic(event.target.checked)} className="h-3 w-3 accent-emerald-600" />{tr("60s")}</label>
      <button type="button" aria-label={tr("刷新 {0} 额度", { 0: provider.name })} title={poll.cooling ? tr("请在 {0} 后重试", { 0: new Date(poll.retryAt).toLocaleString(getLocale()) }) : tr("刷新额度；不会强制绕过服务商缓存或限流")} disabled={!poll.canRefresh} onClick={() => { void poll.refresh(); }} className={`rounded-md p-1.5 disabled:opacity-40 ${theme.button.secondary}`}>{poll.pending || busy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}</button>
    </div>
    <div className="space-y-2"><AiCompactQuotaMetrics metrics={metrics} provider={provider} balance={quota.kind === 'balance'} stale={stale} theme={theme} />{!metrics.length && <p title={tr(reason)} className={`truncate text-[11px] ${error || quota.status === 'error' ? 'text-amber-500' : theme.textMuted}`}><Wallet size={11} className="mr-1 inline" />{poll.pending ? tr("正在读取额度…") : error || quota.status === 'error' ? poll.automatic ? tr("额度查询失败，稍后自动重试") : tr("额度查询失败，可手动刷新") : result ? tr("额度暂不可用") : tr("额度尚未读取")}</p>}</div>
  </section>;
}
