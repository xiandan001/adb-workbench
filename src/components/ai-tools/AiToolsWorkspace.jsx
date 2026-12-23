import { tr, useLocale } from '../../shared/i18n.js';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChartColumn, ChevronDown, Settings2, Boxes, FolderOpen, Info, Loader2, MessagesSquare, RefreshCw, Server, ShieldCheck } from 'lucide-react';
import { isDarkTheme } from '../../shared/theme';
import AiToolsDialog from './AiToolsDialog';
import AiProviderForm from './AiProviderForm';
import AiQuotaCard from './AiQuotaCard';
import AiModelsDialog from './AiModelsDialog';
import AiConfigPanel from './AiConfigPanel';
import AiConfigPreview from './AiConfigPreview';
import AiBackupsPanel from './AiBackupsPanel';
import AiSessionsPanel from './AiSessionsPanel';
import AiRouterPanel from './AiRouterPanel';
import AiResourcesPanel from './AiResourcesPanel';
import AiProjectsPanel from './AiProjectsPanel';
import AiSkillsPanel from './AiSkillsPanel';
import AiPortablePanel from './AiPortablePanel';
import AiProviderHome from './AiProviderHome';
import { NATIVE_ACCOUNT_PRESETS } from './aiProviderPresets';
import { aiToolsCan, providerDraft, providerInput } from './aiToolsModel';
import { connectionCompletionNotice, connectionFeedback, providerFeedbackCurrent, providerFeedbackToken } from './aiProviderHomeModel';
import '../WorkbenchTabs.css';
import './AiToolsLayout.css';
import AiQuickModel from './AiQuickModel';

export default memo(AiToolsWorkspace);

