import { useState } from 'react';
import { AlertTriangle, BookmarkPlus, LocateFixed, Sparkles } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import { logClockLabel, logTimeText } from '../shared/logTimeLabels.js';
import { normalSamples } from '../../electron/lib/incident-clusters.mjs';

function IncidentMembers({ rows, group, page, onPage, onSplit, onInspect, onLocate, secondary, muted }) {
  const [comparison, setComparison] = useState();
  const members = group.members || [], offset = page.offset;
  const move = n => onPage({ signature: group.signature, offset: n });
  const normal = comparison && rows.includes(comparison) ? comparison : null;
  return <div className="mt-3 space-y-2 border-t border-current/10 pt-2 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={() => onLocate(group)} className={secondary}>{tr('定位首次')}</button>
      <button type="button" disabled={!group.last} onClick={() => onLocate({ ...group, representative: group.last, context: [group.last] })} className={secondary}>{tr('定位末次')}</button>
      {group.count > 1 && <button type="button" className={secondary} onClick={() => onSplit(group.signature)}>{tr('误合并？拆开此组')}</button>}
    </div>
    <div className="flex items-center justify-between gap-2">
      <span className={muted}>{members.length ? (offset + 1) + '–' + (offset + members.length) + ' / ' + group.count : '—'}</span>
      <div className="flex gap-1"><button type="button" disabled={!offset} className={secondary} onClick={() => move(Math.max(0, Math.min(offset - 8, Math.floor((group.count - 1) / 8) * 8)))}>{tr('上一页')}</button>
        <button type="button" disabled={offset + 8 >= group.count} className={secondary} onClick={() => move(offset + 8)}>{tr('下一页')}</button></div>
    </div>
    {members.map(row => <button type="button" className="block w-full truncate rounded bg-current/5 px-2 py-1.5 text-left font-mono hover:underline" key={row.id} onClick={() => onInspect(row)}>{row.raw.slice(0, 240)}</button>)}
    {group.members && !members.length && <p className={muted}>{tr('原始日志已不在当前保留范围内。')}</p>}
    <button type="button" className={secondary} onClick={() => setComparison(normalSamples(rows, [group]).get(group.representativeId) || null)}>{tr('对比正常样本')}</button>
    {comparison !== undefined && (normal ? <div className="space-y-1.5 break-all rounded-lg border border-current/10 p-2">
      <p className={muted}>{tr('同模块成功候选，仅作对照')}</p>
      <button type="button" className="block text-left font-mono hover:underline" onClick={() => onInspect(normal)}>{String(normal.message || normal.raw).slice(0, 280)}</button>
      <p className={muted}>{tr('首次异常')}</p>
      <button type="button" className="block text-left font-mono hover:underline" onClick={() => onInspect(group.representative)}>{String(group.representative.message || group.representative.raw).slice(0, 280)}</button>
    </div> : <p className={muted}>{tr('当前范围没有同模块成功样本。')}</p>)}
  </div>;
}

