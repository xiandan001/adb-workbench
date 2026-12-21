import { useEffect, useId, useState } from 'react';
import { CheckCircle2, ChevronDown, FileCheck2, Save, TriangleAlert } from 'lucide-react';
import { formatDateTime, tr, useLocale } from '../shared/i18n';
import AiWorkspaceEvidence, { AiWorkspaceUsage } from './AiWorkspaceEvidence';
import { workspaceCitation, workspacePreviewFresh } from './AiWorkspaceState';
import AiWorkspaceHandoff from './AiWorkspaceHandoff';
import AiWorkspaceTaskEditor from './AiWorkspaceTaskEditor';
import { editableTask } from './AiWorkspaceTaskEditing';

function ResultList({ title, items, theme }) {
  if (!items?.length) return null;
  return <section><h4 className="mb-2 text-xs font-semibold">{title}</h4><ul className={`space-y-1.5 pl-4 text-sm leading-6 ${theme.textMuted}`}>{items.map((item, index) => <li key={index} data-answer-text="" className="list-disc whitespace-pre-wrap break-words">{item}</li>)}</ul></section>;
}

export function AiWorkspaceReport({ preview, result, searchHit, usage, cached, theme, readOnly, busy, entitled, onAnalyze, onRetry, onRegression, onPrepareVerification, checkAction, checks, actions, chat = false }) {
  useLocale();
  const [highlight, setHighlight] = useState(null);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const citation = value => {
    const valid = workspaceCitation(preview, value);
    if (valid) { setEvidenceOpen(true); setHighlight(current => ({ ...valid, nonce: (current?.nonce || 0) + 1 })); }
  };
  const evidence = chat && result ? { open: evidenceOpen, setOpen: setEvidenceOpen, highlight, busy } : null;
  return <>
    {result && <AiWorkspaceAnalysis searchHit={searchHit} chat={chat} evidence={evidence} result={result} preview={preview} usage={usage} cached={cached} theme={theme} onCitation={citation} onRegression={onRegression} onPrepareVerification={onPrepareVerification} checkAction={checkAction} checks={checks} actions={actions} />}
    {result ? !chat && <details open={evidenceOpen} onToggle={event => setEvidenceOpen(event.currentTarget.open)} className={`rounded-xl border p-3 ${theme.card}`}>
      <summary className="cursor-pointer text-sm font-medium">{tr('核对原始证据与引用')}</summary>
      <div className="mt-3"><AiWorkspaceEvidence preview={preview} theme={theme} readOnly busy={busy} highlight={highlight} onCitation={citation} /></div>
    </details> : <AiWorkspaceEvidence preview={preview} theme={theme} readOnly={readOnly} busy={busy} entitled={entitled} onAnalyze={onAnalyze} onRetry={onRetry} highlight={highlight} onCitation={citation} />}
  </>;
}

function Findings({ result, preview, theme, onCitation, onRegression, chat }) {
  return <section className="space-y-2"><h4 className="text-xs font-semibold">{tr('证据与发现')}</h4>{result.findings.map((finding, index) => <article key={index} className={chat ? 'border-l-2 border-emerald-500/30 pl-3' : `rounded-lg border p-3 ${theme.input}`}>
      <h5 data-answer-text="" className="text-sm font-medium">{finding.title}</h5><p data-answer-text="" className={`mt-1 whitespace-pre-wrap break-words text-sm leading-6 ${theme.textMuted}`}>{finding.detail}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">{finding.evidenceIds.map(id => !preview
        ? <span key={id} className={`text-xs ${theme.textMuted}`}>[{id}]</span>
        : <button key={id} type="button" onClick={() => onCitation?.({ evidenceId: id, startLine: 1, endLine: 1 })} aria-label={tr('查看证据 {0}', { 0: id })} className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-600 dark:text-emerald-300">[{id}]</button>)}
        {(finding.citations || []).filter(item => !preview || workspaceCitation(preview, item)).map((item, i) => !preview
          ? <span key={i} className={`text-xs ${theme.textMuted}`}>{tr('{0} 第 {1}–{2} 行', { 0: item.evidenceId, 1: item.startLine, 2: item.endLine })}</span>
          : <button key={i} type="button" onClick={() => onCitation?.(item)} className="rounded border border-amber-500/30 px-2 py-0.5 text-xs text-amber-700 dark:text-amber-300">{tr('{0} 第 {1}–{2} 行', { 0: item.evidenceId, 1: item.startLine, 2: item.endLine })}</button>)}
        {onRegression && <button type="button" onClick={() => onRegression(index)} className={`rounded px-2 py-0.5 text-xs ${theme.button.secondary}`}>{tr('以此发现准备回归')}</button>}
      </div>
    </article>)}</section>;
}

