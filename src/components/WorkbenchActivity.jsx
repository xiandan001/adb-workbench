import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, CheckCircle2, CircleAlert, Loader2, Sparkles, Square, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import SidebarConnectionStatus from './SidebarConnectionStatus';
import ChoiceMenu from './ChoiceMenu.jsx';
import { WorkbenchSidebarButton } from './WorkbenchSidebar';
import { activityPresentation } from '../shared/activityPresentation.js';
import { activityRunning as running, buildActivityItems, createTaskActivityProjection, isActivityDismissed, prepareActivityItems, readActivityDismissals, recordActivityDismissals } from '../shared/activityDismissals.js';
import { subscribeTaskState } from '../shared/taskStateFeed.js';
import { connectionTarget } from '../shared/deviceDiscovery.js';

function analysisPhase(phase) {
  if (phase === 'summarizing') return tr('阶段汇总');
  if (phase === 'finalizing') return tr('最终汇总');
  if (phase === 'validating') return tr('校验中');
  return tr('AI 分析');
}

const category = item => item.activityKind || item.kind || 'legacy';
const retryKinds = new Set(['ide','mirror','logs','performance','transfer','task','reproduction']);
function retryable(item) {
  return !item.active && (item.status === 'failed' || item.status === 'cancelled') && retryKinds.has(category(item));
}

