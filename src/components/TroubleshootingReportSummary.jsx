import { useId, useRef, useState } from 'react';
import { FileText, FolderOpen, Loader2, Lock, Sparkles } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';


function LegacyEvidence({ sources, muted }) {
  if (!sources) return null;
  const labels = [
    sources.report && tr('报告正文'),
    sources.summary && tr('报告摘要'),
    sources.logs && tr('命中日志片段'),
    sources.performance && tr('性能快照'),
  ].filter(Boolean);
  if (!labels.length) return null;
  return <div className="flex flex-wrap items-center gap-1.5 text-xs">
    <span className={muted}>{tr('将使用的本机证据')}</span>
    {labels.map(label => <span key={label} className="rounded-md bg-emerald-500/10 px-2 py-1">{label}</span>)}
  </div>;
}

export function ReportSummaryAction({
  result, muted, canGenerateSummary, isVipLoading, onOpenSummaryMembership, onAiSummary, onOpenPath,
  disabled = false, onPendingChange,
}) {
  useLocale();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');
  const running = useRef(false);
  const legacy = result.legacy === true;
  const generated = result.aiSummary?.ok === true;
  const savedSeparately = Boolean(result.aiSummaryPath);
  const button = 'wb-btn';

  const generate = async () => {
    if (running.current || disabled || isVipLoading || !result.reportRef) return;
    if (!canGenerateSummary) {
      onOpenSummaryMembership?.(result);
      return;
    }
    running.current = true;
    setPending(true);
    onPendingChange?.(true);
    setFailure('');
    try {
      const response = await window.electronAPI?.troubleshootingGenerateSummary?.(result.reportRef);
      if (response?.ok && response.taskId === result.taskId) {
        onAiSummary(result.taskId, response.aiSummary, response.summaryPath);
      } else setFailure(response?.cancelled ? tr('AI 发送已取消。') : response?.error || tr('AI 总结异常'));
    } catch { setFailure(tr('AI 总结异常')); }
    finally {
      running.current = false;
      setPending(false);
      onPendingChange?.(false);
    }
  };
  const cancel = async () => {
    try { await window.electronAPI?.troubleshootingCancelSummary?.(result.taskId); }
    catch { setFailure(tr('AI 总结异常')); }
  };
  const buttonLabel = pending ? tr('正在生成 AI 总结')
    : failure ? tr('重试 AI 总结') : generated ? tr('重新生成 AI 总结') : tr('生成 AI 总结');

  return <div className="mt-4 space-y-3 border-t border-current/10 pt-3" aria-busy={pending}>
    {legacy && <LegacyEvidence sources={result.evidenceSources} muted={muted} />}
    {legacy && result.evidenceLimited && <p className="text-xs text-amber-500">
      {tr('部分证据已达到大小限制，AI 只能分析预览中保留的内容。')}
    </p>}
    {generated ? <p role="status" className={`text-sm ${muted}`}>
      {savedSeparately ? tr('AI 总结已单独保存，原报告保持不变。') : tr('AI 总结已写入报告')}
    </p> : !legacy && <p className={`text-xs ${muted}`}>{tr('报告已保存。可使用本次证据生成 AI 总结，无需重新采集。')}</p>}
    {(!generated || legacy) && <div className="flex flex-wrap gap-2">
      <button type="button" onClick={generate} disabled={pending || isVipLoading || disabled} className={button}>
        {pending ? <Loader2 size={15} aria-hidden="true" className="shrink-0 animate-spin" />
          : canGenerateSummary ? <Sparkles size={15} aria-hidden="true" className="shrink-0" />
            : <Lock size={15} aria-hidden="true" className="shrink-0" />}
        {buttonLabel}
      </button>
      {pending && <button type="button" onClick={cancel} className={button}>{tr('取消')}</button>}
      {savedSeparately && <button type="button" onClick={() => onOpenPath(result.aiSummaryPath)} className={button}>
        <FileText size={15} className="shrink-0" aria-hidden="true" />{tr('打开 AI 总结')}
      </button>}
    </div>}
    {failure && <p role="status" className="break-words text-xs text-amber-500">{failure}</p>}
  </div>;
}

export function LegacyReportSummary({
  text, muted, soft, onOpenPath, canGenerateSummary, isVipLoading, onOpenSummaryMembership,
}) {
  useLocale();
  const titleId = useId();
  const [report, setReport] = useState(null);
  const [selecting, setSelecting] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [error, setError] = useState('');
  const selectingRef = useRef(false);
  const api = window.electronAPI;
  const button = 'wb-btn wb-outline';

  const chooseReport = async () => {
    if (selectingRef.current || summarizing || !api?.troubleshootingChooseReport) return;
    selectingRef.current = true;
    setSelecting(true);
    setError('');
    try {
      const result = await api.troubleshootingChooseReport();
      if (result?.cancelled) return;
      if (result?.ok && result.report?.reportRef) setReport(result.report);
      else setError(result?.error || tr('未能读取所选报告，请重新选择。'));
    } catch { setError(tr('未能读取所选报告，请重新选择。')); }
    finally { selectingRef.current = false; setSelecting(false); }
  };
  const updateSummary = (taskId, aiSummary, aiSummaryPath) => {
    setReport(current => current?.taskId === taskId ? { ...current, aiSummary, aiSummaryPath } : current);
  };

  return <section aria-label={tr('使用已有排查报告')} className="diagnostic-import">
    <button type="button" onClick={chooseReport} disabled={selecting || summarizing || !api?.troubleshootingChooseReport}
      className={button} aria-describedby={titleId} title={tr('使用本机报告和已保存的证据，无需连接设备。发送前可核对具体内容。')}>
      {selecting ? <Loader2 size={16} aria-hidden="true" className="animate-spin" /> : <FolderOpen size={16} aria-hidden="true" />}
      {tr('选择 Markdown 报告')}
    </button>
    <span id={titleId} className="sr-only">{tr('使用本机报告和已保存的证据，无需连接设备。发送前可核对具体内容。')}</span>
    {error && <p role="alert" className="basis-full break-words text-sm text-amber-500">{error}</p>}
    {report && <div className={`min-w-0 basis-full rounded-lg border px-4 py-3 ${soft}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={`min-w-0 break-all text-sm font-medium ${text}`}>{report.filename || report.title}</p>
        {report.reportPath && <button type="button" onClick={() => onOpenPath(report.reportPath)} className={button}>
          <FileText size={15} className="shrink-0" aria-hidden="true" />{tr('打开报告')}
        </button>}
      </div>
      <ReportSummaryAction key={report.reportRef.importId || report.taskId}
        result={report} muted={muted} onOpenPath={onOpenPath}
        canGenerateSummary={canGenerateSummary} isVipLoading={isVipLoading} onOpenSummaryMembership={onOpenSummaryMembership}
        disabled={selecting} onPendingChange={setSummarizing} onAiSummary={updateSummary} />
    </div>}
  </section>;
}
