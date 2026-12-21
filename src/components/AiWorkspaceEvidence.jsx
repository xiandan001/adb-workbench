import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, FileSearch, LockKeyhole, RefreshCw, Send } from 'lucide-react';
import { formatNumber, tr, useLocale } from '../shared/i18n';
import { workspaceMaterialInfo, workspacePreviewFresh } from './AiWorkspaceState';
import AiWorkspaceEvidenceLines, { AiWorkspaceEvents } from './AiWorkspaceEvidenceLines';
import { AiWorkspaceContext } from './AiWorkspaceControls';
import AiWorkspaceHandoff from './AiWorkspaceHandoff';

function batchedEvidenceBytes(entries) {
  if (!entries.some(entry => entry.provenance?.origin === 'workspace-batches')) return null;
  const encoder = new TextEncoder();
  return entries.reduce((sum, entry) => sum + (workspaceMaterialInfo(entry)?.bytes ?? encoder.encode(entry.text || '').length), 0);
}

export function AiWorkspaceUsage({ usage, cached, theme }) {
  useLocale();
  if (cached) return <p className={`text-xs ${theme.textMuted}`}>{tr('已复用本会话的相同分析，未再次调用 AI。')}</p>;
  if (!usage) return <p className={`text-xs ${theme.textMuted}`}>{tr('本次用量：服务未返回用量数据。')}</p>;
  return <p className={`text-xs ${theme.textMuted}`}>{tr('本次用量：输入 {0} · 输出 {1} · 合计 {2} tokens', {
    0: Number.isFinite(usage.inputTokens) ? formatNumber(usage.inputTokens) : '—',
    1: Number.isFinite(usage.outputTokens) ? formatNumber(usage.outputTokens) : '—',
    2: Number.isFinite(usage.totalTokens) ? formatNumber(usage.totalTokens) : '—',
  })}</p>;
}

