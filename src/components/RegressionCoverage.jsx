import { AlertCircle, CheckCircle2, FileText, FolderOpen, Loader2, RefreshCw } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';

function verdictLabel(value) {
  return {
    passed: tr('已通过'), failed: tr('失败'), attention: tr('需关注'), skipped: tr('已跳过')
  }[value] || tr('未验证');
}

function sampleLabel(state) {
  return { collected: tr('已采集'), error: tr('采集失败'), skipped: tr('已跳过') }[state] || tr('未记录');
}

function tone(verdict, dark) {
  if (verdict === 'passed') return dark ? 'text-emerald-400' : 'text-emerald-700';
  if (verdict === 'failed') return dark ? 'text-red-400' : 'text-red-700';
  if (verdict === 'skipped') return dark ? 'text-slate-400' : 'text-slate-500';
  return dark ? 'text-amber-300' : 'text-amber-800';
}

export function BaselineCoverage({ item, isDark }) {
  useLocale();
  const apps = item.coverage?.find(row => row.key === 'packages');
  const missing = item.coverage?.filter(row => row.state === 'error' || row.state === 'unknown');
  const count = Number.isInteger(item.packageCount) && apps?.state === 'collected';
  const gap = item.coverageMissing ?? missing?.length;
  return <span>
    {count ? item.packageCount + tr(' 个应用') : tr('应用数量未验证')}
    {gap > 0 && <span className={tone('unverified', isDark)}>
      {' · '}{tr('未验证 {0} 项', { 0: gap })}{missing?.length ? `（${missing.map(row => row.label).join(', ')}）` : ''}
    </span>}
  </span>;
}

export function RegressionCoverage({ result, busy, isDark, onOpen, onRetry }) {
  useLocale();
  const rows = result.diff?.coverage ?? [];
  const gaps = result.diff?.coverageMissing ?? rows.filter(row =>
    row.required && (row.baseline !== 'collected' || row.current !== 'collected')).length;
  const legacy = !rows.length;
  const status = legacy && result.status !== 'failed' ? 'unverified' : result.status;
  const StatusIcon = status === 'passed' ? CheckCircle2 : AlertCircle;
  const muted = isDark ? 'text-[#BDC1C6]' : 'text-slate-600';
  const action = `inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs disabled:opacity-60 ${isDark
    ? 'border-[#5F6368] hover:bg-[#3E4145]' : 'border-slate-300 hover:bg-slate-100'}`;
  return <section aria-label={tr('回归差异报告')} data-regression-status={status}
    className={`min-w-0 space-y-2 rounded-lg border p-4 text-sm ${isDark ? 'border-[#3E4145] bg-[#202124] text-[#E8EAED]' : 'border-slate-200 bg-slate-50 text-slate-800'}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div role="status" className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 font-semibold ${tone(status, isDark)}`}>
            <StatusIcon aria-hidden="true" size={16} />{verdictLabel(status)}
          </span>
          {gaps > 0 && <span className={`rounded-md bg-amber-500/10 px-2 py-0.5 text-xs font-medium ${tone('unverified', isDark)}`}>
            {tr('未验证 {0} 项', { 0: gaps })}
          </span>}
          <h4 className="min-w-0 break-words font-medium">{result.name || tr('回归差异报告')}</h4>
          {result.id && <code className="select-all break-all text-xs opacity-75" title={tr('回归差异报告')}>{result.id}</code>}
        </div>
        <p className={`break-words text-xs ${muted}`}>
          {legacy ? tr('旧报告缺少分项采集状态，无法确认覆盖范围。') : result.diff.summary}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!legacy && (result.retryId || busy === 'retry') && <button type="button" onClick={onRetry}
          disabled={!onRetry || Boolean(busy)} className={`${action} ${isDark ? 'text-emerald-300' : 'text-emerald-700'}`}>
          {busy === 'retry' ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}{tr('只重采缺失项')}
        </button>}
        {result.previousReportPath && <button type="button" className={action} onClick={() => onOpen(result.previousReportPath)}>
          <FileText size={14} />{tr('上次报告')}</button>}
        {result.reportPath && <button type="button" className={action} onClick={() => onOpen(result.reportPath)}>
          <FileText size={14} />{tr('打开报告')}</button>}
        {result.outputDir && <button type="button" title={result.outputDir} className={action} onClick={() => onOpen(result.outputDir)}>
          <FolderOpen size={14} />{tr('打开目录')}</button>}
      </div>
    </div>
    {!legacy && <details key={result.id} open={gaps > 0 || status === 'failed'} className="text-xs">
      <summary className={`cursor-pointer py-1 ${muted}`}>{tr('分项核验详情')}</summary>
      <table className="w-full table-fixed text-left leading-5 [overflow-wrap:anywhere]">
        <thead className={muted}><tr>
          <th className="w-[32%] font-medium">{tr('检查项')}</th><th className="font-medium">{tr('基线采集')}</th>
          <th className="font-medium">{tr('本次采集')}</th><th className="font-medium">{tr('判定')}</th>
        </tr></thead>
        {rows.map(row => <tbody key={row.key} className="border-t border-slate-400/20">
          <tr>
            <th scope="row" className="py-1 font-medium">{row.label}{' '}
              <span className={`text-[11px] font-normal ${muted}`}>{row.required ? tr('必检') : tr('可选')}</span>
            </th>
            <td>{sampleLabel(row.baseline)}</td><td>{sampleLabel(row.current)}</td>
            <td className={`font-medium ${tone(row.verdict, isDark)}`}>{verdictLabel(row.verdict)}</td>
          </tr>
          {row.reason && <tr><td colSpan={4} className={`pb-1 ${muted}`}>{row.reason}</td></tr>}
        </tbody>)}
      </table>
    </details>}
  </section>;
}
