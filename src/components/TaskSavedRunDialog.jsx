import { useEffect, useMemo, useRef, useState } from 'react';
import { Play, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { isDarkTheme } from '../shared/theme';
import { taskPlatformMismatch, adaptPristineBuiltin } from '../shared/taskPlatform';
import { isSerialOnlyTask } from '../shared/taskQuickRun.js';
import { trapAppMessageFocus } from '../shared/appMessageDialog';
import TaskRunPreflight from './TaskRunPreflight.jsx';
import TaskRs232WriteReview from './TaskRs232WriteReview.jsx';
import TaskSerialConnection from './TaskSerialConnection.jsx';
import TaskStationSelector from './TaskStationSelector.jsx';
import { listProtocolCommands } from '../shared/rs232Protocol.js';

const protocolCommands = new Map(listProtocolCommands().map(command => [command.id, command]));

function stressLoopSummary(loop) {
  const rounds = Number(loop?.count ?? loop?.times ?? 1), duration = Number(loop?.durationMs ?? 0), interval = loop?.intervalMs ?? 1000;
  if (duration > 0) {
    return rounds > 0 ? tr('最多 {0} 轮 · 最长 {1} ms · 间隔 {2} ms', { 0: rounds, 1: duration, 2: interval })
      : tr('按时长运行：{0} ms · 间隔 {1} ms', { 0: duration, 1: interval });
  }
  return tr('运行 {0} 轮 · 间隔 {1} ms', { 0: rounds || 1, 1: interval });
}

function useRunPreflight(script, targets, needsSerial, stationId, stationSerialConfirmation) {
  const [revision, setRevision] = useState(0), [loaded, setLoaded] = useState(null);
  const key = useMemo(() => ({ script, targets, revision, stationId, stationSerialConfirmation }), [script, targets, revision, stationId, stationSerialConfirmation]);
  useEffect(() => {
    let current = true;
    const api = window.electronAPI;
    (async () => {
      try {
        const serial = needsSerial ? (await api?.taskRs232Connection?.())?.connection : null;
        if (!current) return;
        const response = await api?.taskPreflight?.({ script, deviceIds: targets, serialSessionId: serial?.sessionId || '',
          ...(stationId ? { stationId, stationSerialConfirmation } : {}) });
        if (!current) return;
        if (!response?.ok || !response.preflight) throw new Error(response?.error || tr('运行前检查未完成，请重新检查。'));
        setLoaded({ key, result: response.preflight, serial });
      } catch (failure) {
        if (current) setLoaded({ key, error: failure.message || tr('运行前检查未完成，请重新检查。') });
      }
    })();
    return () => { current = false; };
  }, [key, needsSerial, script, targets, stationId, stationSerialConfirmation]);
  return { check: loaded?.key === key ? loaded : { pending: true }, recheck: () => setRevision(value => value + 1) };
}

export default function TaskSavedRunDialog({ request, devices, busy, error, theme, onTargetsChange, onConfirm, onCancel, onFix, onRecheck }) {
  const locale = useLocale();
  const dialog = useRef(null);
  const scrollArea = useRef(null), resumeTop = useRef(request.returnView?.scrollTop || 0);
  useEffect(() => {
    const node = dialog.current, previous = document.activeElement;
    node.showModal();
    return () => { node.close(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  const dark = isDarkTheme(theme), source = request.script;
  const targets = request.deviceIds;
  const script = useMemo(() => targets.length && targets.every(id => id.startsWith('hdc:')) ? adaptPristineBuiltin(source, targets[0]) || source : source, [source, targets]);
  const needsSerial = script.steps?.some(step => step.type === 'rs232Query');
  const serialOnly = isSerialOnlyTask(script);
  const [stationId, setStationId] = useState(request.returnView?.stationId || ''), [stationSerialConfirmation, setStationSerialConfirmation] = useState('');
  const [stationData, setStationData] = useState({ items: [], loading: true, error: '' });
  const [stationRefresh, setStationRefresh] = useState(0);
  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const result = await window.electronAPI?.testStationsList?.();
        if (result?.ok === false) throw new Error(result.error);
        if (current) setStationData({ items: result?.items || [], loading: false, error: '' });
      } catch (failure) {
        if (current) setStationData({ items: [], loading: false, error: failure.message || tr('测试工位已变更，请刷新后重试。') });
      }
    };
    void load();
    return () => { current = false; };
  }, [stationRefresh]);
  const { check, recheck } = useRunPreflight(script, targets, needsSerial, stationId, stationSerialConfirmation);
  useEffect(() => {
    if (resumeTop.current > 0 && !stationData.loading && !check.pending && scrollArea.current) {
      scrollArea.current.scrollTop = resumeTop.current;
      resumeTop.current = 0;
    }
  }, [check.pending, stationData.loading]);
  const [serialChanging, setSerialChanging] = useState(false);
  const controlsLocked = busy || serialChanging;
  const rows = [...devices, ...targets.filter(id => !devices.some(item => item.id === id)).map(id => ({ id, status: 'offline' }))];
  const offline = !serialOnly && targets.some(id => !devices.some(item => item.id === id && item.status === 'device'));
  const mismatch = !serialOnly && taskPlatformMismatch(script, targets);
  const reviewed = check.result?.ok && /^[a-f0-9]{64}$/i.test(check.result.fingerprint || '');
  const runtimeCommands = check.result?.rs232Commands || [];
  const writeCommands = runtimeCommands.filter(command => command.requiresConfirmation);
  const reviewId = check.result?.rs232ReviewId || '';
  const [approval, setApproval] = useState(null);
  const confirmed = reviewId && approval?.id === reviewId ? approval.steps : [];
  const setConfirmation = (stepId, checked) => setApproval(previous => {
    const current = previous?.id === reviewId ? previous.steps : [];
    return { id: reviewId, steps: checked ? [...new Set([...current, stepId])] : current.filter(id => id !== stepId) };
  });
  const unconfirmed = writeCommands.length > 0 && (!reviewId || writeCommands.some(command => !confirmed.includes(command.stepId)));
  const disabled = controlsLocked || (!serialOnly && !targets.length) || offline || mismatch || !script.steps?.length || !reviewed || unconfirmed || Boolean(request.preflightChanged);
  const commandName = command => protocolCommands.get(command.commandId)?.labels?.[locale] || command.title || command.commandId;
  const retry = () => { recheck(); onRecheck?.(); };
  const retryAll = () => { setStationRefresh(value => value + 1); retry(); };
  const openRepair = issue => onFix?.(issue, { stationId, scrollTop: scrollArea.current?.scrollTop || 0 });
  const fix = issue => {
    const selector = { station: '[data-task-station]', serial: '[data-task-serial-connection]' }[issue.section];
    if (!selector) { openRepair(issue); return; }
    const target = dialog.current?.querySelector(selector);
    target?.scrollIntoView({ block: 'nearest' });
    target?.focus({ preventScroll: true });
  };
  return <dialog ref={dialog} aria-labelledby="saved-task-run-title" onKeyDown={trapAppMessageFocus}
    onCancel={event => { event.preventDefault(); if (!controlsLocked) onCancel(); }}
    className={`m-auto max-h-[90vh] w-[min(44rem,calc(100vw-2rem))] rounded-2xl border p-0 shadow-2xl backdrop:bg-black/55 ${dark ? 'bg-[#202124] border-[#3E4145] text-[#E8EAED]' : 'bg-white border-slate-200 text-slate-800'}`}>
    <header className="flex items-center justify-between gap-3 border-b border-current/10 px-5 py-4">
      <div className="min-w-0"><h3 id="saved-task-run-title" className="font-semibold">{request.kind ? tr('运行前检查') : tr('运行已保存测试')}</h3><p className="mt-1 break-words text-sm">{script.name}</p></div>
      <button type="button" autoFocus disabled={controlsLocked} onClick={onCancel} aria-label={tr('关闭')} className="rounded-lg p-2 hover:bg-slate-500/10 disabled:opacity-40"><X size={18} /></button>
    </header>
    <div ref={scrollArea} className="max-h-[65vh] space-y-4 overflow-y-auto p-5">
      <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('核对目标和已保存参数后运行；当前编辑草稿保持不变。')}</p>
      {(stationId || stationData.items.length > 0 || stationData.error) && <TaskStationSelector items={stationData.items} value={stationId} theme={theme}
        disabled={controlsLocked} loading={stationData.loading} error={stationData.error} review={check.result} deviceIds={targets} serial={check.serial}
        requiresDevice={!serialOnly} requiresSerial={needsSerial} canUseStationDevice={request.kind !== 'recording'}
        onUseStationDevice={deviceId => onTargetsChange([deviceId], { fromStation: true })}
        onSelect={value => { setStationSerialConfirmation(''); setStationId(value); onRecheck?.(); }}
        confirmSerial={Boolean(check.result?.issues?.some(issue => issue.code === 'TASK_STATION_SERIAL_CONFIRM') || stationSerialConfirmation)}
        serialConfirmed={Boolean(check.serial?.sessionId && stationSerialConfirmation === check.serial.sessionId)}
        onConfirmSerial={value => { setStationSerialConfirmation(value ? check.serial?.sessionId || '' : ''); onRecheck?.(); }} />}
      {!serialOnly && <fieldset disabled={controlsLocked || request.kind === 'recording'} className="space-y-2"><legend className="mb-2 text-sm font-medium">{tr('目标设备')}</legend>
        {!rows.length && <p className={`text-xs ${theme.textMuted}`}>{tr('请至少选择一台在线设备')}</p>}
        {rows.map(device => <label key={device.id} className="flex items-start gap-2 break-words text-xs"><input type="checkbox" checked={targets.includes(device.id)} disabled={busy || device.status !== 'device' && !targets.includes(device.id)} onChange={event => onTargetsChange(event.target.checked ? [...targets, device.id] : targets.filter(id => id !== device.id))} className="mt-0.5 accent-emerald-500" /><span>{device.model || device.id} · {device.id}{device.status !== 'device' ? ` · ${tr('已离线')}` : ''}</span></label>)}
      </fieldset>}
      {mismatch && <p role="alert" className="text-xs text-amber-500">{tr('任务平台与设备不一致，请为当前设备新建任务；旧脚本不会自动转换。')}</p>}
      {needsSerial && <TaskSerialConnection theme={theme} disabled={busy} onConnectionChange={retry} onBusyChange={setSerialChanging}
        stationSerial={stationData.items.find(item => item.id === stationId)?.serial}
        onOpenSerial={onFix ? () => openRepair({ section: 'serial' }) : undefined} />}
      <TaskRunPreflight check={request.preflightChanged && request.latestPreflight ? { result: request.latestPreflight } : check} serial={check.serial} theme={theme} busy={controlsLocked} onRetry={retryAll} onFix={fix} />
      {(script.mode === 'stress' || script.type === 'stress') && <p className={`text-xs ${theme.textMuted}`}>{stressLoopSummary(script.loop || script.stress)}</p>}
      {check.result?.ipTarget && <section className={`space-y-1 rounded-xl border p-3 text-xs ${theme.input}`}><strong>{tr('IP Control 只读查询')}</strong>
        <p>{[check.result.ipTarget.mode, `${check.result.ipTarget.host}:${check.result.ipTarget.port}`, check.result.ipTarget.peerHost && `→ ${check.result.ipTarget.peerHost}:${check.result.ipTarget.peerPort}`,
          check.result.ipTarget.mode === 'udp' && tr('本地端口') + ': ' + check.result.ipTarget.localPort].filter(Boolean).join(' · ')}</p>
        <ol className="max-h-32 list-decimal overflow-y-auto pl-5">{check.result.ipCommands.map(c => <li key={c.stepId}>{commandName(c)} · <code>{c.hex}</code> {c.attempts === null
          ? tr('按本次压测时长发送') : `× ${c.attempts}`}</li>)}</ol>
        <p>{tr('仅使用已连接的 IP Control 对端，不自动连接或重发。')}</p></section>}
      {needsSerial && <section className={`space-y-1 rounded-xl border p-3 text-xs ${theme.input}`}>
        <p className="font-semibold">{tr('本次 RS232 命令顺序')}</p>
        {(script.mode === 'stress' || script.type === 'stress') && runtimeCommands.some(row => row.transition && !row.singleOnly) && <p className={`leading-5 ${theme.textMuted}`}>
          {tr('电源状态变化时可在步骤间加入等待。若原串口断开或回包超时，压测停止，不自动重连或重发。')}
        </p>}
        <ol className="max-h-28 list-decimal overflow-y-auto pl-5">{script.steps.filter(step => step.type === 'rs232Query').map((step, index) => {
          const command = protocolCommands.get(step.rs232CommandId);
          const row = runtimeCommands.find(item => item.stepId === step.id);
          return <li key={index}>{row?.receiveOnly && <span>{tr('等待设备上报')} · </span>}{command?.labels?.[locale] || command?.name || step.rs232Command?.name || step.rs232CommandId}
            {row?.finalCheck === false && <span className={theme.textMuted}> · {tr('仅观察，不判定通过')}</span>}</li>;
        })}</ol>
      </section>}
      <TaskRs232WriteReview commands={writeCommands} confirmed={confirmed} onChange={setConfirmation} disabled={controlsLocked || !reviewId || Boolean(request.preflightChanged)} theme={theme} commandName={commandName} definitions={protocolCommands} />
      <details className={`rounded-xl border p-3 ${theme.input}`}><summary className="cursor-pointer text-sm font-medium">{tr('查看完整原脚本参数（仅本机）')}</summary><p className={`mt-2 text-xs leading-5 ${theme.textMuted}`}>{tr('这里显示即将执行的完整参数，可能包含手工输入的敏感内容；不会作为 AI 证据或包含在导出的证据包中。')}</p><pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(script, null, 2)}</pre></details>
      {error && <p role="alert" className="break-words text-xs text-red-500">{tr(error)}</p>}
    </div>
    <footer className="flex flex-wrap justify-end gap-2 border-t border-current/10 p-4">
      {writeCommands.length > 0 && <span className={`mr-auto self-center text-xs ${theme.textMuted}`} role="status">{tr('待确认写入：{0} / {1}', { 0: writeCommands.filter(row => !confirmed.includes(row.stepId)).length, 1: writeCommands.length })}</span>}
      <button type="button" disabled={controlsLocked} onClick={onCancel} className={`rounded-lg px-4 py-2 text-sm disabled:opacity-40 ${theme.button.secondary}`}>{tr('取消')}</button>
      <button type="button" disabled={disabled} onClick={() => { if (!disabled) onConfirm({ fingerprint: check.result.fingerprint, serialSessionId: check.serial?.sessionId || '',
        ...(stationId ? { stationId, stationSerialConfirmation } : {}),
        ...(reviewId ? { rs232ReviewId: reviewId, confirmedRs232StepIds: confirmed } : {}) }); }} className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm disabled:opacity-40 ${theme.button.primary}`}><Play size={15} />{busy ? tr('正在准备') : tr('确认目标并运行')}</button>
    </footer>
  </dialog>;
}
