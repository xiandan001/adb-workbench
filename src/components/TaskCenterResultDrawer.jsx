import { tr, useLocale } from '../shared/i18n';
import './TaskCenterResultDrawer.css';
import { outcomeCounts } from '../../electron/lib/rs232-task-outcomes.mjs';
import { outcomeStatus } from '../shared/taskOutcomeLabels.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Square, X, Sparkles, RotateCcw, GitCompare, ClipboardList, CircleAlert, CircleCheck, CircleX, Clock } from 'lucide-react';
import TaskRerunPanel from './TaskRerunPanel';
import TaskResultMatrix from './TaskResultMatrix';
import TaskFailureExplorer from './TaskFailureExplorer';
import TaskStressTools from './TaskStressTools';
import { isDarkTheme } from '../shared/theme';
import { getTaskStatusLabel } from '../shared/taskCenterWorkspace';
import { findFirstTaskFailure, taskMatrixStepStatus } from '../shared/taskResultMatrix.js';
import { exportTaskResult } from '../shared/taskResultDelivery.js';
import { taskTechnicalActions } from '../shared/resultActions.js';
import ResultActionsMenu from './ResultActionsMenu';
import TaskProtocolEvidence from './TaskProtocolEvidence';
import TaskLoopStatus from './TaskLoopStatus.jsx';
import TaskStressProgress from './TaskStressProgress';
import { useTaskHistoryDetail } from '../shared/useTaskHistoryDetail.js';

function ResultCounts({task, running}) {
  const counts = outcomeCounts(task);
  const metrics = [
    ['passed', tr('通过')], ['failed', tr('失败')], ['unknown', tr('未验证')],
    ['cancelled', tr('已取消')], ['notRun', tr('未执行')],
  ].filter(([key]) => key === 'passed' || key === 'failed' || (counts[key] > 0 && !(running && key === 'notRun')));
  return <dl className="run-counts">
    {metrics.map(([key,label]) => <div key={key} data-outcome={counts[key] > 0 ? key : undefined}>
      <dt>{label}</dt><dd>{counts[key]}</dd>
    </div>)}
  </dl>;
}

