import { useState } from 'react';
import { ArrowLeftRight, Copy, Download, FolderOpen, History, Save, Trash2 } from 'lucide-react';
import { formatDateTime, tr, useLocale } from '../shared/i18n';
import { isDarkTheme } from '../shared/theme';
import SelectMenu from './SelectMenu';
import { sessionConversations, workspaceReportKey } from './AiWorkspaceState';

export function AiWorkspaceNextActions({ state, theme, chat = false }) {
  useLocale();
  const disabled = Boolean(state.reportBusy || Object.values(state.cases).some(value => value.busy));
  const view = state.current.reportView;
  const suggested = state.verificationTarget?.(0);
  const historyId = view?.reportRef?.historyId || state.recent?.find(item=>item.turnId===view?.reportRef?.turnId)?.id;
  return <div className="flex flex-wrap gap-2">
    {suggested && <button type="button" disabled={disabled} title={suggested.card.title + ' · ' + suggested.deviceId + ' · ' + suggested.checks.join(', ')}
      className={`rounded-lg px-3 py-2 text-xs disabled:opacity-40 ${theme.button.primary}`} onClick={()=>state.supplement(0)}>{tr('补证并继续分析')}</button>}
    <button type="button" onClick={chat ? state.editReport : () => state.useContext('followup')} disabled={disabled} className={`rounded-lg px-3 py-2 text-xs disabled:opacity-40 ${chat ? theme.button.secondary : theme.button.primary}`}>{chat ? tr('编辑问题与材料') : tr('继续追问')}</button>
    <button type="button" onClick={() => state.useContext('task')} disabled={disabled} className={`rounded-lg px-3 py-2 text-xs disabled:opacity-40 ${theme.button.secondary}`}>{tr('生成回归草案')}</button>
    {historyId&&<button type="button" disabled={disabled} className={`rounded-lg px-3 py-2 text-xs disabled:opacity-40 ${theme.button.secondary}`}
      onClick={()=>window.dispatchEvent(new CustomEvent('workbench:link',{detail:{destination:{kind:'history',id:historyId},title:view.report.preview.question,createdAt:view.report.createdAt}}))}>{tr('关联到问题')}</button>}
  </div>;
}

export function AiWorkspaceReportActions({ view, state, theme }) {
  useLocale();
  const [name, setName] = useState(view.report.name || view.report.preview?.question?.slice(0, 80) || tr('分析报告'));
  const disabled = Boolean(state.reportBusy || Object.values(state.cases).some(value => value.busy));
  const buttonBase = 'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs disabled:opacity-40';
  const button = `${buttonBase} ${theme.button.secondary}`;
  return <details className={`space-y-3 rounded-xl border p-4 ${theme.card}`}>
    <summary className="cursor-pointer text-xs font-medium">{tr('保存与导出报告')}</summary>
    <div className="mt-3 space-y-3">
    <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('手动保存的报告独立保留，不受最近对话数量限制。')}</p>
    {(!view.reportRef.historyId || view.report.recent === true) && !view.reportRef.casebookId && <div className="flex flex-wrap gap-2"><input aria-label={tr('报告名称')} maxLength={80} value={name} disabled={disabled} onChange={event => setName(event.target.value)} className={`min-w-0 flex-1 rounded-lg border px-3 py-2 text-xs ${theme.input}`} /><button type="button" onClick={() => state.saveReport(name.trim())} disabled={disabled || !name.trim()} className={button}><Save size={14} />{tr('保存本地历史')}</button></div>}
    {view.report.review && <p className="text-xs leading-5">{tr('案例人工记录：{0} · 适用 {1} {2}', { 0: { verified: tr('已人工验证'), rejected: tr('已确认误判'), unverified: tr('待验证') }[view.report.review.status], 1: view.report.review.packageName, 2: view.report.review.version })}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={() => state.exportReport(true)} disabled={disabled} className={button}><Copy size={14} />{tr('复制报告')}</button>
      <button type="button" onClick={() => state.exportReport(false)} disabled={disabled} className={button}><Download size={14} />{tr('导出 Markdown')}</button>
      <button type="button" disabled={disabled} className={button}
        onClick={()=>window.dispatchEvent(new CustomEvent('workbench:ide',{detail:{report:view.report,title:name}}))}>{tr('IDE 调试')}</button>
    </div>
    </div>
  </details>;
}