function Verification({ result, theme, onPrepareVerification, checkAction, checks = [], chat, archived }) {
  return <section className="space-y-2"><h4 className="text-xs font-semibold">{tr('可以准备的验证检查')}</h4>
      {result.verificationChecks.map((card, index) => <article key={index} className={chat ? 'space-y-1.5 border-l-2 border-emerald-500/30 pl-3' : `space-y-2 rounded-lg border p-3 ${theme.input}`}>
        <h5 data-answer-text="" className="text-sm font-medium">{card.title}</h5><p data-answer-text="" className={`whitespace-pre-wrap break-words text-xs leading-5 ${theme.textMuted}`}>{card.expectedObservation}</p>
        <p className={`text-xs ${theme.textMuted}`}>{card.checkIds.map(id => checks.find(check => check.id === id)?.label || id).join(' · ')}</p>
        {!archived && (checkAction?.(index) || <button type="button" disabled={!onPrepareVerification} onClick={() => onPrepareVerification(index)} className={`rounded-lg px-3 py-2 text-xs disabled:opacity-40 ${theme.button.secondary}`}>{tr('准备这项验证')}</button>)}
      </article>)}<p className={`text-[11px] leading-5 ${theme.textMuted}`}>{checkAction?tr('补证仅运行所列只读检查，发送前仍需确认。'):tr('只填写下一轮只读检查；核对后再采集，不会自动操作设备或调用 AI。')}</p>
  </section>;
}

function ChatSteps({ items,memory,searchHit }) {
  const [all, setAll] = useState(searchHit?.field==='steps'||memory?.all||false);
  if (!items?.length) return null;
  return <section>
    <h4 className="mb-1.5 text-sm font-semibold">{tr('建议的下一步')}</h4>
    <ol data-answer-field="steps" className="list-decimal space-y-1 pl-5 text-sm leading-6 marker:font-medium marker:text-emerald-500">
      {(all ? items : items.slice(0, 2)).map((item, index) => <li key={index} data-answer-text="" className="whitespace-pre-wrap pl-1">{item}</li>)}
    </ol>
    {items.length > 2 && <button type="button" aria-expanded={all} aria-label={all ? tr('收起建议') : tr('展开更多建议')} onClick={() => {memory?.save('all',!all);setAll(!all);}}
      className="mt-1 inline-flex items-center gap-1 rounded py-1 text-xs font-medium text-emerald-600 hover:underline dark:text-emerald-400">
      {all ? tr('收起建议') : tr('更多建议') + ' · ' + (items.length - 2)}<ChevronDown size={13} aria-hidden="true" className={all ? 'rotate-180' : ''}/>
    </button>}
  </section>;
}

function ChatDetails({ sections, evidence, theme,memory,searchHit }) {
  const [selected, select] = useState(sections.find(section=>section.key===searchHit?.field)?.key??memory?.selected??'');
  const id = useId();
  const active = evidence?.open ? 'evidence' : selected;
  function toggle(key) {
    const next = key === active ? '' : key;
    evidence?.setOpen(next === 'evidence');
    memory?.save('selected',next);select(next === 'evidence' ? '' : next);
  }
  return <div className="min-w-0">
    <div className="flex flex-wrap gap-1.5">
      {sections.map(({key,title,count}) => <button key={key} type="button" aria-expanded={active === key}
        aria-controls={id} onClick={() => toggle(key)}
        className={`inline-flex min-w-0 items-center gap-1 rounded-md border px-2 py-1.5 text-left text-xs leading-4 ${active === key ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'border-current/10 hover:bg-current/5 '+theme.textMuted}`}>
        <span>{title}</span><span className="tabular-nums opacity-80">{count}</span>
        <ChevronDown size={12} aria-hidden="true" className={`shrink-0 ${active === key ? 'rotate-180' : ''}`}/>
      </button>)}
    </div>
    <div id={id} data-answer-field={active} className="min-w-0 pt-3 empty:hidden">{sections.find(section => section.key === active)?.content}</div>
  </div>;
}