export default function WorkbenchActivity({ tasks = [], devices = [], onRetryMirror, onOpen, showToast, onNavigateConnection, theme, isDark, rail = false }) {
  const locale = useLocale();
  const colors = activityPresentation(theme, isDark);
  const [registry, setRegistry] = useState({ items: [], olderCount: 0 });
  const [external, setExternal] = useState({ tasks: [], guards: [], recordings: [] });
  const [boot] = useState(() => { try { return { preferences: readActivityDismissals(), error: '' }; } catch (failure) { return { preferences: { version: 1, entries: [] }, error: failure.message }; } });
  const [dismissals, setDismissals] = useState(boot.preferences), [resolvedItems, setResolvedItems] = useState([]);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(''), [error, setError] = useState(boot.error);
  const [view, setView] = useState('all'), [kind, selectKind] = useState(''), [limit, setLimit] = useState(60);
  const [retry, setRetry] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [connectionSummary, setConnectionSummary] = useState({ connections: 0, issues: 0 });
  const dialog = useRef(null), toast = useRef(showToast), seenRunning = useRef(new Set()), notified = useRef(new Set());
  const sourceState = useRef({ registry: { items: [] }, external: { tasks: [], guards: [], recordings: [] }, tasks }); sourceState.current.tasks = tasks;
  const occurrences = useRef(new Map()), actionLock = useRef(false), focusAfterClear = useRef(false), clearButton = useRef(null), closeButton = useRef(null), aliveRef = useRef(false);
  useEffect(() => { toast.current = showToast; }, [showToast]);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener?.('workbench:activities', show);
    return () => window.removeEventListener?.('workbench:activities', show);
  }, []);
  useEffect(() => {
    let alive = true;
    const revisions = { registry: 0, tasks: 0, guards: 0, recordings: 0 };
    const acceptRegistry = (value, initial = false) => {
      if (!alive || !Array.isArray(value?.items)) return;
      if (!initial) revisions.registry++;
      for (const item of value.items) {
        if (running(item.status)) seenRunning.current.add(item.id);
        else if (!initial && seenRunning.current.has(item.id) && !notified.current.has(item.id)) {
          notified.current.add(item.id);
          if(item.kind!=='ide'||item.status==='cancelled')toast.current?.(tr('后台活动已结束：{0}', { 0: item.title }));
        }
      }
      sourceState.current.registry = value;
      setRegistry(value);
    };
    const updateExternal = (key, rows) => { if (!alive) return; sourceState.current.external = { ...sourceState.current.external, [key]: rows }; setExternal(sourceState.current.external); };
    const projectTasks = createTaskActivityProjection();
    const acceptTasks = value => {
      const rows = projectTasks(value);
      if (rows !== sourceState.current.external.tasks) updateExternal('tasks', rows);
    };
    const acceptGuards = (value, initial = false) => { if (!initial) revisions.guards++; updateExternal('guards', [...(value?.activeGuards || []).map(item => ({ ...item, activityActive: true })), ...(value?.history || [])]); };
    const acceptRecording = (value, initial = false) => { if (!initial) revisions.recordings++; updateExternal('recordings', value?.sessions || []); };
    const api = window.electronAPI;
    void api?.workbenchActivityList?.().then(value => { if (!revisions.registry) acceptRegistry(value, true); }).catch(() => {});
    void api?.deviceGuardState?.().then(value => { if (!revisions.guards) acceptGuards(value, true); }).catch(() => {});
    void api?.recordingSessionsList?.({}).then(value => { if (!revisions.recordings) acceptRecording(value, true); }).catch(() => {});
    const offs = [api?.onWorkbenchActivity?.(acceptRegistry), subscribeTaskState(api, acceptTasks, true), api?.onDeviceGuardUpdate?.(acceptGuards), api?.onRecordingState?.(acceptRecording)];
    aliveRef.current = true;
    return () => { alive = false; aliveRef.current = false; offs.forEach(off => off?.()); };
  }, []);
  useEffect(() => {
    if (!open) { setRetry(null); return; }
    const previous = document.activeElement, element = dialog.current;
    element?.showModal();
    let timer;
    const tick = () => setNow(Date.now());
    const visibility = () => {
      clearInterval(timer);
      if (!document.hidden) { tick(); timer = setInterval(tick, 1000); }
    };
    visibility();
    document.addEventListener?.('visibilitychange', visibility);
    return () => { document.removeEventListener?.('visibilitychange', visibility); clearInterval(timer); element?.close(); previous?.focus?.(); };
  }, [open]);
  const projectedItems = useMemo(() => { void locale; return buildActivityItems({ registry, external, tasks }); }, [registry, external, tasks, locale]);
  useEffect(() => {
    let alive = true;
    void prepareActivityItems(projectedItems, occurrences.current).then(value => { if (alive) setResolvedItems(value); }).catch(failure => { if (alive) setError(failure.message); });
    return () => { alive = false; };
  }, [projectedItems]);
  const items = useMemo(() => {
    const visible = new Map(resolvedItems.filter(item => !isActivityDismissed(item, dismissals)).map(item => [item.identity, item]));
    for (const item of projectedItems) if (item.active) visible.set(item.identity, { ...item, key: visible.get(item.identity)?.key || `active:${item.identity}` });
    return [...visible.values()].sort((a, b) => Number(b.active) - Number(a.active) || b.through - a.through);
  }, [resolvedItems, projectedItems, dismissals]);
  const categories = { ide:tr('编译'), mirror:tr('投屏'), logs:tr('日志'), performance:tr('性能'), transfer:tr('文件传输'),
    ai:tr('AI 分析'), task:tr('测试任务'), reproduction:tr('复现采证'), recording:tr('录屏'), guard:tr('设备守护'),
    inspection:tr('设备巡检'), export:tr('导出'), legacy:tr('其他') };
  const filtered = items.filter(item => (!kind || category(item) === kind) &&
    (view === 'all' || (view === 'running' ? item.active : view === 'failed' ? item.status === 'failed' : !item.active)));
  const endedItems = filtered.filter(item => !item.active);
  const active = projectedItems.filter(item => item.active).length, failed = items.filter(item => item.status === 'failed').length;
  useEffect(() => {
    if (!open || !focusAfterClear.current) return;
    const frame = requestAnimationFrame(() => {
      if (!aliveRef.current || !dialog.current?.open || !focusAfterClear.current) return;
      focusAfterClear.current = false;
      if (!dialog.current.contains(document.activeElement) || document.activeElement?.disabled) (clearButton.current?.disabled ? closeButton.current : clearButton.current)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [dismissals, open]);
  const labels = { running: tr('进行中'), queued: tr('排队中'), starting: tr('正在准备'), recording: tr('录制中'), stopping: tr('正在停止'), saving: tr('保存中'),
    cancelling: tr('正在取消'), completed: tr('已完成'), failed: tr('需要处理'), cancelled: tr('已取消') };
  const act = async id => {
    if (actionLock.current) return; actionLock.current = true; setBusy(id); setError('');
    try {
      const response = await window.electronAPI.workbenchActivityCancel({ id });
      if (!response?.ok) throw new Error(response?.error || tr('后台活动操作未完成。'));
    } catch (failure) { if (aliveRef.current) setError(failure.message); } finally { actionLock.current = false; if (aliveRef.current) setBusy(''); }
  };
  const clearRecords = targets => {
    if (actionLock.current) return; actionLock.current = true; setError('');
    try {
      const activeIds = new Set(buildActivityItems(sourceState.current).filter(item => item.active).map(item => item.identity));
      const snapshot = targets.filter(item => !item.active && !activeIds.has(item.identity));
      if (!snapshot.length) return;
      const next = recordActivityDismissals(snapshot); focusAfterClear.current = true; setDismissals(next);
    } catch (failure) { setError(failure.message); } finally { actionLock.current = false; }
  };
  const activityLabel = tr('后台活动');
  const activitySummary = `${tr('进行中 {0} · 待处理 {1}', { 0: active, 1: failed })} · ${tr('连接 {0}', { 0: connectionSummary.connections })}`;
  const activityCount = active + failed;
  const icon = <Activity size={16} aria-hidden="true" className={`shrink-0 ${active ? 'text-[var(--sidebar-accent)]' : 'text-[var(--sidebar-muted)]'}`} />;
  const analysis = registry.items.find(item => item.kind === 'ai' && item.status === 'running'
    && item.target?.page === 'ai-workspace' && item.target.id && item.batchProgress);
  const batch = analysis?.batchProgress;
  const openItem = item => {
    const { page, id, deviceId, turnId } = item.target;
    if (turnId) onOpen?.(page, item.deviceId || deviceId, id, turnId);
    else onOpen?.(page, item.deviceId || deviceId, id);
    setOpen(false);
  };
  const retryDevice = item => devices.find(device => device.id === item.deviceId && device.status === 'device' &&
    Number.isSafeInteger(item.target.generation) && device.generation === item.target.generation);
  const requestRetry = async item => {
    if (!retryable(item) || actionLock.current) return;
    if (category(item) === 'ide') {
      onOpen?.('ide', item.deviceId, item.target.id, 'retry');
      setOpen(false);
      return;
    }
    if (['mirror','logs','performance'].includes(item.kind)) {
      if (!retryDevice(item)) { setError(tr('设备连接已变化，请重新核对目标后重试。')); return; }
      if (item.kind !== 'logs') { setError(''); setRetry({id:item.id}); return; }
      // Only the log window can confirm replacement of its unsaved document.
      const {deviceId} = item, {buffers} = item.target;
      try {
        const response = await window.electronAPI.logAnalyzerOpen({deviceId,
          ...(buffers?.length && {worksetLogs:{deviceId, buffers, filter:{}}})});
        if (response?.ok === false) throw Error(response.error);
        setOpen(false);
      } catch (failure) { setError(failure.message); }
      return;
    }
    if (category(item) !== 'transfer') {
      openItem(item);
      return;
    }
    actionLock.current = true; setBusy(item.id); setError('');
    try {
      const snapshot = await window.electronAPI.sshSnapshot();
      const transfer = snapshot?.transfers?.find(row => row.id === item.target.id);
      if (!snapshot?.success || !transfer?.canClear || !['conflict','failed','cancelled'].includes(transfer.status))
        throw Error(snapshot?.error || tr('当前传输不能重试'));
      const session = snapshot.sessions.find(row => row.id === transfer.sessionId && row.status === 'connected');
      if (!session) throw Error(tr('SSH 会话尚未连接或已断开'));
      if (dialog.current?.open) setRetry({ id:item.id, host:session.host, source:transfer.source, target:transfer.target });
    } catch (failure) { if (aliveRef.current) setError(failure.message); }
    finally { actionLock.current = false; if (aliveRef.current) setBusy(''); }
  };
  const confirmRetry = async item => {
    if (actionLock.current || retry?.id !== item.id) return;
    actionLock.current = true; setBusy(item.id); setError('');
    try {
      if (item.kind === 'transfer') {
        const result = await window.electronAPI.sshRetryTransfer({ transferId:item.target.id });
        if (!result?.success) throw Error(result?.error || tr('当前传输不能重试'));
        if (result.cancelled) return;
      } else {
        const device = retryDevice(item);
        if (!device) throw Error(tr('设备连接已变化，请重新核对目标后重试。'));
        const binding = connectionTarget(device);
        if (item.kind === 'mirror') await onRetryMirror(device.id, { binding });
        else {
          const {intervalMs, includeProcesses} = item.target;
          const result = await window.electronAPI.perfStart({deviceId:device.id,binding,intervalMs,includeProcesses});
          if (!result?.ok) throw Error(result?.error || tr('性能采样失败'));
        }
      }
      if (aliveRef.current) setView('all');
    } catch (failure) { if (aliveRef.current) setError(failure.message); }
    finally { actionLock.current = false; if (aliveRef.current) { setRetry(null); setBusy(''); } }
  };
  return <div className="min-w-0">
    {batch && <WorkbenchSidebarButton data-ai-activity-return={analysis.target.id} showHint
      label={`${tr('返回 AI 分析')} · ${analysis.stage}`} onClick={() => openItem(analysis)}
      className={`mb-1 flex w-full min-w-0 flex-col gap-1.5 rounded-lg bg-[var(--sidebar-hover)] py-2 text-xs hover:bg-[var(--sidebar-selection,#ffffff1a)] focus-visible:outline focus-visible:outline-[var(--sidebar-accent)] ${rail ? 'px-1' : 'px-3'}`}>
      <span className={`flex min-w-0 items-center ${rail ? 'flex-col gap-1' : 'gap-1.5'}`}>
        <Sparkles size={15} aria-hidden="true" className="shrink-0 text-[var(--sidebar-accent)]" />
        {!rail && <span className="min-w-0 flex-1 truncate text-left font-medium">{analysisPhase(batch.phase)}</span>}
        <span className={`truncate tabular-nums text-[var(--sidebar-accent)] ${rail ? 'max-w-full text-[10px]' : 'text-[11px]'}`}>
          {rail ? `${batch.currentBatch}/${batch.totalBatches}` : tr('{0}/{1} 批', { 0: batch.currentBatch, 1: batch.totalBatches })}
        </span>
      </span>
      <span className="wb-meter" aria-hidden="true">
        <span style={{ transform: `scaleX(${batch.completedBatches / batch.totalBatches})` }} />
      </span>
    </WorkbenchSidebarButton>}
    <WorkbenchSidebarButton label={`${activityLabel} · ${activitySummary}`} showHint={rail} onClick={() => setOpen(true)}
      className={`group flex w-full min-h-[3.375rem] items-center rounded-lg text-left text-xs ${rail ? 'justify-center' : 'gap-2 bg-[var(--sidebar-hover)] px-3 py-2.5 hover:bg-[var(--sidebar-selection,#ffffff1a)]'}`}>
      {rail ? <span data-rail-activity-icon="" aria-hidden="true"
        className="relative grid size-8 shrink-0 place-items-center rounded-lg group-hover:bg-white/10 group-focus-visible:bg-white/10">
        {icon}
        {activityCount > 0 && <span className={`absolute -end-0.5 -top-0.5 rounded-full px-1 text-[9px] ${failed ? 'bg-amber-900 text-amber-100' : 'bg-emerald-900 text-emerald-100'}`}>
          {activityCount > 99 ? '99+' : activityCount}</span>}
      </span> : icon}
      {!rail && <span className="min-w-0 flex-1">
        <span className="block truncate">{activityLabel}</span>
        <span className={`mt-0.5 block truncate text-[10px] ${failed ? (isDark ? 'text-amber-400' : 'text-amber-800') : 'text-[var(--sidebar-muted)]'}`}>{activitySummary}</span>
      </span>}
    </WorkbenchSidebarButton>
    <dialog ref={dialog} style={open ? { display: 'flex', flexDirection: 'column' } : undefined} onCancel={event => { event.preventDefault(); setOpen(false); }} className={`fixed m-auto max-h-[80vh] w-[min(34rem,calc(100vw-2rem))] rounded-2xl border p-0 shadow-2xl backdrop:bg-black/50 ${colors.panel} ${colors.text}`} aria-label={tr('后台活动')}>
      <header className={`flex flex-wrap items-center gap-2 border-b p-4 ${colors.border}`}><h3 className="mr-auto font-semibold">{tr('统一任务中心')}</h3><button ref={clearButton} type="button" disabled={!endedItems.length || Boolean(busy)} onClick={() => clearRecords(endedItems)} title={tr('只移除列表记录，不取消任务、不删除产物。')} className={`rounded-lg px-2.5 py-2 text-xs disabled:opacity-40 ${colors.muted} ${colors.hover}`}>{tr('清除已结束记录')}</button><button ref={closeButton} type="button" autoFocus aria-label={tr('关闭')} onClick={() => setOpen(false)} className={`rounded-lg p-2 ${colors.hover}`}><X size={18} /></button></header>
      {error && <p role="alert" className="max-h-24 shrink-0 overflow-y-auto border-b border-red-500/20 bg-red-500/5 px-4 py-3 text-xs text-red-500">{tr(error)}</p>}
      <div className={`flex shrink-0 flex-wrap items-center gap-1 border-b px-4 py-2 text-xs ${colors.border}`}>
        {[['all',tr('全部')],['running',tr('进行中')],['failed',tr('需要处理')],['history',tr('历史记录')]].map(([key,label])=>
          <button type="button" key={key} aria-pressed={view===key}
            className={`rounded-lg px-2.5 py-2 ${view===key?'bg-emerald-500/15 font-semibold':colors.hover}`}
            onClick={()=>{setView(key);setLimit(60);setRetry(null);}}>{label}</button>)}
        <ChoiceMenu aria-label={tr('任务类型')} className="ml-auto max-w-40"
          value={kind} onChange={event=>{selectKind(event.target.value);setLimit(60);setRetry(null);}}>
          <option value="">{tr('全部类型')}</option>
          {Object.entries(categories).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </ChoiceMenu>
      </div>
      <div className="min-h-0 max-h-[60vh] flex-1 space-y-2 overflow-auto p-4">
        <h4 className={`text-xs font-medium ${colors.heading}`}>{tr('连接状态')}</h4>
        <SidebarConnectionStatus isDark={colors.dark} onSummary={setConnectionSummary} onNavigate={page => { setOpen(false); onNavigateConnection?.(page); }} />
        {!connectionSummary.hasRows && <p className={`py-2 text-xs ${colors.muted}`}>{tr('当前没有活动连接。')}</p>}
        <h4 className={`pt-3 text-xs font-medium ${colors.heading}`}>{tr('任务与采集')}</h4>
        {!filtered.length && <p className={`py-8 text-center text-sm ${colors.muted}`}>{tr('当前没有后台活动。')}</p>}
        {filtered.slice(0, limit).map(item => <div key={item.key} data-activity-id={item.id} className={`rounded-xl border p-3 ${colors.border}`}>
          <div className="flex items-start gap-3">{item.active ? <Loader2 size={17} className="mt-1 shrink-0 animate-spin text-emerald-400" /> : item.status === 'failed' ? <CircleAlert size={17} className="mt-1 shrink-0 text-amber-400" /> : <CheckCircle2 size={17} className="mt-1 shrink-0 text-slate-400" />}
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => openItem(item)}>
              <span className="block break-words text-sm font-medium">{item.title}</span>
              <span className={`mt-1 block text-xs ${colors.muted}`}>{labels[item.status] || tr('状态未知')}{item.deviceId ? ` · ${item.deviceId}` : ''}</span>
              {!item.active && !!item.through && <span className={`mt-1 block text-xs ${colors.muted}`}>{new Date(item.through).toLocaleString(locale)}</span>}
              {item.active && item.batchProgress && <span className={`mt-2 block text-xs ${colors.muted}`}>{item.stage} · {tr('返回 AI 分析')}</span>}
            </button>
            {item.canCancel && <button type="button" disabled={Boolean(busy) || item.status === 'cancelling'} onClick={() => act(item.id)} aria-label={tr('取消活动')} className={`rounded p-2 text-amber-500 disabled:opacity-40 ${colors.hover}`}><Square size={14} /></button>}
            {retryable(item) && <button type="button" disabled={Boolean(busy)} onClick={()=>requestRetry(item)}
              className={`rounded px-2 py-1.5 text-xs disabled:opacity-40 ${colors.hover}`}>{category(item)==='transfer'?tr('重试传输'):category(item)==='ide'&&item.deviceId?tr('仅编译'):tr('前往重试')}</button>}
            {!item.active && <button type="button" disabled={Boolean(busy)} onClick={() => clearRecords([item])} aria-label={tr('移除活动记录')} title={tr('只移除列表记录，不取消任务、不删除产物。')} className={`rounded p-2 ${colors.muted} ${colors.hover}`}><X size={14} /></button>}
          </div>
          {(item.detail || (item.stage && !item.batchProgress && !item.target.turnId)) && <p className={`mt-2 whitespace-pre-wrap break-words text-xs ${colors.muted}`}>{item.detail || item.stage}</p>}
          {item.active && item.startedAt > 0 && <p className={`mt-2 text-xs ${colors.muted}`}>{tr('已运行 {0} 秒', { 0: Math.max(0, Math.floor((now - item.startedAt) / 1000)) })}</p>}
          {Number.isFinite(item.progress) && <progress className="wb-meter mt-2" aria-label={item.title} value={item.progress} max={100} />}
          {retry?.id===item.id&&<div className="mt-2 space-y-2 break-all rounded-lg bg-amber-500/10 p-3 text-xs">
            <strong>{tr('重新确认后重试')} · {retry.host||item.deviceId}</strong>
            {retry.host&&<p className="max-h-24 overflow-auto whitespace-pre-wrap">{retry.source} → {retry.target}</p>}
            {item.target.intervalMs&&<p>{tr('性能采样')} · {item.target.intervalMs} ms</p>}
            <button type="button" disabled={Boolean(busy)} onClick={()=>setRetry(null)} className={`rounded p-2 ${colors.hover}`}>{tr('取消')}</button>
            <button type="button" disabled={Boolean(busy)} onClick={()=>confirmRetry(item)} className="rounded bg-emerald-500/15 p-2">{tr('确认重试')}</button>
          </div>}
        </div>)}
        {filtered.length > limit && <button type="button" className={`w-full rounded p-2 text-xs ${colors.hover}`} onClick={()=>setLimit(limit+60)}>{tr('加载更多')}</button>}
        {view==='history'&&registry.olderCount>0&&<p className={`text-xs ${colors.muted}`}>{tr('这里只展示近期活动，较早的结果请在对应页面查看。')}</p>}
      </div>
    </dialog>
  </div>;
}