export default function TaskCenterResultDrawer({ task: row, savedRun = false, history = [], theme, onClose, onCancel, onOpenPath, onRerun, onProtocolDraft, onCompareParent, onOpenAnalysis, onLocateLoop }) {
  const locale = useLocale();
  const detail = useTaskHistoryDetail(row);
  const task = detail.task || row;
  const dialogRef = useRef(null);
  const rerunRef = useRef(null);
  const [rerunOpen, setRerunOpen] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffError, setHandoffError] = useState('');
  const [exporting, setExporting] = useState(false), [delivery, setDelivery] = useState(null);
  const isDark = isDarkTheme(theme);
  useEffect(() => {
    const dialog = dialogRef.current;
    const previousFocus = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      previousFocus?.focus?.();
    };
  }, []);
  useEffect(() => {
    if (!rerunOpen) return;
    rerunRef.current?.scrollIntoView({ block: 'nearest' });
    rerunRef.current?.focus({ preventScroll: true });
  }, [rerunOpen]);
  const running = task.status === 'running' || task.status === 'queued';
  const statusLabel = task.interrupted ? tr('已中断') : outcomeStatus(task)==='unverified' ? tr('未验证') : getTaskStatusLabel(task.status);
  const muted = isDark ? 'text-[#9AA0A6]' : 'text-slate-500';
  const deviceRuns = task.deviceRuns || [];
  const firstFailure = useMemo(() => running ? null : findFirstTaskFailure(task), [running, task]);
  const hasFailures = Boolean(firstFailure) || deviceRuns.some(run => run.status === 'failed' || (run.steps || []).some(step => taskMatrixStepStatus(step) === 'failed'));
  const cancelled = task.status === 'cancelled';
  const uncertain = task.interrupted || outcomeStatus(task) === 'unverified';
  const tone = uncertain || cancelled ? 'warning' : running ? 'active'
    : hasFailures || task.status === 'failed' || task.error ? 'error' : 'success';
  const StatusIcon = {warning: CircleAlert, active: Clock, error: CircleX, success: CircleCheck}[tone];
  const showError = task.error && !(cancelled && [tr('用户取消'), statusLabel].includes(tr(task.error))) &&
    !deviceRuns.some(run => run.loopFailures?.some(f => f.error === task.error));
  const protocol = Boolean(task.serialTarget || task.ipTarget || task.scriptSteps?.some(step => ['rs232Query','ipControlQuery'].includes(step.type)));
  const canRerun = !protocol && !running && !task.interrupted && hasFailures;
  const technicalActions = taskTechnicalActions(task, { onOpenPath, onOpenAnalysis, onCompareParent });
  const comparison = technicalActions.find(action => action.id === 'compare');
  async function analyzeRun(reference = { kind: 'task-run', taskId: task.id }) {
    if (handoffBusy) return;
    setHandoffBusy(true); setHandoffError('');
    try {
      const result = await window.electronAPI?.aiHandoffCreate?.({ reference });
      if (!result?.ok) throw new Error(result?.error || tr('运行结果交接失败。'));
      if (reference.kind === 'task-round') onClose();
    } catch (failure) { setHandoffError(failure.message); }
    finally { setHandoffBusy(false); }
  }
  async function exportRun() {
    if (exporting) return;
    setExporting(true); setDelivery(null);
    try {
      const result = await exportTaskResult(task.id, window.electronAPI);
      if (result?.cancelled) return;
      if (!result?.ok) throw new Error(result?.error || tr('证据包导出失败'));
      setDelivery({ path: result.path, message: tr('本次运行证据包已导出，原始文件保持不变。') });
    } catch (failure) { setDelivery({ error: failure.message }); }
    finally { setExporting(false); }
  }
  return createPortal(
    <dialog
      ref={dialogRef}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      aria-labelledby="task-result-title"
      data-dark={isDark}
      className={`run-detail ${deviceRuns.length > 1 ? 'run-detail-wide' : ''}`}
    >
      <div className="flex h-full flex-col">
        <header className="run-detail-head">
          <span className="run-detail-icon"><ClipboardList size={19}/></span>
          <div className="min-w-0 flex-1">
            <h3 id="task-result-title">{task.scriptName || tr("任务详情")}</h3>
            <div className="run-detail-meta">
              {task.startedAt && <time dateTime={task.startedAt}>{new Date(task.startedAt).toLocaleString(locale,{hour12:false})}</time>}
              <span>{task.stressSummary ? tr('按轮次') : tr('按步骤')}</span>
            </div>
          </div>
          <span className="run-detail-badge" data-tone={tone}><StatusIcon size={14}/>{statusLabel}</span>
          <button type="button" autoFocus onClick={onClose} className="wb-icon-btn wb-ghost" aria-label={tr("关闭任务详情")}><X size={18} /></button>
        </header>
        {!detail.task ? <div className="p-5 text-sm" role={detail.error ? 'alert' : 'status'}>
          {detail.loading ? tr('加载中…') : <>{tr('运行记录不存在或已移除。')} <button type="button" className="underline" onClick={detail.retry}>{tr('重试')}</button></>}
        </div> : <>
        <div className="run-detail-body">
          <section aria-label={tr('运行结果概览')} className="run-detail-summary">
            <ResultCounts task={task} running={running} />
            {task.mode === 'stress' && task.stressDurationMs > 0 && <TaskStressProgress task={task} />}
            {deviceRuns.some(run=>run.loopProgress || run.loopFailures?.length) &&
              <TaskLoopStatus task={task} onLocate={point=>onLocateLoop(task,point)}/>}
            {showError && <p role="alert" className="run-detail-error" data-tone={tone}>{tr(task.error)}</p>}
          </section>
          {rerunOpen && <div ref={rerunRef} tabIndex={-1}><TaskRerunPanel key={task.id} taskId={task.id} onStarted={onRerun} /></div>}
          {handoffError && <p role="alert" className="text-sm text-red-500">{handoffError}</p>}
          {delivery && <div role={delivery.error ? 'alert' : 'status'} className={`rounded-lg border border-current/10 p-3 text-sm ${delivery.error ? 'text-red-500' : 'text-emerald-500'}`}><p>{delivery.error || delivery.message}</p>{delivery.path && <button type="button" onClick={() => onOpenPath(delivery.path)} className="mt-2 hover:underline">{tr('打开已导出的证据包')}</button>}{delivery.error && <button type="button" disabled={exporting} onClick={exportRun} className="mt-2 hover:underline disabled:opacity-40">{tr('重试导出')}</button>}</div>}
          {task.stressSummary?.reason && task.stressSummary.reason !== task.error && <p className="text-sm text-amber-500">{task.stressSummary.reason}</p>}
          {task.targetPlatform === 'harmony' && deviceRuns.some(run => !run.comparisonIdentity?.harmonyUdid) && <p className="text-xs text-amber-500">{tr('未记录可靠鸿蒙 UDID；本连接可执行，但不能据此跨连接恢复、比较或自动复跑。')}</p>}
          {savedRun && !running && (protocol || task.mode === 'stress')
            ? <TaskFailureExplorer key={task.id} task={task} isDark={isDark} muted={muted} protocol={protocol} hasFailures={hasFailures || task.failedSteps > 0}
                onOpenPath={onOpenPath} firstFailure={firstFailure} onDraft={onProtocolDraft} onAnalyze={analyzeRun} busy={handoffBusy} />
            : <TaskResultMatrix key={task.id} task={task} isDark={isDark} muted={muted} onOpenPath={onOpenPath} firstFailure={firstFailure} />}
          {savedRun && !running && task.mode === 'stress' && <TaskStressTools record={task} history={history} theme={theme} />}
          <div className="run-detail-extras">
            {savedRun && !running && <TaskProtocolEvidence key={task.id} taskId={task.id} theme={theme} />}
            {task.analysisOrigin && <details className="rounded-lg border border-current/10 p-3 text-sm"><summary className="cursor-pointer font-medium">{tr('原分析上下文（不是已验证结论）：')}</summary><p className="mt-2 whitespace-pre-wrap break-words">{task.analysisOrigin.question}</p><p className="mt-2 whitespace-pre-wrap break-words opacity-70">{task.analysisOrigin.finding?.detail || task.analysisOrigin.summary}</p></details>}
            <details open={!firstFailure && !cancelled && (Boolean(task.error) || hasFailures)}>
              <summary className="cursor-pointer font-medium">{tr("运行日志")}</summary>
              <pre className={`mt-2 max-h-80 overflow-auto rounded-lg border border-current/10 p-3 text-xs whitespace-pre-wrap break-words ${muted}`}>{(task.logs || []).map(line => typeof line === 'string' ? line : `${line.at || ''} ${line.message || ''}`).join('\n') || tr("暂无日志")}</pre>
            </details>
          </div>
        </div>
        <footer className="run-detail-actions">
          {!running && <button type="button" disabled={exporting} onClick={exportRun} className={canRerun ? 'wb-btn' : 'wb-btn wb-primary'}><Download size={15} />{exporting ? tr('正在导出…') : tr('导出本次证据包')}</button>}
          <button type="button" disabled={handoffBusy} onClick={() => analyzeRun()} className="wb-btn"><Sparkles size={15} />{tr('分析本次运行')}</button>
          {canRerun && <button type="button" aria-expanded={rerunOpen} onClick={() => setRerunOpen(value => !value)} className="wb-btn wb-primary"><RotateCcw size={15} />{tr('仅复跑失败设备')}</button>}
          {comparison && <button type="button" disabled={exporting || handoffBusy} onClick={comparison.onSelect} className="wb-btn"><GitCompare size={15} />{comparison.label}</button>}
          <ResultActionsMenu isDark={isDark} disabled={exporting || handoffBusy} actions={technicalActions.filter(action => action !== comparison)} />
          {running && onCancel && <button type="button" onClick={() => onCancel(task.id)} className="wb-btn run-stop"><Square size={14} />{tr("取消任务")}</button>}
        </footer>
        </>}
      </div>
    </dialog>,
    document.body
  );
}