export default function AiWorkspaceEvidence({ preview, busy, entitled, onAnalyze, onRetry, retryRequested = false, retryLabel, compact = false, hideAction = false, theme, readOnly = false, highlight, onCitation }) {
  useLocale();
  const [expiredId, setExpiredId] = useState('');
  const bytes = useMemo(() => batchedEvidenceBytes(preview.entries), [preview.entries]);
  const count = formatNumber(preview.entries.length);
  const summary = bytes >= 1024 ** 2
    ? tr('{0} 份证据 · {1} MiB', { 0: count, 1: formatNumber(bytes / 1024 ** 2, { maximumFractionDigits: 2 }) })
    : tr('{0} 份证据 · {1} KiB', { 0: count, 1: formatNumber((bytes ?? preview.bytes ?? 0) / 1024, { maximumFractionDigits: 1 }) });
  useEffect(() => {
    const expiresAt = typeof preview.expiresAt === 'string' ? Date.parse(preview.expiresAt) : preview.expiresAt;
    if (!Number.isFinite(expiresAt)) return;
    const timer = setTimeout(() => setExpiredId(preview.id), Math.max(0, expiresAt - Date.now() + 1));
    return () => clearTimeout(timer);
  }, [preview.id, preview.expiresAt]);
  const fresh = expiredId !== preview.id && workspacePreviewFresh(preview);
  const recovering = retryRequested || !fresh;
  const action = recovering ? onRetry : onAnalyze;
  return <section aria-label={tr('发送内容预览')} className={compact ? 'space-y-3' : `rounded-xl border ${theme.card}`}>
    {!compact && <div className="flex items-start gap-3 border-b border-slate-400/15 p-4">
      <FileSearch size={19} className="mt-0.5 shrink-0 text-emerald-500" />
      <div className="min-w-0 flex-1"><h3 className="text-sm font-semibold">{readOnly ? tr('报告中的冻结证据') : tr('发送内容预览')}</h3>
        <p className={`mt-1 text-xs leading-5 ${theme.textMuted}`}>{readOnly ? tr('以下内容属于已完成报告，仅供核验，不恢复发送授权。') : tr('采集在本机完成。请在发送预览中核对以下问题、脱敏证据和接收方。')}</p>
      </div>
      <span className={`shrink-0 text-xs ${theme.textMuted}`}>{summary}</span>
    </div>}
    <div className={compact ? 'space-y-3' : 'space-y-3 p-4'}>
      {!readOnly && !compact && <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('本地证据已准备。完整消息只在最终发送确认中展示；未明确发送前不会联网。')}</p>}
      {preview.entries.some(entry => entry.source === 'serial' || entry.source === 'ip-control') && <p className="text-xs leading-5 text-amber-600 dark:text-amber-400">{tr('完整 HEX 可能包含编码后的敏感信息；可读文本脱敏不代表 HEX 已脱敏，请在最终发送前核对。')}</p>}
      {preview.handoff?.origin==='reproduction' && <p className="break-words text-xs">{preview.handoff.title}</p>}
      {preview.truncated && <p className="flex items-start gap-2 text-xs leading-5 text-amber-600 dark:text-amber-400"><AlertTriangle size={15} className="mt-0.5 shrink-0" />{preview.handoff?.origin==='reproduction'
        ? tr('部分材料仅有摘要、近期片段或采集缺口，请核对覆盖范围。')
        : tr('部分证据已达到大小限制，AI 只能分析预览中保留的内容。')}</p>}
      <details data-ai-preview-details open={readOnly} className="rounded-lg border border-slate-400/15 p-3"><summary className="cursor-pointer text-xs font-medium">{readOnly ? tr('报告中的冻结证据') : tr('查看本地证据（不会发送）')}{compact && <span className={`ml-2 font-normal ${theme.textMuted}`}>{summary}</span>}</summary><div className="mt-3 space-y-3">
      <div className={`rounded-lg border p-3 ${theme.input}`}><p className={`mb-1 text-xs ${theme.textMuted}`}>{tr('本次问题')}</p><p className="whitespace-pre-wrap break-words text-sm">{preview.question}</p></div>
      <AiWorkspaceContext context={preview.context} theme={theme} />
      {preview.handoff && <AiWorkspaceHandoff handoff={preview.handoff} theme={theme} />}
      {preview.diagnostic?.packageName && <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('目标应用：{0}', { 0: preview.diagnostic.packageName })}</p>}
      {preview.comparison && <div className="space-y-2 rounded-lg border border-emerald-500/25 p-3 text-xs leading-5">
        <p>{tr('之前：{0} · 证据 {1}', { 0: preview.comparison.beforeName, 1: preview.comparison.beforeIds.join(', ') })}</p>
        <p>{tr('之后：{0} · 证据 {1}', { 0: preview.comparison.afterName, 1: preview.comparison.afterIds.join(', ') })}</p>
        {!preview.comparison.comparable && <p className="text-amber-600 dark:text-amber-400">{tr('当前证据不足以可靠比较，结论应为“无法判断”。')}</p>}
        {preview.comparison.warnings?.map((warning, index) => <p key={index} className={theme.textMuted}>{warning}</p>)}
      </div>}
      <div className="max-h-[28rem] space-y-2 overflow-y-auto pr-1">
        {preview.entries.map((entry, index) => <AiWorkspaceEvidenceLines key={entry.id} entry={entry} first={index === 0} highlight={highlight} theme={theme} />)}
      </div>
      <AiWorkspaceEvents entries={preview.entries} onCitation={onCitation} theme={theme} />
      </div></details>
      {!readOnly && !hideAction && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-400/15 pt-3">
        <p className={`flex max-w-md items-start gap-1.5 text-xs leading-5 ${fresh ? theme.textMuted : 'text-amber-600'}`}><LockKeyhole size={14} className="mt-0.5 shrink-0" />{fresh ? tr('继续后将显示最终发送预览；确认前不会联网。') : tr('预览已过期，可用原材料重新核对，无需再次读取设备。')}</p>
        <button type="button" onClick={action} disabled={Boolean(busy) || !entitled || !action} className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40 ${theme.button.primary}`}>{recovering ? <RefreshCw size={15} /> : <Send size={15} />}{recovering ? retryLabel || tr('用原材料重新核对') : tr('查看并确认发送')}</button>
      </div>}
    </div>
  </section>;
}