export default function LogIssueInbox({ groups = [], onSelect, onLocate, onAnalyze, onMark, selectedId = '', busy = false, ungroupedIssueCount = 0, theme,
  mode, page, split, pending, onCancel, onPage, onSplit, onMode, onInspect, rows = [], sourceLines, windowCount, truncated }) {
  useLocale(); const dark = isDarkTheme(theme);
  const panel = theme?.card || (dark ? 'border-slate-600 bg-[#202124] text-slate-100' : 'border-slate-200 bg-white text-slate-800');
  const muted = theme?.textMuted || (dark ? 'text-slate-400' : 'text-slate-500');
  const secondary = `rounded-lg border px-2.5 py-1.5 text-xs disabled:opacity-40 ${theme?.button?.secondary || 'border-slate-400/30'}`;
  return <section aria-label={tr('本地问题收件箱')} className={`min-w-0 rounded-xl border p-3 ${panel}`}>
    <header className="flex items-center gap-2"><AlertTriangle size={16} className="shrink-0 text-amber-500" /><h3 className="min-w-0 flex-1 text-sm font-semibold">{tr('本地问题收件箱')}</h3><span className={`text-xs ${muted}`}>{tr('{0} 组', { 0: groups.length })}</span></header>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
      <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={mode} onChange={event => onMode(event.target.checked)} />{tr('合并重复日志并精简 AI 输入')}</label>
      {pending && <button type="button" className={secondary} onClick={onCancel}>{tr('取消计算')}</button>}
      {!!split?.length && <button type="button" className={secondary} onClick={() => onSplit(null)}>{tr('撤销拆分')}</button>}
    </div>
    <p className={`mt-2 text-xs leading-5 ${muted}`}>{tr('原始 {0} 行 · 窗口 {1} 行 · 筛选 {2} 行', { 0: sourceLines ?? '—', 1: windowCount, 2: rows.length })}</p>
    {truncated && <p className="mt-1 text-xs leading-5 text-amber-500">{tr('仅统计当前保留范围；已移出缓存且未归档的原文无法回看。')}</p>}
    <p className={`mt-2 text-xs leading-5 ${muted}`}>{tr('规则命中与错误日志只是排查线索，不代表已确认根因；原始日志保持不变。')}</p>
    {!groups.length && <p className={`py-4 text-center text-xs ${muted}`}>{tr('当前范围没有匹配的问题线索，不等于设备没有问题。')}</p>}
    <div className="mt-2 space-y-2">
      {groups.slice(0, 100).sort((a,b) => b.count - a.count).map(group => {
        const entry = group.representative, summary = String(entry?.message || entry?.raw || '').slice(0, 240).split(/\r?\n/)[0];
        return <article key={group.id} className={`min-w-0 rounded-lg border p-3 ${group.id === selectedId ? 'border-emerald-500/50 bg-emerald-500/5' : 'border-slate-400/20'}`}>
          <button type="button" disabled={!entry} onClick={() => onSelect?.(group)} className="w-full min-w-0 text-left disabled:opacity-40"><span className="flex items-start gap-2"><span className="min-w-0 flex-1 break-words text-xs font-medium">{summary || tr('错误日志线索')}</span><span className="shrink-0 rounded bg-amber-500/10 px-1.5 py-0.5 text-xs text-amber-600">×{group.count}</span></span>
            <span className={`mt-1 block break-all text-[11px] ${muted}`}>{[entry?.pkg || entry?.processName, entry?.pid != null && 'PID ' + entry.pid, entry?.tag].filter(Boolean).join(' · ')}</span></button>
          <p className={`mt-2 text-[11px] leading-5 ${muted}`}>{logClockLabel(group.timeBasis)}<br />{logTimeText(group.firstTime, group.reliableDate)} → {logTimeText(group.lastTime, group.reliableDate)}</p>
          {group.label && <p className={`mt-1 text-[11px] ${muted}`}>{group.label}</p>}
          {group.distribution && <p className={`mt-1 text-[11px] ${muted}`}>{tr('时段（本机）')} · {group.distribution.map((count,i) => count ? (i === 6 ? tr('未知') : String(i*4).padStart(2,'0') + '–' + String(i*4+4).padStart(2,'0')) + ' ×' + count : '').filter(Boolean).join(' · ')}</p>}
          <div className="mt-2 flex flex-wrap gap-2"><button type="button" disabled={!entry} onClick={() => onSelect?.(group)} className={secondary}><LocateFixed size={12} className="mr-1 inline" />{tr('查看原文与上下文')}</button>
            {mode && <button type="button" aria-expanded={page?.signature === group.signature} className={secondary} onClick={() => onPage(page?.signature === group.signature ? null : { signature: group.signature, offset: 0 })}>{page?.signature === group.signature ? tr('收起分组') : tr('展开分组')}</button>}
            {entry && onLocate && <button type="button" onClick={() => onLocate(group)} className={secondary}>{tr('定位原日志')}</button>}
            <button type="button" disabled={busy || !entry || !onMark} onClick={() => onMark(group)} className={secondary}><BookmarkPlus size={12} className="mr-1 inline" />{tr('标记此问题')}</button>
            <button type="button" disabled={busy || !group.context?.length || !onAnalyze} onClick={() => onAnalyze(group)} className={secondary}><Sparkles size={12} className="mr-1 inline" />{tr('分析此问题')}</button></div>
          {mode && page?.signature === group.signature && <IncidentMembers {...{ group, page, onPage, onSplit, onInspect, onLocate, rows, secondary, muted }} />}
        </article>;
      })}
    </div>
    {ungroupedIssueCount > 0 && <p role="status" className="mt-2 text-xs leading-5 text-amber-600">{tr('另有 {0} 条问题日志未列入前 100 组，原文仍可筛选查看。', { 0: ungroupedIssueCount })}</p>}
  </section>;
}
