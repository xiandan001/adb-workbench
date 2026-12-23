import { tr, useLocale } from '../../shared/i18n.js';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Star, CheckCircle2, Cpu, KeyRound, Server, Loader2, Play, Plus, SlidersHorizontal } from 'lucide-react';
import ResultActionsMenu from '../ResultActionsMenu.jsx';
import SelectMenu from '../SelectMenu';
import AiCompactQuota from './AiCompactQuota';
import './AiProviderHome.css';
import AiLocalAccountCard from './AiLocalAccountCard';
import AiChatGptAccountCard from './AiChatGptAccountCard';
import useLocalAiAccounts from './useLocalAiAccounts';
import { NATIVE_ACCOUNT_PRESETS } from './aiProviderPresets';
import { AI_PROTOCOLS } from './aiToolsModel';
import { orderProviders, readProviderOrder, updateProviderOrder, writeProviderOrder } from './aiProviderOrder.js';
import { providerFingerprint, providerHomeTool, providerStatusRows } from './aiProviderHomeModel';


export default function AiProviderHome({ active, checks = {}, refreshRevision, revision, ready = true, choice, onToolChange, providers, tools, onRequest, can, theme, isDark, onPreview, onEdit, onModels, onRemove, onAdd, onProjects, networkAction, busy, quotaResults, quotaErrors, quotaBusy, quotaRevision, quotaAutoRefresh, onQuotaAutoRefresh, appModel, appModelBusy, onAppModelApply, member = true, onConfigureAccount, onApplyChatGpt, onChatGptSessionChanged }) {
  useLocale();
  const probeLabels={model:tr('模型可用'),endpoint:tr('接口可达'),partial:tr('部分可用'),failed:tr('测试失败')};
  const STATUS = { active: tr("正在使用"), configured: tr("已配置"), inactive: tr("未使用"), incomplete: tr("待完善"), incompatible: tr("不兼容"), unknown: tr("待确认") };
  const id = useId(); const [search, setSearch] = useState('');
  const canListAccounts = can('local_accounts_list');
  const canSaveProvider = can('provider_save');
  const local = useLocalAiAccounts({ active: active && canListAccounts, onRequest });
  const [native, setNative] = useState(null); const [checking, setChecking] = useState(null); const [checkError, setCheckError] = useState(null);
  const [using, setUsing] = useState(''); const [useError, setUseError] = useState(null);
  const available = tools.filter(tool => tool.configSupported || tool.launchSupported);
  const [installed,setInstalled]=useState([]);
  const [order,setOrder]=useState(readProviderOrder);
  const [orderError,setOrderError]=useState(false);
  const refreshed=useRef(refreshRevision);
  const detect = can('projects_environment');
  const {refresh:refreshLocal} = local;
  useEffect(()=>{
    if (!active) return;
    if (refreshed.current!==refreshRevision) {
      refreshed.current=refreshRevision;
      if (canListAccounts) void refreshLocal(true);
    }
    if (!detect) return;
    let live=true;
    void onRequest('projects_environment',{}).then(result=>{
      if(live) setInstalled((result.tools || []).filter(item=>item.path).map(item=>item.id));
    },()=>{ if(live)setInstalled([]); });
    return ()=>{live=false;};
  },[active,refreshRevision,detect,onRequest,canListAccounts,refreshLocal]);
  const identified=available.filter(tool=>installed.includes(tool.id));
  const selected = providerHomeTool(!choice && identified.length ? identified : tools, providers, choice);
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
  const button = 'wb-btn';
  const needle = search.trim().toLowerCase();
  const showChatGpt = active && can('chatgpt_status');
  const [chatGptMatches, setChatGptMatches] = useState(true);
  const accountLabel = id => tools.find(tool => tool.id === id)?.label || id;
  const accountRows = canListAccounts ? local.rows.filter(row => {
    if (row.toolId === 'codex' || row.toolId === 'claude') return false;
    return [accountLabel(row.toolId), ...row.accounts.map(account => account.label || '')].join(' ').toLowerCase().includes(needle);
  }) : [];
  const appId = !appModel?.unavailable && appModel?.source!=='chatgpt' ? appModel?.providerId : null;
  const cliId = statuses.find(row=>row.state==='active')?.providerId;
  const ordered = orderProviders(providers, order, appId, cliId);
  const reorder = (id, move) => {
    const next=updateProviderOrder(ordered, order, id, move);
    setOrder(next); setOrderError(!writeProviderOrder(next));
  };
  const visible = ordered.filter(provider => `${provider.name} ${provider.baseUrl} ${provider.model}`.toLowerCase().includes(needle));
  return <section aria-label={tr("AI 供应商首页")} className="@container space-y-3">
    <div className="ai-provider-toolbar">
      {member && <div className="ai-provider-target">
        <label htmlFor={`${id}-tool`}>{tr('外部工具')}</label>
        <SelectMenu id={`${id}-tool`} value={toolId} options={available.map(tool => ({ value: tool.id, label: tool.label,
          description:installed.includes(tool.id) ? tr('已安装') : undefined }))} onChange={onToolChange} disabled={Boolean(using)} isDark={isDark} className="min-w-0 flex-1"/>
      </div>}
      <input type="search" aria-label={tr("搜索 AI 供应商")} value={search} onChange={event => setSearch(event.target.value)}
        placeholder={tr("搜索供应商、账户、地址或模型")} className="wb-field min-w-0 flex-1"/>
      {canSaveProvider && <button type="button" onClick={() => onAdd(member ? toolId : undefined)} className="wb-btn wb-primary"><Plus/>{tr("添加供应商")}</button>}
      {orderError && <p role="alert" className="text-xs text-amber-500">{tr('排序仅本次生效')}</p>}
      {local.error && <p role="alert" className="mt-2 text-xs text-amber-500">{tr("无法读取本机 AI 账户，请刷新重试。")}</p>}
      {checkError?.context === context && <p role="alert" className="mt-2 text-xs text-amber-500">{tr(checkError.message)}</p>}
    </div>
    <div className="ai-provider-grid items-start grid gap-3 @min-[58rem]:grid-cols-2">
      {showChatGpt && <AiChatGptAccountCard active={active} needle={needle} onMatch={setChatGptMatches} can={can} onRequest={onRequest} appModel={appModel} appModelBusy={appModelBusy} onApply={onApplyChatGpt} onSessionChanged={onChatGptSessionChanged} theme={theme} isDark={isDark} />}
      {accountRows.map(row => <AiLocalAccountCard key={JSON.stringify([row.toolId, local.checkedAt])} row={row} label={accountLabel(row.toolId)} disabled={!active || local.loading} can={can} onRequest={onRequest} onConfigureApi={canSaveProvider && Object.hasOwn(NATIVE_ACCOUNT_PRESETS, row.toolId) ? onConfigureAccount : undefined} theme={theme} isDark={isDark} />)}
      {visible.map(provider => {
      const probe = checks[provider.id]?.fingerprint === providerFingerprint(provider) ? checks[provider.id] : null;
      const compatible = member && selected?.protocols.includes(provider.protocol) && provider.targetApps.includes(toolId);
      const result = compatible ? statuses.find(item => item.providerId === provider.id) : null;
      const inUse = result?.state === 'active'; const configured = result?.state === 'configured';
      const blocked = !provider.hasCredential || !provider.model;
      const appliedToApp = !appModel?.unavailable && appModel?.providerId === provider.id && appModel.model === provider.model;
      const pinned=order.favorites.includes(provider.id);
      const canMove = dir => {
        const next=ordered[ordered.indexOf(provider)+dir];
        return !!next && !needle && ![appId,cliId].some(key=>key===provider.id || key===next.id) && pinned===order.favorites.includes(next.id);
      };
      const applyingToApp = appModelBusy?.providerId === provider.id && appModelBusy.model === provider.model;
      return <article key={provider.id} aria-label={tr("AI 供应商 {0}", { 0: provider.name })} data-dark={isDark} style={{order:provider.id===appId?-3:inUse?-2:pinned?-1:0}}
        className={`ai-source-card min-w-0 rounded-xl border p-4 ${theme.card} ${inUse || appliedToApp ? 'ring-1 ring-emerald-500/50' : ''}`}>
        <div className="flex items-center gap-3">
          <span className="ai-source-symbol"><Server size={18} aria-hidden="true" /></span>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-semibold" title={provider.name}>{provider.name}</h3>
            <p className={`mt-0.5 flex min-w-0 items-center gap-2 text-xs ${theme.textMuted}`}>
              <span className="shrink-0">{AI_PROTOCOLS.find(item => item.value === provider.protocol)?.label || provider.protocol}</span>
              <span className="truncate" title={provider.baseUrl}>· {tr('服务地址')}</span>
            </p>
          </div>
          {member && <span title={tr(result?.message) || (compatible ? tr("尚未完成本机状态检查") : tr("请编辑供应商，核对协议与关联工具"))}
            data-active={Boolean(inUse || configured)} className="ai-source-status">
            {compatible ? selected?.launchSupported ? tr("项目启动") : STATUS[result?.state] || (isChecking ? tr("检查中") : tr("待确认")) : tr("未关联此工具")}
          </span>}
          <button className="wb-icon-btn wb-compact wb-ghost ai-star" type="button" aria-pressed={pinned}
            onClick={()=>reorder(provider.id,'pin')} title={pinned?tr('取消收藏'):tr('收藏')} aria-label={pinned?tr('取消收藏'):tr('收藏')}>
            <Star fill={pinned?'currentColor':'none'}/></button>
        </div>
        <div className="flex flex-wrap min-w-0 items-center gap-2 text-xs leading-5">
          <Cpu size={14} aria-hidden="true" className={`shrink-0 ${theme.textMuted}`} />
          <span className="truncate font-medium" title={provider.model}>{tr("默认模型：{0}", { 0: provider.model || tr("待配置") })}</span>
          {probe && <span className="ai-probe" data-state={probe.kind} title={new Date(probe.at).toLocaleString()}>
            {probeLabels[probe.kind]}{probe.latency!=null && ' · '+probe.latency+' ms'}
          </span>}
          <span className={`ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] ${provider.hasCredential ? 'ai-source-ok' : 'text-amber-500'}`}>
            <KeyRound size={12} />{provider.hasCredential ? tr("已保存密钥") : tr("缺少密钥")}
          </span>
        </div>
        <div className="wb-actions wb-compact">
          {compatible && selected?.configSupported && !inUse && !configured && <button type="button" disabled={!active || !ready || Boolean(using) || blocked || !can('config_preview') || !can('config_apply')} title={blocked ? tr("先配置密钥和默认模型") : tr(result?.message) || tr("预览并确认后应用到当前工具")} onClick={() => use(provider)} className="wb-btn wb-outline">{using === provider.id ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}{tr('用于 {0}',{0:selected.label})}</button>}
          {can('app_model_apply') && <button type="button" disabled={!active || !ready || blocked || appliedToApp || Boolean(appModelBusy)} title={blocked ? tr("先配置密钥和默认模型") : undefined} onClick={() => onAppModelApply(provider.id, provider.model)} className={appliedToApp?'wb-btn':'wb-btn wb-primary'}>{applyingToApp ? <Loader2 size={13} className="animate-spin" /> : appliedToApp ? <CheckCircle2 size={13} /> : null}{appliedToApp ? tr('已用于卓控台') : tr('用于卓控台')}</button>}
          {compatible && selected?.launchSupported && <button type="button" onClick={onProjects} className={button}><Play size={13} />{tr("项目启动")}</button>}
          {member && !compatible && <button type="button" disabled={!canSaveProvider} onClick={() => onEdit(provider, toolId)} className={button}>{tr("关联此工具")}</button>}
          <button type="button" disabled={!can('provider_save')} onClick={() => onModels(provider)} className={button}><SlidersHorizontal size={13} />{tr("配置模型")}</button>
          <div className="ml-auto">
            <ResultActionsMenu isDark={isDark} disabled={!!busy[provider.id]} label={busy[provider.id] ? tr('测试中…') : tr('更多')}
              actions={[
                {id:'probe',label:tr('测试连接'),disabled:!can('provider_probe'),onSelect:()=>networkAction(provider,'provider_probe')},
                {id:'edit',label:tr('编辑 AI 供应商 {0}',{0:provider.name}),disabled:!canSaveProvider,onSelect:()=>onEdit(provider)},
                {id:'up',label:tr('上移'),disabled:!canMove(-1),onSelect:()=>reorder(provider.id,-1)},
                {id:'down',label:tr('下移'),disabled:!canMove(1),onSelect:()=>reorder(provider.id,1)},
                {id:'remove',label:tr('删除 AI 供应商 {0}',{0:provider.name}),danger:true,disabled:!can('provider_remove'),onSelect:()=>onRemove(provider)}
              ]}/>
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