export function AiWorkspaceAnalysis({ result, searchHit, preview, usage, cached, theme, onCitation, onRegression, onPrepareVerification, checkAction, checks, actions, chat = false, evidence, memory }) {
  useLocale();
  const archived = chat && !preview;
  const verdicts = { improved: tr('有所改善'), unchanged: tr('未见明显变化'), regressed: tr('出现退化'), inconclusive: tr('无法判断') };
  const focus = !archived && chat && result.findings?.find(finding => finding.citations?.some(citation => workspaceCitation(preview, citation)));
  const location = focus && focus.citations.find(citation => workspaceCitation(preview, citation));
  const sections = [
    {key:'findings',title:tr('证据与发现'),count:result.findings?.length,content:<Findings {...{result,preview,theme,onCitation,onRegression,chat}} />},
    {key:'hypotheses',title:tr('待验证的推测'),count:result.hypotheses?.length,content:<ResultList title={tr('待验证的推测')} items={result.hypotheses} theme={theme} />},
    {key:'verification',title:tr('可以准备的验证检查'),count:result.verificationChecks?.length,content:<Verification {...{result,theme,onPrepareVerification,checkAction,checks,chat,archived}} />},
    {key:'limitations',title:tr('分析限制'),count:result.limitations?.length,content:<ResultList title={tr('分析限制')} items={result.limitations} theme={theme} />},
    {key:'evidence',title:tr('核对原始证据与引用'),count:evidence && preview?.entries?.length,content:evidence?.open &&
      <AiWorkspaceEvidence key={evidence.highlight?.nonce} compact preview={preview} theme={theme} readOnly busy={evidence.busy}
        highlight={evidence.highlight} onCitation={onCitation} />}
  ].filter(section => section.count);
  return <section aria-label={archived ? undefined : tr('分析结果')} className={chat ? `min-w-0 space-y-3 [overflow-wrap:anywhere]${archived ? ' ai-chat-summary' : ''}` : `space-y-4 rounded-xl border p-4 ${theme.card}`}>
    {!chat && <div className="flex items-center gap-2"><CheckCircle2 size={19} className="text-emerald-500" /><h3 className="text-sm font-semibold">{tr('分析结果')}</h3></div>}
    {result.verdict && <p className={chat ? 'border-l-2 border-amber-500/60 pl-3 text-sm font-medium' : 'rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 text-sm'}>{tr('对比结论：{0}', { 0: verdicts[result.verdict] || verdicts.inconclusive })}<span className={`mt-1 block text-xs font-normal leading-5 ${theme.textMuted}`}>{tr('变化不等于问题已经完全修复，仍需按验收条件验证。')}</span></p>}
    <p data-answer-field="summary" className="whitespace-pre-wrap break-words text-sm leading-6">{result.summary}</p>
    {focus && <button type="button" className="flex max-w-full items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-left text-xs hover:border-emerald-500/50"
      title={focus.title} onClick={()=>onCitation?.(location)}>
      <FileCheck2 size={14} className="shrink-0 text-emerald-500"/>
      <span className="min-w-0 truncate">{focus.title}</span>
      <span className="shrink-0 text-emerald-600 dark:text-emerald-400">{tr('定位证据')} · {location.evidenceId}</span>
    </button>}
    {chat ? <ChatSteps key={searchHit?.field==='steps'?searchHit.occurrence??0:'steps'} searchHit={searchHit} items={result.nextSteps} memory={memory} /> : <ResultList title={tr('建议的下一步')} items={result.nextSteps} theme={theme} />}
    {preview ? <div className="flex flex-wrap items-center gap-2">
      {actions}
      <button type="button" className={`rounded-lg px-3 py-2 text-xs ${theme.button.secondary}`}
        onClick={() => window.dispatchEvent(new CustomEvent('workbench:ide', {
          detail: { report: { preview, result }, title: preview.question?.slice(0, 80) },
        }))}>{tr('定位源码')}</button>
    </div> : actions}
    {chat ? !!sections.length && <ChatDetails key={searchHit?searchHit.field+':'+(searchHit.occurrence??0):'details'} searchHit={searchHit} sections={sections} evidence={evidence} theme={theme} memory={memory} /> :
      sections.map(({key,content}) => <div key={key}>{content}</div>)}
    {(!archived || usage) && <div className={chat ? 'flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5' : 'space-y-2 border-t border-slate-400/15 pt-3'}>
      {!archived && <p className={`flex items-start gap-1.5 text-xs leading-5 ${theme.textMuted}`}><TriangleAlert size={14} className="mt-0.5 shrink-0" />{tr('AI 结论需要结合证据验证；此处的建议不会自动执行。')}</p>}
      <AiWorkspaceUsage usage={usage} cached={cached} theme={theme} />
    </div>}
  </section>;
}

