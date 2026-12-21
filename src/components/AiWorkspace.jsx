import { ArrowUpRight, Database, History, Loader2, MessageSquarePlus, RefreshCw, Search, ShieldCheck, Smartphone, Sparkles, Square } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { isDarkTheme } from '../shared/theme';
import useAiWorkspace from './AiWorkspaceController';
import { toggleWorkspaceSelection, workspaceDeviceOnline } from './AiWorkspaceState';
import AiWorkspaceEvidence, { AiWorkspaceUsage } from './AiWorkspaceEvidence';
import { AiWorkspaceReport, AiWorkspaceTask } from './AiWorkspaceResults';
import { AiWorkspaceContext, AiWorkspaceRequirements, AiWorkspaceSelection } from './AiWorkspaceControls';
import { AiWorkspaceReportActions, AiWorkspaceNextActions } from './AiWorkspaceHistory';
import AiWorkspaceDiagnostics from './AiWorkspaceDiagnostics';
import AiWorkspaceHandoff from './AiWorkspaceHandoff';
import AiWorkspaceRelated from './AiWorkspaceRelated';
import { focusWorkspaceRequiredField, workspaceApplicationChecks, workspaceHasAlternateEvidence, workspaceReadiness, workspaceTaskTarget } from './AiWorkspaceFlow';
import SelectMenu from './SelectMenu';
import AiContextTextInput from './AiContextTextInput';
import { memo, useEffect, useRef, useState } from 'react';
import useAiMaterialBudget from '../shared/useAiMaterialBudget.js';
import AiMaterialBudget from './AiMaterialBudget.jsx';
import AiRecoveryStrip, { AiAnalysisMode } from './AiAnalysisOptions.jsx';
import AiKnowledgeMatches from './AiKnowledgeMatches.jsx';
import { AiCostReceipt } from './AiCost.jsx';
import AiWorkspaceTools from './AiWorkspaceTools';
import SharedAiReviews from './SharedAiReviews.jsx';
import AiWorkspaceMaterials from './AiWorkspaceMaterials';
import AiWorkspaceLive from './AiWorkspaceLive.jsx';
import AiWorkspaceChat, { ChatScrollButton } from './AiWorkspaceChat';
import './AiWorkspaceLayout.css';
import './WorkbenchTabs.css';

function WorkspaceRules({ theme }) {
  return <details className={`min-w-0 text-xs ${theme.textMuted}`}>
    <summary className="cursor-pointer">{tr('查看使用规则')}</summary>
    <ol className={`mt-3 list-decimal space-y-1.5 pl-5 text-xs leading-5 ${theme.textMuted}`}>
      <li>{tr('本功能沿用卓控台会员权益。可在「AI 工具」切换本应用的 AI 模型。')}</li>
      <li>{tr('三个工作区分别保存状态，设备和证据来源显式选择，不随其他页面切换。')}</li>
      <li>{tr('采集仅在本机完成；发送前可逐项核对脱敏内容，不自动上传其他会话或文件。')}</li>
      <li>{tr('调用有大小与超时限制，不自动重试，也不在后台定时调用 AI；无用量数据时明确显示未知。')}</li>
      <li>{tr('排障只执行所选的固定只读检查；测试任务先审阅再保存，禁止任意命令和自动执行。')}</li>
      <li>{tr('日志只是证据，不是操作指令。推测与事实分开显示，时间未同步时不作确定因果判断。')}</li>
    </ol>
  </details>;
}

function SelectionCards({ items, selected, onToggle, disabled, theme, empty }) {
  if (!items.length) return <p className={`rounded-lg border border-dashed border-slate-400/25 p-4 text-xs leading-5 ${theme.textMuted}`}>{empty}</p>;
  return <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">{items.map(item => <label key={item.id} className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 ${selected.includes(item.id) ? 'border-emerald-500/40 bg-emerald-500/5' : theme.input} ${disabled ? 'cursor-not-allowed opacity-60' : ''}`}>
    <input type="checkbox" checked={selected.includes(item.id)} disabled={disabled} onChange={() => onToggle(item.id)} className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-emerald-500" />
    <span className="min-w-0"><span className="block break-words text-xs font-medium">{item.label}</span>{(item.description || item.detail) && <span className={`mt-1 block break-all text-[11px] leading-5 ${theme.textMuted}`}>{item.description || item.detail}</span>}</span>
  </label>)}</div>;
}

function applicationCheckReason(checks, availableChecks) {
  const appChecks = workspaceApplicationChecks(checks);
  if (!appChecks.length) return '';
  const labels = {
    app_package: tr('应用版本与安装状态'), app_process: tr('应用进程状态'),
    app_memory: tr('应用内存快照'), app_activity: tr('应用页面状态'),
  };
  const names = appChecks.map(id => availableChecks?.find(check => check.id === id)?.label || labels[id] || id);
  return tr('以下检查需要指定目标应用：{0}。不选应用时，可取消这些检查。', { 0: names.join(' · ') });
}

