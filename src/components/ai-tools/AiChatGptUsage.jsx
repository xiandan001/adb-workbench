import { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { getLocale, tr, useLocale } from '../../shared/i18n.js';
import { AiCompactQuotaMetrics } from './AiCompactQuota';
import { quotaValue } from './aiToolsModel';
import useQuotaPolling from './useQuotaPolling';

function windowLabel(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return tr('额度周期');
  if (minutes % 1440 === 0) return tr('{0} 天额度周期', { 0: minutes / 1440 });
  if (minutes % 60 === 0) return tr('{0} 小时额度周期', { 0: minutes / 60 });
  return tr('{0} 分钟额度周期', { 0: minutes });
}

function quotaMetrics(usage) {
  if (usage?.status !== 'ok' || !Array.isArray(usage.codex?.windows)) return [];
  return usage.codex.windows
    .filter(item => Number.isFinite(item.usedPercent) && item.usedPercent >= 0 && item.usedPercent <= 100)
    .map(item => ({
      label: windowLabel(item.durationMinutes),
      used: item.usedPercent,
      total: 100,
      unit: '%',
      resetAt: Number.isFinite(item.resetsAt) && item.resetsAt > 0 ? item.resetsAt : null,
    }));
}

export default function AiChatGptUsage({ elementRef, active, profile, onRequest, theme }) {
  useLocale();
  const epoch = useRef({ value: 0 });
  const [usage, setUsage] = useState(undefined);
  useEffect(() => {
    const sequence = epoch.current;
    return () => { sequence.value++; };
  }, [profile.id]);

  const query = async () => {
    const ticket = ++epoch.current.value;
    let result;
    try { result = await onRequest('chatgpt_usage', { profileId: profile.id }); }
    catch { result = null; }
    if (ticket !== epoch.current.value) return { skipped: true };
    if (!result?.ok || result.profileId !== profile.id || !Number.isFinite(result.checkedAt)) {
      setUsage(null);
      return { status: 'error' };
    }
    setUsage(result);
    return { status: 'fresh', observedAt: result.checkedAt };
  };

  const poll = useQuotaPolling({
    elementRef, active, autoRefresh: true, canQuery: profile.connected && profile.sharing, onQuery: query,
    provider: { id: profile.id, hasCredential: profile.connected, quota: { adapter: 'chatgpt_usage' } },
  });
  const metrics = quotaMetrics(usage);
  const local = usage?.local;
  return <section aria-label={tr('ChatGPT 用量')} aria-busy={poll.pending} className="ai-source-quota space-y-2 border-t border-slate-400/20 pt-2 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <h4 className="min-w-0 flex-1 font-medium">{tr('本机 Codex 额度')}</h4>
      {usage && <span className={`text-[11px] ${theme.textMuted}`}>{tr('{0} 更新', { 0: new Date(usage.checkedAt).toLocaleTimeString(getLocale()) })}</span>}
      <button type="button" aria-label={tr('刷新 ChatGPT 用量')} disabled={!poll.canRefresh} onClick={() => poll.refresh()}
        title={tr('卡片可见时每 60 秒自动刷新。')} className={`rounded-md p-1.5 disabled:opacity-40 ${theme.button.secondary}`}>
        {poll.pending ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={12} aria-hidden="true" />}
      </button>
    </div>
    {metrics.length ? <AiCompactQuotaMetrics metrics={metrics} theme={theme} /> : <p role="status" className="chatgpt-authorization-copy leading-5">
      {usage === undefined ? tr('正在读取额度…') : usage?.status === 'not-matched' ? tr('本机 Codex 登录账户与当前 ChatGPT 账户不匹配。') : tr('暂时无法读取本机 Codex 额度。')}
    </p>}
    {usage && <div className={`flex flex-wrap items-center justify-between gap-x-2 text-[11px] leading-4 tabular-nums ${theme.textMuted}`}>
      <span>{tr('本次启动 · {0} 次请求', { 0: quotaValue(local?.requests ?? 0) })}</span>
      {local?.requests > 0 && <span>{tr('输入 {0} · 输出 {1} · 合计 {2} tokens', {
        0: quotaValue(local.inputTokens), 1: quotaValue(local.outputTokens), 2: quotaValue(local.totalTokens),
      })}</span>}
    </div>}
  </section>;
}
