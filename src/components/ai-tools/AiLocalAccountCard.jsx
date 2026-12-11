import { useEffect, useId, useRef, useState } from 'react';
import { KeyRound, Loader2 } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';
import SelectMenu from '../SelectMenu';
import { AiCompactQuotaMetrics } from './AiCompactQuota';

const QUOTA_COMMAND = 'codex_account_quota';
const MODELS_COMMAND = 'codex_account_models';
const CLAUDE_USAGE = 'claude_account_usage';

export default function AiLocalAccountCard({ row, label, disabled, can, onRequest, onConfigureApi, theme, isDark }) {
  useLocale();
  const modelField = useId();
  const [reads, setReads] = useState({});
  const [model, setModel] = useState('');
  const pending = useRef(new Map());
  useEffect(() => {
    const requests = pending.current;
    return () => requests.clear();
  }, []);

  const methods = {
    chatgpt: tr('ChatGPT 登录'), oauth: tr('OAuth 登录'), 'api-key': tr('API 密钥'),
    'third-party': tr('第三方认证'), other: tr('其他认证方式'),
  };
  const codexAccount = row.accounts.find(account => account.method === 'chatgpt');
  const subscription = row.toolId === 'codex' && row.status === 'signed-in' && Boolean(codexAccount);
  const canReadQuota = subscription && can(QUOTA_COMMAND);
  const canReadModels = subscription && can(MODELS_COMMAND);
  const hasClaudeUsage = row.toolId === 'claude' && row.accounts.some(account => account.method === 'oauth') && can(CLAUDE_USAGE);
  const claudeUsage = reads[CLAUDE_USAGE];
  const quota = reads[QUOTA_COMMAND];
  const modelList = reads[MODELS_COMMAND];
  const modelOptions = (modelList?.value ?? []).map(item => ({
    value: item.id,
    label: item.isDefault ? tr("默认模型：{0}", { 0: item.displayName || item.id }) : item.displayName || item.id,
  }));
  const quotaMetrics = (quota?.value ?? []).map(window => ({
    label: window.durationMinutes === null ? tr('额度周期') : tr('{0} 分钟额度周期', { 0: window.durationMinutes }),
    used: window.usedPercent,
    total: 100,
    unit: '%',
    resetAt: window.resetsAt,
  }));

  const read = async command => {
    if (disabled || pending.current.has(command)) return;
    const ticket = Symbol(command);
    pending.current.set(command, ticket);
    setReads(current => ({ ...current, [command]: { loading: true } }));
    try {
      const result = await onRequest(command, {});
      if (pending.current.get(command) !== ticket) return;
      const value = command === QUOTA_COMMAND ? result?.windows : result?.models;
      const ok = result?.ok === true && (command === CLAUDE_USAGE || Array.isArray(value) && result.accountLabel === (codexAccount?.label ?? null));
      setReads(current => ({ ...current, [command]: { value: ok ? value : undefined, error: !ok } }));
      if (ok && command === MODELS_COMMAND) {
        setModel(previous => value.some(item => item.id === previous) ? previous : value.find(item => item.isDefault)?.id || '');
      }
    } catch (failure) {
      if (pending.current.get(command) === ticket) setReads(current => ({ ...current, [command]: { error: true, loginRequired: failure.code === 'AI_TOOLS_CODEX_LOGIN_REQUIRED' } }));
    } finally {
      if (pending.current.get(command) === ticket) pending.current.delete(command);
    }
  };

  const button = `inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs disabled:opacity-40 ${theme.button.secondary}`;
  return <article aria-label={tr('本机 AI 账户 {0}', { 0: label })} className={`min-w-0 rounded-xl border p-4 ${theme.card}`}>
    <div className="flex flex-wrap items-start gap-2">
      <div className="min-w-0 flex-1">
        <h3 className="break-words text-sm font-semibold">{label}</h3>
        <p className={`mt-1 text-[11px] ${theme.textMuted}`}>{tr('本机 AI 账户')}</p>
      </div>
      <span className={`rounded-md bg-slate-400/10 px-2 py-1 text-[11px] ${row.status === 'signed-in' ? 'text-emerald-500' : theme.textMuted}`}>
        {row.status === 'signed-in' ? tr('检测到本机登录') : tr('已配置认证')}
      </span>
    </div>
    <ul className="mt-3 space-y-1 text-xs">{row.accounts.map((account, index) => <li key={index} className="flex items-start gap-1.5">
      <KeyRound size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">{methods[account.method] || methods.other}{account.label && <> · <bdi>{account.label}</bdi></>}</span>
    </li>)}</ul>
    {(canReadQuota || canReadModels || hasClaudeUsage || onConfigureApi) && <div className="mt-3 flex flex-wrap gap-2">
      {canReadQuota && <button type="button" disabled={disabled || quota?.loading} onClick={() => read(QUOTA_COMMAND)} className={button}>
        {quota?.loading && <Loader2 size={13} aria-hidden="true" className="animate-spin" />}{tr('读取订阅额度')}
      </button>}
      {canReadModels && <button type="button" disabled={disabled || modelList?.loading} onClick={() => read(MODELS_COMMAND)} className={button}>
        {modelList?.loading && <Loader2 size={13} aria-hidden="true" className="animate-spin" />}{tr('读取模型列表')}
      </button>}
      {hasClaudeUsage && <button type="button" disabled={disabled || claudeUsage?.loading} onClick={() => read(CLAUDE_USAGE)} className={button}>
        {claudeUsage?.loading && <Loader2 size={13} aria-hidden="true" className="animate-spin" />}{tr('在 Claude 网页查看额度')}
      </button>}
      {onConfigureApi && <button type="button" disabled={disabled} onClick={() => onConfigureApi(row.toolId, modelOptions.some(item => item.value === model) ? model : '')} className={button}>
        {tr('配置 API 模型')}
      </button>}
    </div>}
    {hasClaudeUsage && <p className={'mt-2 text-[11px] ' + theme.textMuted}>{tr('网页显示当前浏览器登录的 Claude 账户额度。')}</p>}
    {claudeUsage?.error && <p role="alert" className="mt-2 text-xs text-amber-500">{tr('无法打开 Claude 额度页面，请重试。')}</p>}
    {onConfigureApi && <p className={`mt-2 text-[11px] ${theme.textMuted}`}>{tr('配置 API 密钥和模型后，可在供应商卡片中应用于本应用。')}</p>}
    {(quota?.loginRequired || modelList?.loginRequired) && <p role="alert" className="mt-2 text-xs text-amber-500">{tr('请在本机 Codex 中使用 ChatGPT 登录后重试。')}</p>}
    {canReadQuota && quota && <section aria-label={tr('订阅额度')} className="mt-3 space-y-1 border-t border-slate-400/15 pt-2">
      <h4 className="text-xs font-medium">{tr('订阅额度')}</h4>
      {quotaMetrics.length > 0 ? <AiCompactQuotaMetrics metrics={quotaMetrics} theme={theme} /> :
        <p role={quota.error ? 'alert' : 'status'} className={`text-xs ${quota.error ? 'text-amber-500' : theme.textMuted}`}>
          {quota.loading ? tr('正在读取额度…') : quota.error ? tr('额度查询失败，可手动刷新') : tr('额度暂不可用')}
        </p>}
    </section>}
    {canReadModels && modelList && <div className="mt-3 space-y-1 border-t border-slate-400/15 pt-2">
      {modelOptions.length > 0 ? <>
        <label htmlFor={modelField} className="text-xs font-medium">{tr('本机可选模型')}</label>
        <SelectMenu id={modelField} value={model} options={modelOptions} onChange={setModel} isDark={isDark} disabled={disabled} />
      </> : <p role={modelList.error ? 'alert' : 'status'} className={`text-xs ${modelList.error ? 'text-amber-500' : theme.textMuted}`}>
        {modelList.loading ? tr('正在读取本机模型…') : modelList.error ? tr('无法读取本机模型，请重试。') : tr('本机工具未返回可选模型。')}
      </p>}
    </div>}
  </article>;
}