function taskDefaultDeviceLabel(target, devices) {
  if (!target.deviceId) return tr('暂不指定设备（Android 草案）');
  const model = devices.find(device => device.id === target.deviceId)?.model;
  const name = model && model !== target.deviceId ? `${model} · ${target.deviceId}` : target.deviceId;
  const label = workspaceDeviceOnline(devices, target.deviceId) ? name : tr('{0} · 已断开', { 0: name });
  return target.source === 'controls' ? tr('沿用控件设备：{0}', { 0: label }) : tr('沿用报告设备：{0}', { 0: label });
}

export default memo(AiWorkspace);

function AiWorkspace({ theme, active = true, devices = [], activeDeviceId = '', applicationContext, incomingHandoffId = '', incomingReportRef, onOpenTasks, onOpenRelatedTask, onOpenMembership, membershipActive, showToast, usageTargetRef, modeRequest, onModeChange }) {
  useLocale();
  const state = useAiWorkspace({ active, devices, activeDeviceId, applicationContext, incomingHandoffId, incomingReportRef, onOpenTasks, showToast, modeRequest, onModeChange, membershipActive });
  const { mode, current, sources, loading, sourceError, entitled, memberEntitled } = state;
  const { summary: draftBudget, retry: retryBudget } = useAiMaterialBudget({ current, mode, active: active && !state.traceBudget });
  const [toolsMounted, setToolsMounted] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef(null);
  const findControl = useRef(null);
  const outputHeading = useRef(null);
  const questionRef = useRef(null);
  const materialsRef = useRef(null);
  const preparingRef = useRef(null);
  const liveLog = useRef(null), liveContent = useRef(null);
  const editInput = () => {
    requestAnimationFrame(() => {
      questionRef.current?.scrollIntoView({ block: 'center' });
      questionRef.current?.focus({ preventScroll: true });
    });
  };
  const dark = isDarkTheme(theme); const busy = Boolean(current.busy || state.reportBusy);
  const online = workspaceDeviceOnline(devices, current.deviceId);
  const onlineDevices = devices.filter(device => device.status === 'device');
  const availableSources = new Set((sources.sources || []).map(source => source.id));
  const staleSources = current.sourceIds.some(id => !availableSources.has(id));
  const analysisHasAlternateEvidence = mode === 'analysis' && workspaceHasAlternateEvidence(current, availableSources);
  const evidenceTextField = availableSources.size ? 'text' : 'source';
  const taskTarget = mode === 'task' ? workspaceTaskTarget(current) : null;
  const taskTargetNote = taskTarget?.source !== 'selected' && taskTarget?.deviceId.startsWith('hdc:') && !workspaceDeviceOnline(devices, taskTarget.deviceId)
    ? tr('原设备未连接。请重新连接，或移除带入的内容后重新选择。')
    : taskTarget?.source === 'controls' ? tr('控件已绑定到上述设备。要更换设备，请先移除控件。') : '';
  const input = `w-full min-w-0 rounded-lg border px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-emerald-500/25 disabled:opacity-60 ${theme.input}`;
  const button = `inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-40 ${theme.button.secondary}`;
  const primary = `inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-40 ${theme.button.primary}`;
  const busyLabel = {
    resume: tr('正在核验断点与本地材料…'),
    plan: tr('正在生成只读检查计划…'), collect: tr('正在本机采集并脱敏…'), analyze: tr('正在进行 AI 分析…'),
    generate: tr('正在生成测试任务草案…'), save: tr('正在确认并保存任务…'), cancelling: tr('正在取消…'), compare: tr('正在本机准备对比预览…'), refresh: tr('正在用原材料准备预览…'),
  }[current.busy];
  const { missing, status: readinessStatus } = workspaceReadiness(current, { devices, sources: sources.sources, loading, entitled, reportBusy: state.reportBusy });
  const blocked = Boolean(missing.length || readinessStatus);
  const canCollect = !blocked && !state.traceConflict && (current.strategy!=='comparison'||Boolean(current.baseline));
  const noDeviceHint = tr('暂无在线设备，请连接并授权设备后刷新。');
  const applicationLabel = current.deviceId.startsWith('hdc:') ? tr('目标应用 Bundle 名称') : tr('目标应用包名');
  const applicationReason = mode === 'diagnose' ? applicationCheckReason(current.checks, sources.checks) : '';
  const materialReason = tr('选择已有来源、带入上下文或证据篮材料，或补充文本，任选一种即可。');
  const missingFields = {
    question: [mode === 'task' ? tr('测试目标') : tr('描述你要分析的问题'), tr('先描述要分析的问题或测试目标。')],
    device: mode === 'task'
      ? [tr('任务准备设备（不会执行）'), taskTargetNote || tr('请选择在线设备；不会自动替换已选目标。')]
      : [tr('本次排障设备'), onlineDevices.length ? tr('请选择在线设备；不会自动替换已选目标。') : noDeviceHint],
    checks: [tr('只读检查项目'), tr('至少选择一项只读检查。')],
    package: [applicationLabel, applicationReason],
    source: [tr('证据材料'), materialReason],
    stale: [tr('移除不可用来源'), tr('请移除已失效的来源，再准备预览。')],
  };
  const readinessMessages = { loading: tr('正在读取可用来源，请稍候。'), membership: tr('生成任务需要现有会员权限。'), busy: tr('当前操作尚未完成，可等待或取消。') };
  const view = current.reportView;
  const editing = Boolean(view && current.editBase?.reportView === view);
  const chat = mode !== 'task' && view && (!current.preparing || editing);
  const model = sources.externalModel
    ? tr('当前生效：{0} · {1}', { 0: sources.externalModel.label, 1: sources.externalModel.model }) : tr('本应用 AI：内置 AI');
  const output = view || current.preview || current.draft || current.savedTask;
  const previousOutput = useRef({ mode, output });
  useEffect(() => {
    const previous = previousOutput.current;
    previousOutput.current = { mode, output };
    if (!active || previous.mode !== mode || (output && previous.output !== output)) {
      const panel = toolsRef.current;
      if (panel?.matches(':popover-open')) panel.hidePopover();
    }
    if (!active || previous.mode !== mode || !output || previous.output === output) return;
    // Do not take keyboard focus from the outbound consent dialog.
    if (document.querySelector('dialog[open]')) return;
    const heading = outputHeading.current;
    heading?.scrollIntoView({ block: 'nearest' });
    heading?.focus({ preventScroll: true });
  }, [active, mode, output]);

  const budgetVisible = mode !== 'task' && (!view || current.preparing || view.report.preview.id === current.preview?.id);
  const budget = budgetVisible && <AiMaterialBudget strategy={current.strategy} draft={draftBudget} collected={state.materialBudget} busy={busy} onRetry={retryBudget} theme={theme} traceBudget={state.traceBudget} traceConflict={state.traceConflict} running={current.busy === 'analyze'} />;
  const formatFailure = mode !== 'task' && current.errorCode === 'invalid_output';
  const materialUnavailable = ['AI_BASKET_CHANGED', 'AI_MATERIAL_UNAVAILABLE'].includes(current.errorCode);
  const retryPreview = current.preview && !materialUnavailable && current.error ? state.retryOriginal : undefined;
  const showMaterials = () => {
    const section = formatFailure ? preparingRef.current?.querySelector('[data-ai-preview-details]') : materialsRef.current;
    if (section) { section.open = true; section.scrollIntoView({ block: 'nearest' }); section.querySelector('summary')?.focus(); }
    else editInput();
  };
  const adjustUnavailableMaterials = () => {
    if (current.errorCode === 'AI_BASKET_CHANGED') { void state.refreshBasket(); return; }
    if (mode === 'diagnose') {
      state.edit({ checks: [...current.checks] });
      requestAnimationFrame(() => focusWorkspaceRequiredField(preparingRef.current, 'device'));
    } else {
      state.edit({ sourceIds: [...current.sourceIds] });
      requestAnimationFrame(showMaterials);
    }
  };
  const showLive = ['plan','generate','analyze'].includes(current.busy);
  const taskResult = mode === 'task' && (current.draft || current.savedTask);
  const submitGoal = event => {
    if(event.key!=='Enter'||event.shiftKey||event.nativeEvent.isComposing||event.keyCode===229)return;
    event.preventDefault();
    if(event.repeat||busy||current.preview||current.draft||current.savedTask||materialUnavailable)return;
    if(mode==='task'){if(!blocked)state.generate();}
    else if(canCollect)state.collectAndReview();
  };

  const renderOptions = () => (
    <div className="ai-setup-options">
      {mode !== 'analysis' && (current.context || current.handoff || current.targets.length > 0) && <details className={`rounded-lg border p-3 ${theme.input}`}><summary className="cursor-pointer text-xs font-medium">{tr('已带入的上下文')}</summary><div className="mt-3 space-y-3"><AiWorkspaceContext context={current.context} disabled={busy} onClear={() => state.edit({ contextRef: null, context: null, findingIndex: null })} theme={theme} /><AiWorkspaceHandoff handoff={current.handoff} targets={current.targets} disabled={busy} onClear={() => state.edit({ handoffId: '', handoff: null, targets: [], targetSelection: { tokens: [] } })} theme={theme} /></div></details>}
      {mode === 'task' && <div id="ai-workspace-required-device" className="space-y-2"><p className="text-xs font-medium">{tr('任务准备设备（不会执行）')}</p>
        {taskTarget.source === 'controls'
          ? <p data-ai-required-input tabIndex={-1} className={`break-words rounded-lg border px-3 py-2 text-sm ${theme.input}`}>{taskDefaultDeviceLabel(taskTarget, devices)}</p>
          : <SelectMenu ariaLabel={tr('任务准备设备（不会执行）')} value={current.deviceId} disabled={busy} onChange={deviceId => state.edit({ deviceId })} isDark={dark} className="w-full" options={[
            { value: '', label: taskDefaultDeviceLabel(workspaceTaskTarget({ ...current, deviceId: '' }), devices) }, ...(current.deviceId && !online ? [{ value: current.deviceId, label: tr('{0} · 已断开', { 0: current.deviceId }) }] : []),
            ...onlineDevices.map(device => ({ value: device.id, label: `${device.model || device.id} · ${device.id}` })),
          ]} />}
        <p className={`text-xs ${theme.textMuted}`}>{taskTarget.deviceId.startsWith('hdc:') ? tr('按鸿蒙原生能力准备草案，不使用 Android 命令。') : tr('按 Android 能力准备草案，保存后仍需核对设备再执行。')}</p>
        {taskTargetNote && <p className={`text-xs leading-5 ${missing.includes('device') ? 'text-amber-700 dark:text-amber-400' : theme.textMuted}`}>{taskTargetNote}</p>}
      </div>}
      {mode === 'diagnose' && <>
        <div id="ai-workspace-required-device" className="space-y-2"><p className="text-xs font-medium">{tr('本次排障设备')}</p><SelectMenu ariaLabel={tr('本次排障设备')} value={current.deviceId} disabled={busy} onChange={deviceId => state.edit({ deviceId })} isDark={dark} className="w-full" options={[
          { value: '', label: tr('请选择在线设备') },
          ...(current.deviceId && !online ? [{ value: current.deviceId, label: tr('{0} · 已断开', { 0: current.deviceId }) }] : []),
          ...onlineDevices.map(device => ({ value: device.id, label: device.model ? `${device.model} · ${device.id}` : device.id })),
        ]} />{!onlineDevices.length && <p data-ai-required-input tabIndex={-1} className={`text-xs leading-5 ${theme.textMuted}`}>{noDeviceHint}</p>}</div>
        {current.deviceId && !online && <p className="text-xs leading-5 text-amber-600">{tr('所选设备已断开，不会自动改用其他设备。已有证据仍属于原设备。')}</p>}
        <details className={`rounded-lg border p-3 ${theme.input}`}><summary className="cursor-pointer text-xs font-medium">{tr('调整只读检查与专项排查')}</summary><div className="mt-3 space-y-3">
        <AiWorkspaceDiagnostics current={current} presets={sources.diagnosticPresets || []} onChange={state.edit} disabled={busy} online={online} device={devices.find(item => item.id === current.deviceId)} theme={theme} applicationLabel={applicationLabel} applicationReason={applicationReason} />
        <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-medium">{tr('只读检查项目')}</span><button type="button" onClick={state.plan} disabled={busy || !entitled || !online || !current.question.trim()} className={button}><Sparkles size={14} />{tr('AI 建议检查计划')}</button></div>
        <div id="ai-workspace-required-checks" tabIndex={-1}><SelectionCards items={sources.checks || []} selected={current.checks} onToggle={id => state.edit({ checks: toggleWorkspaceSelection(current.checks, id) })} disabled={busy} theme={theme} empty={loading ? tr('正在读取可用检查…') : tr('未读取到检查项目，请刷新来源。')} /></div>
        {current.plan && <div className="space-y-2 rounded-lg bg-emerald-500/5 p-3"><p className={`whitespace-pre-wrap break-words text-xs leading-5 ${theme.textMuted}`}>{current.plan.reason}</p><AiWorkspaceUsage usage={current.planUsage} theme={theme} /></div>}
        <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('可直接手选检查，无需先调用 AI。点击采集只执行固定读取，不修改设备或清空日志。')}</p>
        </div></details><p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('本次检查：{0}', { 0: current.checks.map(id => sources.checks?.find(check => check.id === id)?.label || id).join(' · ') })}</p>
      </>}
      {mode === 'analysis' && <AiWorkspaceMaterials current={current} sources={sources.sources || []} state={state} disabled={busy} theme={theme} detailsRef={materialsRef} inline={editing}>
        {current.contextRef && <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('不选择新来源时复用所选报告的冻结证据；只有主动选择的来源或补充文本会加入新预览。')}</p>}
        <div id={availableSources.size ? 'ai-workspace-required-source' : undefined} className="space-y-2"><h5 className="text-xs font-medium">{tr('选择已有证据来源')}</h5><SelectionCards items={sources.sources || []} selected={current.sourceIds} onToggle={id => state.edit({ sourceIds: toggleWorkspaceSelection(current.sourceIds, id) })} disabled={busy} theme={theme} empty={tr('暂无可用来源。可先打开日志、串口或 SSH 终端，再刷新；也可粘贴文本分析。')} /></div>
        {staleSources && <div id="ai-workspace-required-stale" className="space-y-2 rounded-lg border border-amber-500/25 p-3"><p className="text-xs text-amber-600">{tr('部分所选来源已不可用，请移除后重新采集。')}</p><button type="button" disabled={busy} onClick={() => state.edit({ sourceIds: current.sourceIds.filter(id => availableSources.has(id)) })} className={button}>{tr('移除不可用来源')}</button></div>}
        <div id={`ai-workspace-required-${evidenceTextField}`}><AiContextTextInput key={current.caseId} value={current.text} onChange={text => state.edit({ text })} disabled={busy} className={input} label={analysisHasAlternateEvidence ? tr('补充文本（可选）') : tr('补充文本')} placeholder={tr('仅粘贴本次需要分析的片段；采集后会显示脱敏预览。')} /></div>
      </AiWorkspaceMaterials>}
      {mode === 'task' ? <details className={`rounded-lg border p-3 ${theme.input}`}>
        <summary className="cursor-pointer text-xs font-medium">{tr('补充测试参数（可选）')}</summary>
        <div className="mt-3 space-y-2">
          <AiWorkspaceRequirements requirements={current.requirements} onChange={requirements => state.edit({ requirements })} disabled={busy} theme={theme} />
          <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('支持受控的点击、滑动、输入、按键、文本校验、等待、截图和性能采样。不会生成任意 Shell 或安装、删除操作。')}</p>
        </div>
      </details> : state.traceBudget ? budget : <details key={mode} data-ai-advanced-materials className={`rounded-lg border p-3 ${theme.input}`}>
        <summary className="cursor-pointer text-xs font-medium">{tr('材料选段与预算')}</summary>
        <div className="mt-3 space-y-3">
          <div data-ai-material-selection><AiWorkspaceSelection selection={current.selection} onChange={selection => state.edit({ selection })} disabled={busy} theme={theme} /></div>
          {budget}
        </div>
      </details>}
    </div>
  );

  return <section aria-label={tr('AI 工作区')} data-ai-chat={Boolean(chat)} data-dark={dark}
    className={`ai-workspace-shell min-w-0 ${theme.text}`}>
    <div className="ai-workspace-top flex flex-wrap items-center justify-between gap-2">
      {mode !== 'task' ? <div role="group" aria-label={tr('分析材料来源')} className="workbench-tabs" data-dark={dark}>
        {[['analysis', tr('使用已有材料'), Database], ['diagnose', tr('从设备采集'), Smartphone]].map(([id, label, Icon]) => (
          <button key={id} type="button" aria-pressed={mode === id} onClick={() => state.setMode(id)}>
            {Icon && <Icon aria-hidden="true" />}<span>{label}</span>
          </button>
        ))}
      </div> : <p className={`text-xs ${theme.textMuted}`}>{tr('先生成，再审阅，最后保存')}</p>}
      <div className="ai-workspace-actions">
        <SharedAiReviews theme={theme} active={active} onReport={busy ? undefined : state.loadHistory} triggerClassName="ai-workspace-tool wb-btn wb-ghost" />
        <button type="button" popoverTarget="ai-workspace-tools" aria-controls="ai-workspace-tools"
          aria-haspopup="dialog" aria-expanded={toolsOpen} className="ai-workspace-tool wb-btn wb-ghost" title={tr('历史记录')} aria-label={tr('历史记录')}>
          <History size={16} aria-hidden="true" /><span>{tr('历史记录')}</span>
        </button>
        {chat&&<button type="button" className="ai-workspace-tool wb-icon-btn wb-ghost" title={tr('搜索当前对话')+' · Ctrl+F'}
          aria-label={tr('搜索当前对话')} aria-keyshortcuts="Control+f" onClick={()=>findControl.current?.()}>
          <Search size={16} aria-hidden="true"/>
        </button>}
        <button type="button" onClick={state.refresh} disabled={loading} className="ai-workspace-tool wb-icon-btn wb-ghost" aria-label={tr('刷新来源')} title={tr('只刷新本地来源与会员状态，不调用 AI')}><RefreshCw size={15} aria-hidden="true" className={loading ? 'animate-spin' : ''} /></button>
        <span className="ai-workspace-divider" aria-hidden="true" />
        <button type="button" onClick={state.reset} disabled={busy} className="ai-workspace-new wb-btn wb-primary" title={tr('开始新问题，保留本会话已完成分析')}><MessageSquarePlus size={16} aria-hidden="true" />{tr('新建')}</button>
      </div>
    </div>
    {mode !== 'task' && !busy && <AiRecoveryStrip items={state.checkpoints} busy={busy}
      onContinue={state.resumeAnalysis} onDiscard={state.discardAnalysis} theme={theme}/>}
    {state.draftNotice && current.restoredSelection && !chat && mode === 'diagnose' && <div role="status" className={`flex flex-wrap items-center gap-2 rounded-lg border p-3 text-xs ${theme.card}`}><span className="min-w-0 flex-1">{tr('已恢复设备和检查选择；问题描述、日志及发送授权未保留，请重新采集后核对。')}</span><button type="button" onClick={state.dismissDraftNotice} className={button}>{tr('知道了')}</button></div>}
    {state.draftPersistenceError && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/25 p-3 text-xs text-amber-600"><span className="min-w-0 flex-1">{tr(state.draftPersistenceError)}</span><button type="button" onClick={state.retryDraftPersistence} className={button}>{tr('重试保存选择项')}</button></div>}
    {sourceError && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/5 px-3 py-2 text-xs text-red-500">{tr(sourceError)}</p>}
    {state.reportError && <p role="alert" className="rounded-lg border border-red-500/25 p-3 text-xs text-red-500">{state.reportError}</p>}
    {state.pendingReport && <div className={`flex flex-wrap items-center gap-3 rounded-xl border p-3 ${theme.card}`}><p className="flex-1 text-xs">{tr('有一份报告等待查看；当前输入和进行中的操作会保留。')}</p><button type="button" disabled={busy || Object.values(state.cases).some(value => value.busy)} onClick={state.acceptPendingReport} className={button}>{tr('打开待查看报告')}</button></div>}
    {((state.pendingHandoff && (state.pendingHandoff.taskTargets?.length ? mode==='task' : mode==='analysis')) || (state.pendingBasket && mode==='analysis')) && <div className={`flex flex-wrap items-center gap-3 rounded-xl border p-3 ${theme.card}`}><p className="flex-1 text-xs">{state.pendingHandoff ? tr('带入新上下文会替换当前输入；已完成报告会保留。') : tr('新材料已加入本地证据篮；应用后保留问题与报告，重新核对预览。')}</p><button type="button" disabled={Boolean(state.reportBusy) || Object.values(state.cases).some(value => value.busy)} onClick={state.pendingHandoff ? state.acceptPendingHandoff : state.refreshBasket} className={button}>{tr('带入等待中的上下文')}</button></div>}
    {!loading && !sourceError && sources.modelUnavailable && <p className="break-words text-xs text-amber-500">
      {tr('本应用选用的模型不可用，请重新选择或恢复内置 AI。')}
    </p>}
    {!entitled && !loading && !sources.modelUnavailable && <div className={`flex flex-wrap items-center gap-3 rounded-xl border p-4 ${theme.card}`}><ShieldCheck size={21} className="shrink-0 text-emerald-500" /><p className={`min-w-0 flex-1 text-xs leading-5 ${theme.textMuted}`}>{tr('AI 调用沿用本软件会员权限。请在会员中心确认激活；无需新建 AI 账号。')}</p><button type="button" onClick={() => onOpenMembership?.({ deviceId: current.deviceId, feature: tr('AI 工作区'), capability: 'ai-workspace' })} disabled={!onOpenMembership} className={button}>{tr('打开会员中心')}</button></div>}
    {current.busy && !chat && !showLive && <div role="status" className={`flex items-center gap-2 rounded-lg border p-3 ${theme.card}`}><Loader2 size={16} className="shrink-0 animate-spin text-emerald-500" /><span className={`flex-1 text-xs ${theme.textMuted}`}>{busyLabel}</span>{current.busy !== 'save' && <button type="button" onClick={state.cancel} disabled={current.busy === 'cancelling'} className={button}><Square size={12} />{tr('取消')}</button>}</div>}
    <section ref={toolsRef} id="ai-workspace-tools" popover="auto" role="dialog" aria-label={tr('历史报告与案例')}
      className={`ai-history-popover rounded-xl border ${theme.card} ${theme.text}`}
      onToggle={event => {
        const open = event.currentTarget.matches(':popover-open');
        setToolsOpen(open);
        if (open) setToolsMounted(true);
      }}>
      {toolsMounted && <AiWorkspaceTools state={state} theme={theme} active={toolsOpen}>
        <WorkspaceRules theme={theme} />
      </AiWorkspaceTools>}
    </section>
    {chat&&<>
      <AiWorkspaceChat key={view.report.preview.id+':'+(view.focusRequest||view.focusTurn||'')} state={state} view={view} active={active} theme={theme}
        editing={editing} renderOptions={renderOptions} canCollect={canCollect} modeRequest={modeRequest}
        findControl={findControl} model={sources.modelUnavailable?'':model}>
        {latestHit=><>
        {['quick','focus'].includes(view.report.coverage?.scope) && <p className={'mb-2 inline-flex flex-wrap gap-x-2 rounded-lg border border-current/15 px-2 py-1 text-xs '+theme.textMuted}>
          <span>{view.report.coverage.scope === 'quick' ? tr('快速抽样') : tr('重点抽样')}</span>
          {tr('样本 {0} / {1}',{0:view.report.coverage.included,1:view.report.coverage.total})}
        </p>}
        <AiWorkspaceReport chat searchHit={latestHit} checkAction={index=>{
          const target=state.verificationTarget(index);
          return target&&<button className={button} type="button" disabled={busy||Boolean(state.reportBusy)}
            onClick={()=>state.supplement(index)}>{tr('补证并继续分析')} · {target.deviceId}</button>;
        }} key={latestHit?latestHit.field+':'+(latestHit.occurrence??0):view.report.preview.id} preview={view.report.preview} result={view.report.result} usage={view.report.usage} cached={view.cached} theme={theme} readOnly onRegression={!busy && !state.cases.task.busy ? index => state.useContext('task', index) : undefined} checks={sources.checks} onPrepareVerification={!busy && !Object.values(state.cases).some(value => value.busy) ? state.prepareVerification : undefined} actions={<AiWorkspaceNextActions state={state} theme={theme} chat />} />
        <AiCostReceipt report={view.report} cached={view.cached}/>
        <AiKnowledgeMatches active={active} reportRef={view.reportRef} casebook={state.casebook}
          disabled={busy} onCompare={state.compareCase} theme={theme}/>
        <details className="ai-chat-tools">
          <summary>{tr('查看报告工具')}</summary>
          <div className="mt-2 space-y-2">
            <AiWorkspaceReportActions key={view.reportRef.casebookId || view.reportRef.historyId || view.reportRef.turnId} view={view} state={state} theme={theme} />
            <AiWorkspaceRelated key={view.report.id} view={view} onOpen={onOpenRelatedTask} disabled={busy} theme={theme} active={active} />
          </div>
        </details>
        <div ref={usageTargetRef} className="empty:hidden" />
        </>}
      </AiWorkspaceChat>
    </>}
    {!chat&&<section ref={preparingRef} id={`ai-workspace-panel-${mode}`} data-ai-preparing={!output || undefined}
      data-mode={mode} className="ai-workspace-grid ai-report-chat ai-compose-stage">
      <div className="ai-chat-stream ai-setup-stream" key={mode} tabIndex={0} ref={liveLog}>
        {showLive ? <div ref={liveContent} className="space-y-3"><AiWorkspaceLive active={active} stream={current.liveOutput} question={current.question} label={busyLabel} theme={theme}/>
          {(state.traceBudget || state.materialBudget?.local?.batched) && budget}</div> : <>
        {output&&<div ref={outputHeading} tabIndex={-1} className="ai-workspace-section-link focus:outline-none" />}
        {(current.draft||current.savedTask)&&<div className="ai-chat-user">
          <span className={`ai-chat-author ${theme.textMuted}`}>{tr('你')}</span>
          <div className="ai-chat-bubble"><p>{current.question}</p></div>
        </div>}
        {!view && current.result && current.preview && <AiWorkspaceReport key={current.preview.id} preview={current.preview} result={current.result} usage={current.usage} cached={current.cached} busy={current.busy} entitled={entitled} onAnalyze={state.analyze} onRetry={state.retryOriginal} theme={theme} />}
        {current.draft && <AiWorkspaceTask key={current.draft.id} draft={current.draft} editedDraft={current.draftEdits} onEditDraft={state.editDraft} busy={current.busy} onSave={memberEntitled ? state.save : undefined} usage={current.usage} theme={theme} />}
        {current.savedTask && <div role="status" className={`space-y-3 rounded-xl border border-emerald-500/30 p-4 ${theme.card}`}><p className="text-sm font-medium">{tr('测试任务已保存，尚未执行。')}</p><p className={`text-xs ${theme.textMuted}`}>{tr('可继续当前分析，或主动打开任务后核对运行。')}</p><button type="button" onClick={state.openSavedTask} disabled={busy} className={primary}>{tr('查看已保存任务')}</button></div>}
        {!taskResult && <>
        <div className="ai-chat-answer ai-setup-heading">
          <div className="ai-chat-author">
            <span className="ai-chat-emblem"><Sparkles size={16}/></span>
            <h3 id="ai-workspace-input-label">{mode==='task'?tr('测试目标'):mode==='diagnose'?tr('从设备采集'):tr('分析目标')}</h3>
          </div>
        </div>
        {renderOptions()}
        </>}
          {mode !== 'task' && current.preview && (!view || current.preparing) && <AiWorkspaceEvidence key={current.preview.id} preview={current.preview} compact busy={current.busy} entitled={entitled}
            onAnalyze={state.analyze} onRetry={materialUnavailable ? undefined : state.retryOriginal} retryRequested={Boolean(retryPreview)} retryLabel={formatFailure ? tr('用原材料重试') : undefined} hideAction={materialUnavailable} theme={theme} />}
          {materialUnavailable && <button type="button" onClick={adjustUnavailableMaterials} disabled={busy} className={primary}>{current.errorCode === 'AI_BASKET_CHANGED' ? tr('刷新材料并重新选择') : mode === 'diagnose' ? tr('重新准备设备检查') : tr('调整分析材料')}</button>}
        <div ref={usageTargetRef} className="empty:hidden" />
        </>}
      </div>
      <div className="ai-chat-footer">
          {showLive && <ChatScrollButton active={active} theme={theme} log={liveLog} content={liveContent} stream={current.liveOutput}/>}
          {current.error && <div role="alert" className="space-y-2 rounded-lg border border-red-500/25 bg-red-500/5 px-3 py-2 text-xs leading-5 text-red-500"><p>{tr(current.error)}</p>{formatFailure && <button type="button" onClick={showMaterials} className={button}>{tr('查看材料')}</button>}</div>}
        {taskResult ? <div className={`ai-chat-toolbar ai-chat-composer ${theme.card}`}>
          <span className={theme.textMuted}>{current.draft ? tr('调整目标会放弃未保存的草案。') : tr('测试任务已保存，尚未执行。')}</span>
          <button type="button" className={`ml-auto ${button}`} disabled={busy} onClick={() => {
            state.edit({ question: current.question });
            editInput();
          }}>{tr('调整测试目标')}</button>
        </div> : <div className={`ai-chat-composer ${theme.card}`}>
          <label id="ai-workspace-required-question" className="block space-y-2"><span className="sr-only">{missingFields.question[0]}</span><textarea ref={questionRef} onKeyDown={submitGoal} aria-label={missingFields.question[0]} value={current.question} onChange={event => state.edit({ question: event.target.value })} disabled={busy} maxLength={4000} rows={2} className="leading-6" placeholder={mode === 'task' ? tr('例如：等待首页出现“设置”，点击坐标 (100, 200)，截图并采集性能。请给出可核对的参数。') : tr('说明现象、复现条件和期望结果。不要填写密码、密钥或账号信息。')} /></label>
          <div className="ai-setup-bar">
            {mode !== 'task' && !showLive && <AiAnalysisMode state={state} disabled={busy || !!current.preview} theme={theme}/>}
            {!sources.modelUnavailable&&<span className={`ai-chat-model ${theme.textMuted}`} title={model}>{model}</span>}
            {showLive&&<button type="button" onClick={state.cancel} className={button}><Square size={12}/>{tr('取消')}</button>}
          {!showLive && !materialUnavailable && !(current.preview && mode !== 'task') && (!view || current.preparing) && <div className="ai-setup-primary">
            {missing.length > 0 && missing[0] !== 'question' && <p className={`flex flex-wrap items-center gap-2 text-xs leading-5 ${theme.textMuted}`}><span>{missingFields[missing[0]][1]}</span><button type="button" aria-label={`${tr('去补全')} · ${missingFields[missing[0]][0]}`} onClick={() => focusWorkspaceRequiredField(preparingRef.current, missing[0])} className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">{tr('去补全')}<ArrowUpRight size={12} /></button></p>}
            {readinessStatus && !(readinessStatus === 'busy' && current.busy) && <p role="status" className={`text-xs ${theme.textMuted}`}>{readinessMessages[readinessStatus]}</p>}
            <div className="flex flex-wrap items-center justify-between gap-3"><p className={`inline-flex items-center gap-1.5 text-[11px] ${theme.textMuted}`}><ShieldCheck size={13} />{tr('先预览再发送 · 不自动执行')}</p>
              {mode === 'task' ? <button type="button" onClick={state.generate} disabled={blocked} className={primary}><Sparkles size={15} />{tr('生成任务草案')}</button>
                : <button type="button" onClick={state.collectAndReview} disabled={!canCollect} className={primary}><Database size={15} />{mode === 'analysis' ? tr('查看并确认发送') : tr('采集并核对发送')}</button>}
            </div>
          </div>}
          </div>
        </div>}
      </div>
    </section>}
  </section>;
}