function AiToolsWorkspace({ active = true, incomingTabRequest, theme, isDark = isDarkTheme(theme), showToast, onRequest, onOpenMembership, membershipActive, onDisable }) {
  useLocale();
  const [snapshot, setSnapshot] = useState(null); const snapshotRef = useRef(null); const requestRef = useRef(onRequest);
  const [loading, setLoading] = useState(false); const [error, setError] = useState(''); const [tab, setTab] = useState('providers');
  const openedRequest = useRef('');
  const advanced = useRef(null);
  const [switching, setSwitching] = useState(false);
  const [projectFilter, setProjectFilter] = useState(null);
  const [form, setForm] = useState(null); const [remove, setRemove] = useState(null); const [removing, setRemoving] = useState(false);
  const [lastChange,setLastChange] = useState(null);
  const [undoBusy,setUndoBusy] = useState(false);
  const undoing = useRef(false);
  const [preview, setPreview] = useState(null); const [models, setModels] = useState(null);
  const [appModel, setAppModel] = useState(undefined);
  const [appModelError, setAppModelError] = useState('');
  const [appModelBusy, setAppModelBusy] = useState(null);
  const appModelLoadingTicket = useRef({ value: 0 }); const appModelMutation = useRef(false);
  const [configurationRevision, setConfigurationRevision] = useState(0);
  const [snapshotRevision, setSnapshotRevision] = useState(0); const [snapshotReady, setSnapshotReady] = useState(false); const [providerToolId, setProviderToolId] = useState('');
  const [busy, setBusy] = useState({}); const pending = useRef(new Set());
  const [quotaBusy, setQuotaBusy] = useState({});
  const feedbackEpoch = useRef(0);
  const [refreshRevision, refreshAccounts] = useState(0);
  const [checks, setChecks] = useState({});
  const [quotaResults, setQuotaResults] = useState({}); const [quotaErrors, setQuotaErrors] = useState({});
  const [quotaAutoRefresh, setQuotaAutoRefresh] = useState({});
  const alive = useRef(true); const activeRef = useRef(active); const loadTicket = useRef(0);
  const button = `inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-40 ${theme.button.secondary}`;
  useLayoutEffect(() => { requestRef.current = onRequest; activeRef.current = active; }, [onRequest, active]);
  const invalidateFeedback = useCallback(() => { feedbackEpoch.current++; setChecks({}); setQuotaErrors({}); setQuotaResults({}); }, []);
  const accept = useCallback(data => {
    if (!data || typeof data.membership?.activated !== 'boolean' || !Array.isArray(data.providers) || !Array.isArray(data.tools) || !Array.isArray(data.capabilities)) throw new Error(tr("AI 工具状态格式无效，请刷新后重试"));
    const state = data;
    if (snapshotRef.current && snapshotRef.current.membership.activated !== state.membership.activated) invalidateFeedback();
    snapshotRef.current = state; setSnapshot(state); setSnapshotReady(true); setSnapshotRevision(value => value + 1);
    setQuotaResults(Object.fromEntries((Array.isArray(data.quota) ? data.quota : []).map(item => [item.providerId, item])));
  }, [invalidateFeedback]);
  const readAppModel = useCallback(async () => {
    if (appModelMutation.current || !aiToolsCan(snapshotRef.current, 'app_model_get')) return;
    const ticket = ++appModelLoadingTicket.current.value;
    try {
      const result = await requestRef.current('app_model_get', {});
      if (!result?.ok || !Object.hasOwn(result, 'appModel')) throw new Error(tr("本应用模型状态无效，请刷新后重试。"));
      if (alive.current && ticket === appModelLoadingTicket.current.value) { setAppModel(result.appModel); setAppModelError(''); }
    } catch (failure) {
      if (alive.current && ticket === appModelLoadingTicket.current.value) setAppModelError(failure.message);
    }
  }, []);
  useEffect(() => window.electronAPI?.onAiOutboundSourceChanged?.(() => {
    if (activeRef.current) void readAppModel();
  }), [readAppModel]);
  const refresh = useCallback(async () => {
    const ticket = ++loadTicket.current; setSnapshotReady(false); setLoading(true); setError('');
    try {
      if (typeof requestRef.current !== 'function') throw new Error(tr("AI 工具接口尚未连接"));
      const data = await requestRef.current('snapshot', {});
      if (alive.current && ticket === loadTicket.current) { accept(data); void readAppModel(); }
    } catch (failure) { if (alive.current && ticket === loadTicket.current) setError(failure.message); }
    finally { if (alive.current && ticket === loadTicket.current) setLoading(false); }
  }, [accept, readAppModel]);
  useEffect(() => {
    alive.current = true; const ticket = appModelLoadingTicket.current;
    return () => { alive.current = false; ticket.value++; };
  }, []);
  useEffect(() => { if (active) void refresh(); }, [active, membershipActive, refresh]);
  useEffect(() => { const focus = () => { if (activeRef.current && !document.hidden) void refresh(); }; window.addEventListener('focus', focus); return () => window.removeEventListener('focus', focus); }, [refresh]);
  const request = useCallback(async (command, args = {}, options) => {
    if (!aiToolsCan(snapshotRef.current, command, options)) throw new Error(snapshotRef.current?.membership?.activated ? tr("此能力尚未接通，未执行操作") : tr("请先通过本软件会员中心完成激活"));
    return requestRef.current(command, args);
  }, []);
  const can = (command, options) => aiToolsCan(snapshot, command, options);
  const changeAppModel = async (command, args = {}) => {
    if (!activeRef.current || appModelMutation.current || !aiToolsCan(snapshotRef.current, command)) return;
    appModelMutation.current = true; appModelLoadingTicket.current.value++; setAppModelBusy({ command, ...args }); setAppModelError('');
    try {
      const result = await request(command, args);
      if (!result?.ok || !Object.hasOwn(result, 'appModel')) throw new Error(tr("本应用模型状态无效，请刷新后重试。"));
      if (alive.current) setAppModel(result.appModel);
    } catch (failure) {
      if (command === 'chatgpt_apply' && failure.code?.startsWith('AI_TOOLS_CHATGPT_')) {
        return { code: failure.code, message: failure.message };
      }
      if (alive.current) setAppModelError(failure.message);
    } finally {
      appModelMutation.current = false;
      if (alive.current) setAppModelBusy(null);
    }
  };
  const applyAppModel = (providerId, model) => changeAppModel('app_model_apply', { providerId, model });
  const applyChatGptModel = (profileId, model) => changeAppModel('chatgpt_apply', { profileId, model });
  const providers = snapshot?.providers || []; const tools = snapshot?.tools || [];
  const tabs = [
    { id: 'providers', label: tr("供应商"), icon: Server, enabled: true },
    { id: 'projects', label: tr("项目启动"), icon: FolderOpen, enabled: can('projects_snapshot') },
    { id: 'sessions', label: tr("会话记录"), icon: MessagesSquare, enabled: can('sessions_list') },
    { id: 'usage', label: tr("用量统计"), icon: ChartColumn, enabled: can('sessions_list') },
    { id: 'quota', label: tr("额度与余额"), enabled: can('quota_query') },
    { id: 'config', label: tr("配置应用"), enabled: can('config_preview') }, { id: 'backups', label: tr("配置备份"), enabled: can('backups_list') },
    { id: 'router', label: tr("本地路由"), enabled: can('router_status') },
    { id: 'mcp', label: 'MCP', enabled: can('resources_snapshot') && can('resources_mcp_save') }, { id: 'prompts', label: tr("提示词"), enabled: can('resources_snapshot') && can('resources_prompt_save') },
    { id: 'resourceBackups', label: tr("资源备份"), enabled: can('resources_backups_list') },
    { id: 'skills', label: 'Skills', enabled: can('skills_list') || can('skills_backups_list') },
    { id: 'portable', label: tr("加密迁移"), enabled: can('portable_export') || can('portable_recoveries_list') }].filter(item => item.enabled);
  const selectedTab = tabs.some(item => item.id === tab) ? tab : 'providers';
  const primaryIds = ['providers', 'projects', 'sessions', 'usage']; const primaryTabs = tabs.filter(item => primaryIds.includes(item.id)); const advancedTabs = tabs.filter(item => !primaryIds.includes(item.id));
  const renderTab = ({ id, label, icon: Icon }) => (
    <button key={id} type="button" role="tab" aria-selected={selectedTab === id} onClick={() => { setTab(id); if (advanced.current) advanced.current.open=false; }}>
      {Icon && <Icon aria-hidden="true" />}<span>{label}</span>
    </button>
  );

  useEffect(() => {
    if (!active || !snapshotReady || loading || !incomingTabRequest?.requestId || openedRequest.current === incomingTabRequest.requestId) return;
    openedRequest.current = incomingTabRequest.requestId;
    if (tabs.some(item => item.id === incomingTabRequest.tab)) setTab(incomingTabRequest.tab);
    else setError(tr('此功能暂不可用，请检查会员状态或工具权限。'));
  }, [active, snapshotReady, loading, incomingTabRequest, tabs]);

  const refreshAll = () => { refreshAccounts(value=>value+1); void refresh(); };
  const saveProvider = async provider => {
    invalidateFeedback();
    const result = await request('provider_save', { provider });
    if (alive.current) { setConfigurationRevision(value => value + 1); await refresh(); showToast?.(tr("供应商已保存，尚未改写工具配置")); }
    return result;
  };
  const removeProvider = async () => {
    if (!remove || removing) return; invalidateFeedback(); setRemoving(true); setError('');
    try { await request('provider_remove', { providerId: remove.id }); if (alive.current) { setRemove(null); await refresh(); showToast?.(tr("已删除保存的供应商记录，工具原配置未删除")); } }
    catch (failure) { if (alive.current) setError(failure.message); }
    finally { if (alive.current) setRemoving(false); }
  };
  const networkAction = async (provider, command) => {
    const isQuota = command === 'quota_query'; const pendingKey = isQuota ? `quota:${provider.id}` : provider.id;
    const updateBusy = isQuota ? setQuotaBusy : setBusy;
    if (pending.current.has(pendingKey)) return { skipped: true };
    const token = providerFeedbackToken(provider, feedbackEpoch.current); pending.current.add(pendingKey); updateBusy(previous => ({ ...previous, [provider.id]: command }));
    const current = () => alive.current && providerFeedbackCurrent(token, snapshotRef.current?.providers.find(item => item.id === provider.id), feedbackEpoch.current);
    if (isQuota) setQuotaErrors(previous => ({ ...previous, [provider.id]: '' }));
    try {
      const result = await request(command, { providerId: provider.id });
      if (!current()) return { skipped: true };
      if (result?.cancelled) {
        if (!isQuota) {
          showToast?.(connectionCompletionNotice(result));
        }
        return result;
      }
      if (command === 'quota_query') {
        if (result?.providerId !== provider.id) throw new Error(tr("额度结果与当前供应商不一致，未显示数据"));
        setQuotaResults(previous => ({ ...previous, [provider.id]: result }));
      } else {
        const value = connectionFeedback(result);
        setChecks(previous => ({...previous,[provider.id]:{fingerprint:token.fingerprint,at:Date.now(),
          kind:result.inferenceVerified ? 'model' : value.status==='partial' ? 'partial' : 'endpoint',
          latency:Number.isFinite(result.latencyMs) ? result.latencyMs : null}}));
        showToast?.(connectionCompletionNotice(result, value));
      }
      return result;
    } catch (failure) {
      if (current()) {
        if (command === 'quota_query') setQuotaErrors(previous => ({ ...previous, [provider.id]: failure.message }));
        else {
          setChecks(previous=>({...previous,[provider.id]:{fingerprint:token.fingerprint,at:Date.now(),kind:'failed'}}));
          const value = { status: 'error', message: failure.message || tr("连接测试失败，请重试。") };
          showToast?.(connectionCompletionNotice(null, value));
        }
      }
      return { status: 'error', reason: failure.message };
    } finally { pending.current.delete(pendingKey); if (alive.current) updateBusy(previous => { const next = { ...previous }; delete next[provider.id]; return next; }); }
  };
  const readModels = async providerId => {
    const provider = snapshotRef.current?.providers.find(item => item.id === providerId);
    if (!provider) throw new Error(tr("供应商已不存在，请刷新后重新打开模型配置"));
    const token = providerFeedbackToken(provider, feedbackEpoch.current);
    const result = await request('models_list', { providerId });
    if (!alive.current || !providerFeedbackCurrent(token, snapshotRef.current?.providers.find(item => item.id === providerId), feedbackEpoch.current)) throw Object.assign(new Error(tr("供应商状态已变化，请重新读取模型列表")), { code: 'AI_TOOLS_PROVIDER_CHANGED' });
    if (!Array.isArray(result?.models) || result.models.some(item => typeof item?.id !== 'string')) throw new Error(tr("模型列表格式无效"));
    return result;
  };
  const saveModels = changes => {
    const provider = snapshotRef.current?.providers.find(item => item.id === models?.provider.id);
    if (!provider) throw new Error(tr("供应商已不存在，请刷新后重试"));
    const modelChanges = { model: changes.model, ...(Object.hasOwn(changes, 'claudeModels') ? { claudeModels: changes.claudeModels } : {}) };
    return saveProvider(providerInput({ ...providerDraft(provider), ...modelChanges }, provider));
  };
  const openPreview = (result, restoring = false, resourceMode = false) => {
    if (!result || typeof result.token !== 'string' || !Array.isArray(result.files)) throw new Error(tr("配置预览格式无效，未执行写入"));
    setPreview({ value: result, restoring, resourceMode });
  };
  const applyPreview = async token => {
    const result = await request(preview?.resourceMode ? 'resources_apply' : 'config_apply', { token }, { restoring: preview?.restoring === true });
    if (!alive.current) return;
    if (!preview?.resourceMode) setLastChange(result.operation==='apply' && result.backupId ? result : null);
    invalidateFeedback(); setConfigurationRevision(value => value + 1); await refresh();
    showToast?.(result.operation === 'restore' ? tr("配置已恢复") : tr("配置已应用，并已创建恢复备份"));
  };
  const undoLatest = async () => {
    if (!lastChange || !activeRef.current || undoing.current) return;
    undoing.current=true; setUndoBusy(true); setError('');
    try {
      const plan = await request('backup_preview_restore',{backupId:lastChange.backupId});
      if (!alive.current || !activeRef.current) return;
      if (!plan.token || plan.operation!=='restore' || plan.toolId!==lastChange.toolId || plan.providerId!==lastChange.providerId)
        throw Error(tr('配置预览格式无效，未执行写入'));
      await request('config_apply',{token:plan.token},{restoring:true});
      if (!alive.current) return;
      setLastChange(null); invalidateFeedback(); setConfigurationRevision(value=>value+1);
      await refresh(); showToast?.(tr('配置已恢复'));
    } catch(failure) { if (alive.current) setError(failure.message); }
    finally { undoing.current=false; if (alive.current) setUndoBusy(false); }
  };
  const imported = async () => { invalidateFeedback(); setConfigurationRevision(value => value + 1); await refresh(); };
  const changeQuotaAutoRefresh = (id, enabled) => setQuotaAutoRefresh(previous => ({ ...previous, [id]: enabled }));

  let appModelLabel;
  if (appModel?.unavailable) appModelLabel = tr("本应用选用的模型不可用，请重新选择或恢复内置 AI。");
  else if (appModel?.source === 'chatgpt') appModelLabel = tr('当前生效：{0} · {1}', { 0: appModel.name, 1: appModel.model });
  else if (appModel) appModelLabel = tr("本应用 AI：{0} · {1}", { 0: appModel.name, 1: appModel.model });
  else if (appModel === null) appModelLabel = snapshot?.membership.activated ? tr("本应用 AI：内置 AI") : tr("本应用 AI：内置 AI（需要会员）");
  else appModelLabel = appModelError ? tr("无法读取本应用模型。") : tr("正在读取本应用模型…");

  const providerHome = snapshot && selectedTab === 'providers' && <AiProviderHome active={active} checks={checks} refreshRevision={refreshRevision} ready={snapshotReady && !loading} revision={configurationRevision + snapshotRevision} choice={providerToolId} onToolChange={setProviderToolId} providers={providers} tools={tools} onRequest={request} can={can} theme={theme} isDark={isDark} onPreview={result => openPreview(result)} onEdit={(provider, toolId) => setForm({ provider, toolId })} onModels={provider => { setAppModelError(''); setModels({ provider, items: [] }); }} appModel={appModel} appModelBusy={appModelBusy} onAppModelApply={applyAppModel} onApplyChatGpt={applyChatGptModel} onChatGptSessionChanged={readAppModel} onRemove={setRemove} onAdd={toolId => setForm({ provider: null, toolId })} onProjects={() => setTab('projects')} networkAction={networkAction} busy={busy} quotaResults={quotaResults} quotaErrors={quotaErrors} quotaBusy={quotaBusy} quotaRevision={configurationRevision} quotaAutoRefresh={quotaAutoRefresh} onQuotaAutoRefresh={changeQuotaAutoRefresh} member={snapshot.membership.activated} onConfigureAccount={(toolId, model) => setForm({ provider: null, toolId, preset: NATIVE_ACCOUNT_PRESETS[toolId], model })} />;

  return <section aria-label={tr("AI 工具工作区")} data-dark={isDark} className={`ai-tool-hub @container min-w-0 ${theme.text}`}>
    <header className="ai-hub-head">
      <div className="ai-hub-model">
        <span className="ai-hub-symbol"><Boxes size={20}/></span>
        <div className="min-w-0">
          <h2 className="sr-only">{tr("AI 工具")}</h2>
          <span className="ai-hub-label">{tr('卓控台当前模型')}</span>
          <strong role="status" title={appModelLabel}>{appModel && !appModel.unavailable ? [appModel.name,appModel.model].join(' · ') : appModel===null && snapshot?.membership.activated ? tr('内置 AI') : appModelLabel}</strong>
        </div>
        {can('app_model_get') && <button type="button" className="wb-btn wb-compact" disabled={!active || !!appModelBusy || !snapshotReady} onClick={()=>setSwitching(true)}>
          {tr('切换模型')}<ChevronDown/></button>}
      </div>
      <div className="ai-hub-tools">
        <button type="button" aria-label={tr("刷新 AI 工具状态")} title={tr("刷新本地状态及当前工具配置；额度遵循自动刷新开关，不发送模型推理请求")} disabled={loading} onClick={refreshAll} className="wb-icon-btn">
          {loading ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
        </button>
        <details ref={advanced} onBlur={event=>{ if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open=false; }}
          onKeyDown={event=>{ if(event.key==='Escape'){event.currentTarget.open=false; event.currentTarget.querySelector('summary').focus();} }}>
          <summary className="wb-btn"><Settings2/>{primaryIds.includes(selectedTab) ? tr('高级工具与恢复') : tabs.find(item=>item.id===selectedTab)?.label}<ChevronDown/></summary>
          <div className="ai-hub-menu">
            <div role="tablist" aria-orientation="vertical" aria-label={tr("AI 高级工具")}>{advancedTabs.map(renderTab)}</div>
      {Boolean(appModel || appModel === undefined && appModelError) && can('app_model_restore') && <button type="button" disabled={!active || Boolean(appModelBusy)} onClick={() => changeAppModel('app_model_restore')} className={button}>{appModelBusy?.command === 'app_model_restore' && <Loader2 size={13} className="animate-spin" />}{tr("恢复内置 AI")}</button>}
        {onDisable && <button type="button" onClick={onDisable} className={button}>{tr("关闭工具管理模块")}</button>}
          </div>
        </details>
      </div>
      {appModelError && <p role="alert" className="basis-full break-words text-xs text-red-500">{tr(appModelError)}</p>}
    </header>
    <p role="note" className={`ai-hub-note ${isDark ? 'text-neutral-400' : 'text-slate-500'}`}><Info size={14} aria-hidden="true"/>{tr('卓控台与外部工具独立配置，切换前请核对目标。')}</p>
    {active && switching && <AiQuickModel theme={theme} onRequest={onRequest} showToast={showToast} onClose={()=>setSwitching(false)}/>}

    {error && <p role="alert" className="break-words rounded-lg border border-red-500/25 bg-red-500/5 px-3 py-2 text-xs text-red-500">{tr(error)}</p>}
    {(snapshot?.warning || snapshot?.storage?.warning) && <p role="status" className="rounded-lg border border-amber-500/25 px-3 py-2 text-xs text-amber-500">{snapshot.warning || snapshot.storage.warning}</p>}
    {snapshot && <>
      <div role="tablist" aria-label={tr("AI 工具功能")} className="workbench-tabs" data-dark={isDark}>
        {primaryTabs.map(renderTab)}
      </div>
      {lastChange && can('backup_preview_restore') && can('config_apply',{restoring:true}) && <div className="ai-last-change" role="status">
        <span>{tr('已更新 {0} 的配置',{0:tools.find(item=>item.id===lastChange.toolId)?.label || lastChange.toolId})}</span>
        <button type="button" disabled={!active || undoBusy} className="wb-btn wb-compact"
          title={tr('恢复本次修改前的文件，外部改动不会被覆盖')} onClick={undoLatest}>
          {undoBusy && <Loader2 className="animate-spin"/>}{tr('一键回滚')}</button>
        <button type="button" className="wb-btn wb-compact wb-ghost" disabled={undoBusy} onClick={()=>setLastChange(null)}>{tr('关闭')}</button>
      </div>}
      {providerHome}
      {selectedTab === 'quota' && <><p className={`text-xs ${theme.textMuted}`}>{tr("服务商额度与余额，不等于本机调用量。默认每 60 秒自动刷新，可分别关闭；页面、窗口或卡片不可见时暂停。")}</p><div className="grid gap-3 @min-[46rem]:grid-cols-2">{providers.map(provider => <AiQuotaCard key={provider.id} provider={provider} result={quotaResults[provider.id]} error={quotaErrors[provider.id]} busy={Boolean(quotaBusy[provider.id])} canQuery={can('quota_query')} onQuery={() => networkAction(provider, 'quota_query')} theme={theme} active={active && selectedTab === 'quota' && snapshotReady && !loading} revision={configurationRevision} autoRefresh={quotaAutoRefresh[provider.id]} onAutoRefresh={enabled => changeQuotaAutoRefresh(provider.id, enabled)} />)}{!providers.length && <p className={`rounded-lg border border-dashed border-slate-400/25 p-6 text-center text-xs ${theme.textMuted}`}>{tr("请先添加供应商并设置额度适配器。")}</p>}</div></>}
      {selectedTab === 'config' && <AiConfigPanel providers={providers} tools={tools} theme={theme} isDark={isDark} canPreview={can('config_preview')} onPreview={async args => openPreview(await request('config_preview', args))} />}
      {selectedTab === 'backups' && <AiBackupsPanel refreshKey={configurationRevision} onRequest={request} onPreview={result => openPreview(result, true)} canRestore={can('backup_preview_restore') && can('config_apply', { restoring: true })} theme={theme} />}
      {['sessions','usage'].includes(selectedTab) && <AiSessionsPanel active={active} can={can} view={selectedTab} projectFilter={projectFilter} onClearProjectFilter={()=>setProjectFilter(null)} onRequest={request} tools={tools} canScan={can('sessions_scan')} canOpen={can('sessions_open')} theme={theme} isDark={isDark} />}
      {selectedTab === 'router' && <AiRouterPanel active={active} providers={providers} tools={tools} onRequest={request} can={can} onProvidersChanged={refresh} theme={theme} isDark={isDark} showToast={showToast} />}
      {['mcp', 'prompts'].includes(selectedTab) && <AiResourcesPanel key={selectedTab} kind={selectedTab === 'mcp' ? 'mcp' : 'prompt'} active={active} refreshKey={configurationRevision} onRequest={request} can={can} onPreview={result => openPreview(result, false, true)} theme={theme} isDark={isDark} showToast={showToast} />}
      {selectedTab === 'resourceBackups' && <AiBackupsPanel resourceMode refreshKey={configurationRevision} onRequest={request} onPreview={result => openPreview(result, true, true)} canRestore={can('resources_backup_preview_restore') && can('resources_apply', { restoring: true })} theme={theme} />}
      {selectedTab === 'projects' && <AiProjectsPanel active={active} onShowSessions={can('sessions_list') ? path=>{setProjectFilter({path,requestId:crypto.randomUUID()}); setTab('sessions');} : undefined} providers={providers} tools={tools} onRequest={request} can={can} theme={theme} isDark={isDark} showToast={showToast} />}
      {selectedTab === 'skills' && <AiSkillsPanel recoveryOnly={!snapshot.membership.activated} active={active} onRequest={request} can={can} theme={theme} isDark={isDark} showToast={showToast} />}
      {selectedTab === 'portable' && <AiPortablePanel recoveryOnly={!snapshot.membership.activated} active={active} onRequest={request} can={can} theme={theme} showToast={showToast} onImported={imported} />}
    </>}
    {snapshot && !snapshot.membership.activated && <div className={`flex flex-wrap items-center gap-2 rounded-xl border p-3 text-xs ${theme.card}`}>
      <ShieldCheck size={16} aria-hidden="true" className="text-emerald-500" />
      <p className="min-w-0 flex-1">{tr("外部工具配置、Skills 和本地路由等高级功能需要会员。")}</p>
      {onOpenMembership && <button type="button" onClick={onOpenMembership} className={button}>{tr("打开会员中心")}</button>}
      {can('router_stop') && <button type="button" onClick={() => { void request('router_stop', {}).then(() => showToast?.(tr("本地路由已停止")), failure => setError(failure.message)); }} className={button}>{tr("停止本地路由")}</button>}
    </div>}
    {!snapshot && loading && <p role="status" className={`p-8 text-center text-sm ${theme.textMuted}`}>{tr("正在读取 AI 工具本地状态…")}</p>}
    {active && form && can('provider_save') && <AiProviderForm key={form.provider?.id || `new:${form.toolId || ''}`} provider={form.provider} defaultToolId={form.toolId} initialPreset={form.preset} initialModel={form.model} focusModels={form.focusModels} tools={tools} theme={theme} isDark={isDark} onReadModels={form.provider && can('models_list') ? () => readModels(form.provider.id) : undefined} onSave={saveProvider} onClose={() => setForm(null)} />}
    {active && models && <AiModelsDialog key={models.provider.id} provider={models.provider} models={models.items} theme={theme} isDark={isDark} canSave={can('provider_save')} onReadModels={can('models_list') ? () => readModels(models.provider.id) : undefined} onClose={() => setModels(null)} onSave={saveModels} appModel={appModel} appModelBusy={appModelBusy} appModelError={appModelError} canApplyToApp={can('app_model_apply')} onAppModelApply={applyAppModel} />}
    {active && preview && aiToolsCan(snapshot, preview.resourceMode ? 'resources_apply' : 'config_apply', { restoring: preview.restoring }) && <AiConfigPreview preview={preview.value} restoring={preview.restoring} theme={theme} onApply={applyPreview} onClose={() => setPreview(null)} />}
    {active && remove && <AiToolsDialog title={tr("删除 AI 供应商？")} theme={theme} busy={removing} onClose={() => setRemove(null)}><p className="text-sm">{remove.name}</p><p className={`mt-2 text-xs leading-5 ${theme.textMuted}`}>{tr("只删除本软件保存的供应商和密钥，不删除或还原任何工具的现有配置。")}</p>{error && <p role="alert" className="mt-3 text-xs text-red-500">{tr(error)}</p>}<div className="mt-4 flex justify-end gap-2"><button type="button" disabled={removing} onClick={() => setRemove(null)} className={button}>{tr("取消")}</button><button type="button" disabled={removing || !can('provider_remove')} onClick={removeProvider} className="inline-flex items-center gap-2 rounded-lg bg-red-500 px-4 py-2 text-sm text-white disabled:opacity-50">{removing && <Loader2 size={14} className="animate-spin" />}{tr("确认删除供应商")}</button></div></AiToolsDialog>}
  </section>;
}