export default function AiWorkspaceHistory({ state, theme }) {
  useLocale();
  const [selected, setSelected] = useState('');
  const { current, history, recent = [] } = state;
  const disabled = Boolean(state.reportBusy || Object.values(state.cases).some(value => value.busy));
  const item = history.find(value => value.id === selected);
  const session = sessionConversations([current], recent);
  const openConversation = current.reportView?.report.conversationId;
  const ref = current.reportView?.reportRef;
  const button = `inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs disabled:opacity-40 ${theme.button.secondary}`;
  return <section className="min-w-0 space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><History size={16} />{tr('最近对话')}</h3>
      {state.pendingPreview && current.preview && current.reportView && <button type="button" disabled={disabled} onClick={state.showPreview} className={button}>{tr('返回当前发送预览')}</button>}
    </div>
    <p className={`text-[11px] leading-5 ${theme.textMuted}`}>{tr('本机保留最近 50 个对话及脱敏材料。追问归入原对话，重新打开不会自动发送。')}</p>
    {(session.length > 0 || recent.length > 0) && <div className="max-h-[min(38dvh,320px)] space-y-1.5 overflow-y-auto">
      {session.map(({ turn, title }) => <button type="button" key={turn.id} disabled={disabled} onClick={() => state.selectTurn(turn.id)}
        className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs disabled:opacity-40 ${ref?.turnId === turn.id ? 'border-emerald-500/40 bg-emerald-500/5' : theme.input}`}>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className={`text-[11px] ${theme.textMuted}`}>{tr('仅本次会话')}</span>
      </button>)}
      {recent.map(row => {
        const active = ref?.historyId === row.id || (ref?.turnId && (ref.turnId === row.turnId || (openConversation && row.conversationId === openConversation)));
        return <div key={row.id} className={`flex min-w-0 items-center rounded-lg border ${active ? 'border-emerald-500/40 bg-emerald-500/5' : theme.input}`}>
          <button type="button" data-ai-recent-id={row.id} aria-current={active ? 'true' : undefined} disabled={disabled} onClick={() => state.loadHistory(row.id)}
            className="flex min-w-0 flex-1 flex-col gap-1 rounded-lg px-3 py-2 text-left text-xs hover:bg-emerald-500/5 disabled:opacity-40 sm:flex-row sm:items-center sm:gap-3">
            <span className="min-w-0 flex-1 truncate" title={row.question || row.name}>{row.question || row.name}</span>
            <span className={`flex shrink-0 items-center gap-2 text-[11px] tabular-nums ${theme.textMuted}`}>
              <span className="rounded bg-current/5 px-1.5 py-0.5">{tr('{0} 轮', { 0: row.turnCount || 1 })}</span>
              <time dateTime={row.createdAt}>{formatDateTime(row.createdAt)}</time>
            </span>
          </button>
          <button type="button" data-ai-delete-recent={row.id} aria-label={tr('删除对话：{0}', { 0: row.name })} disabled={disabled}
            onClick={() => state.deleteHistory(row.id)} className={`mr-1 shrink-0 rounded-lg p-2 hover:bg-red-500/10 hover:text-red-500 disabled:opacity-40 ${theme.textMuted}`}><Trash2 size={14} /></button>
        </div>;
      })}
    </div>}
    <div className="flex flex-wrap items-center gap-2 border-t border-current/10 pt-2">
      <h4 className="text-xs font-medium">{tr('手动保存的报告')}</h4>
      {history.length ? <>
        <SelectMenu ariaLabel={tr('选择本地历史')} value={item ? selected : ''} onChange={setSelected} disabled={disabled} isDark={isDarkTheme(theme)} className="min-w-0 flex-[1_1_12rem]" options={[
          { value: '', label: tr('选择已保存报告') },
          ...history.map(report => ({ value: report.id, label: `${report.name} · ${formatDateTime(report.createdAt)}` })),
        ]} />
        <button type="button" disabled={disabled || !item} onClick={() => state.loadHistory(selected)} className={button}><FolderOpen size={14} />{tr('只读打开')}</button>
        <button type="button" disabled={disabled || !item} onClick={() => state.deleteHistory(selected)} className={button}><Trash2 size={14} />{tr('删除历史')}</button>
      </> : <span className={`text-xs ${theme.textMuted}`}>{tr('尚无已保存报告')}</span>}
    </div>
    {state.reportBusy && <p role="status" className={`text-xs ${theme.textMuted}`}>{tr('正在处理本地报告…')}</p>}
  </section>;
}

export function AiWorkspaceComparison({ state, theme, compact = false }) {
  useLocale();
  const { current, recent = [] } = state;
  if (!compact && !current.preview && !current.reportView) return null;
  const currentKey = workspaceReportKey(current.reportView?.reportRef);
  const openTurn = current.reportView?.reportRef.turnId;
  const openConversation = openTurn && current.reportView.report.conversationId;
  const options = [
    ...sessionConversations(Object.values(state.cases), recent)
      .filter(({ turn }) => !openConversation || turn.conversationId !== openConversation)
      .map(({ turn, caseId, title }) => ({ value: workspaceReportKey({ caseId, turnId: turn.id }), label: title?.slice(0, 70) || formatDateTime(turn.createdAt) })),
    ...recent.filter(row => row.turnId !== openTurn && (!openConversation || row.conversationId !== openConversation))
      .map(row => ({ value: workspaceReportKey({ historyId: row.id }), label: `${row.name} · ${formatDateTime(row.createdAt)}` })),
    ...state.history.map(report => ({ value: workspaceReportKey({ historyId: report.id }), label: report.name })),
    ...state.casebook.map(report => ({ value: workspaceReportKey({ casebookId: report.id }), label: report.name })),
  ].filter(option => option.value !== currentKey);
  const valid = options.some(option => option.value === current.baseline);
  if (compact) return <SelectMenu ariaLabel={tr('选择对比基线')} value={valid ? current.baseline : ''}
    onChange={state.setBaseline} disabled={Boolean(current.busy || state.reportBusy)} isDark={isDarkTheme(theme)}
    className="min-w-0 max-w-56 flex-1" options={[{value:'',label:options.length?tr('选择对比基线'):tr('暂无已完成报告')},...options]}/>;
  return <section className={`space-y-3 rounded-xl border p-4 ${theme.card}`}>
    <h3 className="flex items-center gap-2 text-sm font-semibold"><ArrowLeftRight size={16} />{tr('前后对比')}</h3>
    <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('选择“之前”的基线，与右侧当前证据或报告比较。先生成对比预览，再明确发送。')}</p>
    <SelectMenu ariaLabel={tr('选择对比基线')} value={valid ? current.baseline : ''} onChange={state.setBaseline} disabled={Boolean(current.busy || state.reportBusy)} isDark={isDarkTheme(theme)} className="w-full" options={[{ value: '', label: tr('选择对比基线') }, ...options]} />
    <button type="button" onClick={state.compare} disabled={!valid || Boolean(current.busy || state.reportBusy)} className={`rounded-lg px-3 py-2 text-xs disabled:opacity-40 ${theme.button.secondary}`}>{tr('生成对比预览（不调用 AI）')}</button>
  </section>;
}