export function AiWorkspaceTask({ draft, editedDraft, onEditDraft, busy, onSave, usage, theme }) {
  useLocale();
  const [expiredId, setExpiredId] = useState('');
  const edited = editedDraft || editableTask(draft);
  useEffect(() => {
    const expiresAt = typeof draft.expiresAt === 'string' ? Date.parse(draft.expiresAt) : draft.expiresAt;
    if (!Number.isFinite(expiresAt)) return;
    const timer = setTimeout(() => setExpiredId(draft.id), Math.max(0, expiresAt - Date.now() + 1));
    return () => clearTimeout(timer);
  }, [draft.id, draft.expiresAt]);
  const fresh = expiredId !== draft.id && workspacePreviewFresh(draft);
  const observationOnly = edited.steps.every(step => ['screenshot', 'perfSnapshot', 'delay'].includes(step.type));
  const locallyEdited = JSON.stringify(edited) !== JSON.stringify(editableTask(draft));
  return <section aria-label={tr('测试任务草案')} className={`space-y-4 rounded-xl border p-4 ${theme.card}`}>
    <div className="flex items-center gap-2"><FileCheck2 size={19} className="text-emerald-500" /><h3 className="text-sm font-semibold">{tr('测试任务草案')}</h3></div>
    {draft.targetPlatform === 'harmony' && <p className="rounded-lg border border-cyan-500/30 p-3 text-xs">{tr('鸿蒙原生任务 · 目标设备：{0}', { 0: draft.deviceId })}</p>}
    {draft.targets?.length > 0 && <><AiWorkspaceHandoff targets={draft.targets} theme={theme} /><div className="space-y-1">{draft.targets.map(target => <p key={target.id} className={`break-all text-[11px] leading-5 ${theme.textMuted}`}>{target.id}: {Object.entries(target.selector || {}).map(([key, value]) => `${key}=${value}`).join(', ')}</p>)}</div></>}
    <p className={`text-xs leading-5 ${fresh ? theme.textMuted : 'text-amber-600 dark:text-amber-400'}`}>{fresh ? tr('草案有效至 {0}', { 0: formatDateTime(draft.expiresAt) }) : tr('草案已过期，不能保存；请保留目标并手动重新生成。')}</p>
    {(observationOnly || draft.missingInformation?.length > 0) && <div className="space-y-2 rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 text-xs leading-5">
      {observationOnly && <p>{tr('此草案仅包含观察步骤，尚不能证明交互目标通过。可在下方补充交互与断言。')}</p>}
      <ResultList title={locallyEdited ? tr('生成时的补充提示（请按当前编辑结果重新核对）') : tr('仍需补充的信息')} items={draft.missingInformation} theme={theme} />
    </div>}
    <AiWorkspaceTaskEditor value={edited} onChange={onEditDraft} targets={draft.targets} platform={draft.targetPlatform} disabled={Boolean(busy) || !fresh} theme={theme} />
    <p className={`rounded-lg bg-amber-500/5 p-3 text-xs leading-5 ${theme.textMuted}`}>{tr('请核对坐标、输入内容和验证条件；保存后仍需选择设备并明确执行，不会自动运行。')}</p>
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-400/15 pt-3"><AiWorkspaceUsage usage={usage} theme={theme} /><button type="button" onClick={() => onSave?.(edited)} disabled={Boolean(busy) || !fresh || !onSave} className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40 ${theme.button.primary}`}><Save size={15} />{tr('保存到任务中心')}</button></div>
    {!onSave && <p className={`text-xs ${theme.textMuted}`}>{tr('此功能使用现有会员权益，请先在会员中心激活。')}</p>}
  </section>;
}
