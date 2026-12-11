import { tr, useLocale } from '../../shared/i18n.js';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Cpu, KeyRound, Server, Loader2, Pencil, Play, Plus, RefreshCw, SlidersHorizontal, Trash2 } from 'lucide-react';
import SelectMenu from '../SelectMenu';
import AiCompactQuota from './AiCompactQuota';
import './AiProviderHome.css';
import AiLocalAccountCard from './AiLocalAccountCard';
import AiChatGptAccountCard from './AiChatGptAccountCard';
import useLocalAiAccounts from './useLocalAiAccounts';
import { NATIVE_ACCOUNT_PRESETS } from './aiProviderPresets';
import { AI_PROTOCOLS } from './aiToolsModel';
import { providerFingerprint, providerHomeTool, providerStatusRows } from './aiProviderHomeModel';


export default function AiProviderHome({ active, revision, ready = true, choice, onToolChange, providers, tools, onRequest, can, theme, isDark, onPreview, onEdit, onModels, onRemove, onAdd, onProjects, networkAction, busy, quotaResults, quotaErrors, quotaBusy, quotaRevision, quotaAutoRefresh, onQuotaAutoRefresh, appModel, appModelBusy, onAppModelApply, member = true, onConfigureAccount, onApplyChatGpt, onChatGptSessionChanged }) {
  useLocale();
  const STATUS = { active: tr("正在使用"), configured: tr("已配置"), inactive: tr("未使用"), incomplete: tr("待完善"), incompatible: tr("不兼容"), unknown: tr("待确认") };
  const id = useId(); const [search, setSearch] = useState('');
  const canListAccounts = can('local_accounts_list');
  const canSaveProvider = can('provider_save');
  const local = useLocalAiAccounts({ active: active && canListAccounts, onRequest });
  const [native, setNative] = useState(null); const [checking, setChecking] = useState(null); const [checkError, setCheckError] = useState(null);
  const [using, setUsing] = useState(''); const [useError, setUseError] = useState(null);
  const available = tools.filter(tool => tool.configSupported || tool.launchSupported);
  const selected = providerHomeTool(tools, providers, choice);
  const toolId = selected?.id || ''; const fingerprint = JSON.stringify(providers.map(providerFingerprint)); const key = `${toolId}:${revision}:${fingerprint}`;
  const context = useMemo(() => ({ active, ready, key }), [active, ready, key]);
  const state = useRef(context); const ticket = useRef({ value: 0 }); const applying = useRef(false);
  useLayoutEffect(() => { const counter = ticket.current; state.current = context; return () => { state.current = null; counter.value++; }; }, [context]);
  const canRead = can('config_status');
  const loadStatus = useCallback(async () => {
    if (!context.active || !context.ready || !toolId || !canRead || !selected?.configSupported) return;
    const current = ++ticket.current.value; setNative(null); setChecking(context); setCheckError(null);
    try {
      const result = await onRequest('config_status', { toolId });
      if (result?.toolId !== toolId || !Array.isArray(result.providers)) throw new Error(tr("配置状态格式无效"));
      if (current === ticket.current.value && state.current === context) setNative({ context, value: result });
    } catch (failure) { if (current === ticket.current.value && state.current === context) { setNative(null); setCheckError({ context, message: failure.message }); } }
    finally { if (current === ticket.current.value && state.current === context) setChecking(null); }
  }, [context, toolId, canRead, selected?.configSupported, onRequest]);
  useEffect(() => { void loadStatus(); }, [loadStatus]);
  const isChecking = checking === context;
  const statuses = providerStatusRows(native, context, isChecking);
  const use = async provider => {
    if (applying.current || !active || !ready || !can('config_preview') || !can('config_apply')) return;
    const captured = context; applying.current = true; setUsing(provider.id); setUseError(null);
    try {
      const preview = await onRequest('config_preview', { toolId, providerId: provider.id });
      if (state.current === captured) onPreview(preview);
    } catch (failure) { if (state.current === captured) setUseError({ context, id: provider.id, message: failure.message }); }
    finally { applying.current = false; if (state.current) setUsing(''); }
  };
  const button = `inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-40 ${theme.button.secondary}`;
  const needle = search.trim().toLowerCase();
  const showChatGpt = active && can('chatgpt_status');
  const [chatGptMatches, setChatGptMatches] = useState(true);
  const accountLabel = id => tools.find(tool => tool.id === id)?.label || id;
  const accountRows = canListAccounts ? local.rows.filter(row => {
    if (row.toolId === 'codex' || row.toolId === 'claude') return false;
    return [accountLabel(row.toolId), ...row.accounts.map(account => account.label || '')].join(' ').toLowerCase().includes(needle);
  }) : [];
  const visible = providers.filter(provider => `${provider.name} ${provider.baseUrl} ${provider.model}`.toLowerCase().includes(needle));
  return <section aria-label={tr("AI 供应商首页")} className="space-y-3">
    <div className={`rounded-xl border p-4 ${theme.card}`}>
      <div className="flex flex-wrap items-end gap-3">{member && <div className="w-52"><label htmlFor={`${id}-tool`} className="text-xs">{tr("当前使用的工具")}</label><SelectMenu id={`${id}-tool`} value={toolId} options={available.map(tool => ({ value: tool.id, label: tool.label }))} onChange={onToolChange} disabled={Boolean(using)} isDark={isDark} className="mt-1" /></div>}
        <input aria-label={tr("搜索 AI 供应商")} value={search} onChange={event => setSearch(event.target.value)} placeholder={tr("搜索供应商、账户、地址或模型")} className={`min-w-40 flex-1 rounded-lg border px-3 py-2 text-xs ${theme.input}`} />
        {member && <button type="button" disabled={isChecking || !active || !ready || !canRead || !selected?.configSupported} onClick={loadStatus} className={button}>{isChecking ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}{tr("刷新使用状态")}</button>}
        {canListAccounts && <button type="button" disabled={!active || local.loading} onClick={() => local.refresh(true)} className={button}>{local.loading ? <Loader2 size={13} aria-hidden="true" className="animate-spin" /> : <RefreshCw size={13} aria-hidden="true" />}{tr("刷新本机账户")}</button>}
        {canSaveProvider && <button type="button" onClick={() => onAdd(member ? toolId : undefined)} className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs disabled:opacity-40 ${theme.button.primary}`}><Plus size={14} />{tr("添加供应商")}</button>}
      </div>
      {member && <p className={`mt-3 text-xs leading-5 ${theme.textMuted}`}>{tr("① 选择工具 · ② 添加供应商并配置模型 · ③ 点击「使用」确认。状态按本机配置核验，已运行的 CLI 会话可能需要重新打开。")}</p>}
      {local.error && <p role="alert" className="mt-2 text-xs text-amber-500">{tr("无法读取本机 AI 账户，请刷新重试。")}</p>}
      {checkError?.context === context && <p role="alert" className="mt-2 text-xs text-amber-500">{tr(checkError.message)}</p>}
    </div>
    <div className="items-start grid gap-3 xl:grid-cols-2">
      {showChatGpt && <AiChatGptAccountCard active={active} needle={needle} onMatch={setChatGptMatches} can={can} onRequest={onRequest} appModel={appModel} appModelBusy={appModelBusy} onApply={onApplyChatGpt} onSessionChanged={onChatGptSessionChanged} theme={theme} isDark={isDark} />}
      {accountRows.map(row => <AiLocalAccountCard key={JSON.stringify([row.toolId, local.checkedAt])} row={row} label={accountLabel(row.toolId)} disabled={!active || local.loading} can={can} onRequest={onRequest} onConfigureApi={canSaveProvider && Object.hasOwn(NATIVE_ACCOUNT_PRESETS, row.toolId) ? onConfigureAccount : undefined} theme={theme} isDark={isDark} />)}
      {visible.map(provider => {
      const compatible = member && selected?.protocols.includes(provider.protocol) && provider.targetApps.includes(toolId);
      const result = compatible ? statuses.find(item => item.providerId === provider.id) : null;
      const inUse = result?.state === 'active'; const configured = result?.state === 'configured';
      const blocked = !provider.hasCredential || !provider.model;
      const appliedToApp = !appModel?.unavailable && appModel?.providerId === provider.id && appModel.model === provider.model;
      const applyingToApp = appModelBusy?.providerId === provider.id && appModelBusy.model === provider.model;
      return <article key={provider.id} aria-label={tr("AI 供应商 {0}", { 0: provider.name })} data-dark={isDark}
        className={`ai-source-card min-w-0 rounded-xl border p-4 ${theme.card} ${inUse || appliedToApp ? 'ring-1 ring-emerald-500/50' : ''}`}>
        <div className="flex items-center gap-3">
          <span className="ai-source-symbol"><Server size={18} aria-hidden="true" /></span>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-semibold" title={provider.name}>{provider.name}</h3>
            <p className={`mt-0.5 flex min-w-0 items-center gap-2 text-xs ${theme.textMuted}`}>
              <span className="shrink-0">{AI_PROTOCOLS.find(item => item.value === provider.protocol)?.label || provider.protocol}</span>
              <span className="truncate" title={provider.baseUrl}>· {provider.baseUrl}</span>
            </p>
          </div>
          {member && <span title={tr(result?.message) || (compatible ? tr("尚未完成本机状态检查") : tr("请编辑供应商，核对协议与关联工具"))}
            data-active={Boolean(inUse || configured)} className="ai-source-status">
            {compatible ? selected?.launchSupported ? tr("项目启动") : STATUS[result?.state] || (isChecking ? tr("检查中") : tr("待确认")) : tr("未关联此工具")}
          </span>}
        </div>
        <div className="flex min-w-0 items-center gap-2 text-xs leading-5">
          <Cpu size={14} aria-hidden="true" className={`shrink-0 ${theme.textMuted}`} />
          <span className="truncate font-medium" title={provider.model}>{tr("默认模型：{0}", { 0: provider.model || tr("待配置") })}</span>
          <span className={`ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] ${provider.hasCredential ? 'ai-source-ok' : 'text-amber-500'}`}>
            <KeyRound size={12} />{provider.hasCredential ? tr("已保存密钥") : tr("缺少密钥")}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {compatible && selected?.configSupported && !inUse && !configured && <button type="button" disabled={!active || !ready || Boolean(using) || blocked || !can('config_preview') || !can('config_apply')} title={blocked ? tr("先配置密钥和默认模型") : tr(result?.message) || tr("预览并确认后应用到当前工具")} onClick={() => use(provider)} className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs disabled:opacity-50 ${theme.button.primary}`}>{using === provider.id ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}{tr("使用")}</button>}
          {can('app_model_apply') && <button type="button" disabled={!active || !ready || blocked || appliedToApp || Boolean(appModelBusy)} title={blocked ? tr("先配置密钥和默认模型") : undefined} onClick={() => onAppModelApply(provider.id, provider.model)} className={button}>{applyingToApp ? <Loader2 size={13} className="animate-spin" /> : appliedToApp ? <CheckCircle2 size={13} /> : null}{appliedToApp ? tr("已用于本应用") : tr("应用于本应用")}</button>}
          {compatible && selected?.launchSupported && <button type="button" onClick={onProjects} className={button}><Play size={13} />{tr("项目启动")}</button>}
          {member && !compatible && <button type="button" disabled={!canSaveProvider} onClick={() => onEdit(provider, toolId)} className={button}>{tr("关联此工具")}</button>}
          <button type="button" disabled={!can('provider_save')} onClick={() => onModels(provider)} className={button}><SlidersHorizontal size={13} />{tr("配置模型")}</button>
          <button type="button" disabled={!can('provider_probe') || Boolean(busy[provider.id])} title={tr("确认后发送一次最小模型测试；也可选择只读检查")} onClick={() => networkAction(provider, 'provider_probe')} className={button}>{busy[provider.id] === 'provider_probe' ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}{busy[provider.id] === 'provider_probe' ? tr("测试中…") : tr("测试连接")}</button>
          <div className="ml-auto flex items-center gap-1">
            <button type="button" aria-label={tr("编辑 AI 供应商 {0}", { 0: provider.name })} disabled={!can('provider_save') || Boolean(busy[provider.id])} onClick={() => onEdit(provider)} title={tr("编辑 AI 供应商 {0}", { 0: provider.name })} className={`rounded-lg p-2 hover:bg-slate-400/15 disabled:opacity-40 ${theme.textMuted}`}><Pencil size={14} /></button>
            <button type="button" aria-label={tr("删除 AI 供应商 {0}", { 0: provider.name })} disabled={!can('provider_remove') || Boolean(busy[provider.id])} onClick={() => onRemove(provider)} title={tr("删除 AI 供应商 {0}", { 0: provider.name })} className={`rounded-lg p-2 hover:bg-red-500/10 hover:text-red-500 disabled:opacity-40 ${theme.textMuted}`}><Trash2 size={14} /></button>
          </div>
        </div>
        {compatible && blocked && <p className="mt-2 text-xs text-amber-500">{provider.hasCredential ? tr("请先配置默认模型，再点击使用。") : tr("请先编辑并保存 API 密钥。")}</p>}
        {configured && <p className={`mt-2 text-xs ${theme.textMuted}`}>{tr(result.message)}</p>}
        {useError?.context === context && useError.id === provider.id && <p role="alert" className="mt-2 text-xs text-red-500">{tr(useError.message)}</p>}
        <AiCompactQuota provider={provider} result={quotaResults[provider.id]} error={quotaErrors[provider.id]} busy={Boolean(quotaBusy?.[provider.id])} canQuery={can('quota_query')} onQuery={() => networkAction(provider, 'quota_query')} theme={theme} active={active && ready} revision={quotaRevision} autoRefresh={quotaAutoRefresh?.[provider.id]} onAutoRefresh={value => onQuotaAutoRefresh?.(provider.id, value)} />
      </article>;
    })}</div>
    {!visible.length && !accountRows.length && !(showChatGpt && chatGptMatches) && !local.loading && (canSaveProvider || needle) && <div className={`rounded-xl border border-dashed p-7 text-center ${theme.card}`}><h3 className="text-sm font-semibold">{needle ? tr("没有匹配的供应商或本机账户") : tr("添加你的第一个供应商")}</h3>{canSaveProvider && <><p className={`mt-2 text-xs ${theme.textMuted}`}>{tr("选择常用模板后填写密钥和模型；保存不会立即切换或发起付费请求。")}</p><button type="button" onClick={() => onAdd(member ? toolId : undefined)} className={`mt-4 rounded-lg px-4 py-2 text-xs ${theme.button.primary}`}>{tr("选择模板并添加")}</button></>}</div>}
  </section>;
}
