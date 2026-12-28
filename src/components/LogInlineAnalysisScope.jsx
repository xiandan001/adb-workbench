import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

export default function LogInlineAnalysisScope({ scope, isDark = false, expanded, onExpandedChange }) {
  useLocale(); const bodyId = useId(), [localExpanded, setLocalExpanded] = useState(false);
  const open = typeof expanded === 'boolean' ? expanded : localExpanded;
  function toggle() { const next = !open; if (typeof expanded !== 'boolean') setLocalExpanded(next); onExpandedChange?.(next); }
  if (!scope) return null;
  return <div role="status" className={`min-w-0 space-y-1 break-words rounded-lg border px-3 py-2 text-xs leading-5 ${isDark ? 'border-slate-600/70 text-slate-300' : 'border-slate-200 text-slate-600'}`}>
    <div className="log-scope-line">
      {scope.label && <span title={scope.label} className="max-w-36 truncate opacity-75">{scope.label}</span>}
      <span className="opacity-80">{tr('约 {0} tokens · 仅估算原文', { 0: scope.estimatedTokens?.toLocaleString() || '—' })}</span>
      <p className="min-w-0 basis-full">{tr('分析范围：{0}/{1} 条 · {2} KiB', { 0: scope.retainedEntries, 1: scope.totalEntries, 2: (scope.bytes / 1024).toFixed(1) })}</p>
      {scope.partial && <span className="shrink-0 rounded bg-amber-500/10 px-1.5 text-amber-600">{tr('局部范围')}</span>}
      <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={toggle} className="inline-flex shrink-0 items-center gap-1 rounded px-1 font-medium underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2"><span>{open ? tr('收起范围说明') : tr('展开范围说明')}</span><ChevronDown size={13} aria-hidden="true" className={open ? 'rotate-180' : ''} /></button></div>
    {scope.incidentCount > 0 && <>
      <p>{tr('本地归并 {0} 组 · 原始 {1} KiB · 选材节省 {2}%（不含提示和历史）', { 0: scope.incidentCount, 1: (scope.originalBytes / 1024).toFixed(1),
        2: Math.max(0, 100 * (1 - scope.bytes / Math.max(scope.originalBytes, 1))).toFixed(1) })}</p>
      <p>{tr('保留代表行、频次及可用的首次上下文、末次和成功对照；未逐条发送重复日志。')}</p>
      {scope.clipped && <p className="text-amber-500">{tr('预算不足，部分上下文或对照样本未纳入。')}</p>}
      {scope.overflow > 0 && <p className="text-amber-500">{tr('{0} 条问题日志超出分组上限，建议缩小筛选范围。', { 0: scope.overflow })}</p>}
    </>}
    <div id={bodyId} hidden={!open} className="max-h-36 space-y-1 overflow-y-auto">{open && <>
      <p>{tr('本次已冻结 {0} 条原始记录、{1} 行；后续新增日志不会自动加入。', { 0: scope.retainedEntries, 1: scope.retainedLines })}</p>
      {scope.partial && <p>{tr('只分析以上局部范围，不代表全部日志；未修改或静默截断原文。')}</p>}
      {scope.omittedOversized > 0 && <p>{tr('{0} 条记录因单条超出范围预算未纳入，可在原文详情中查看。', { 0: scope.omittedOversized })}</p>}
      <p>{tr('新增日志或修改筛选不会改变本次冻结内容，最终以完整发送确认预览为准。')}</p>
    </>}</div>
  </div>;
}
