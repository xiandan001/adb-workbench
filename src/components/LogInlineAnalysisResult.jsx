import { useMemo, useState } from 'react';
import { tr, useLocale } from '../shared/i18n.js';
import { splitLogAnalysisSections } from '../shared/logInlineAnalysis.js';
import LogEvidence from './LogEvidence.jsx';

export default function LogInlineAnalysisResult({ content, allowedRefs, evidence, isDark = false, renderMarkdown, onLocateEvidence }) {
  useLocale(); const result = useMemo(() => splitLogAnalysisSections(content), [content]);
  const [originalOpen, setOriginalOpen] = useState(false);
  const render = text => renderMarkdown ? renderMarkdown(text) : <pre className="whitespace-pre-wrap break-words text-sm leading-6">{text}</pre>;
  if (!result.structured) return <div className="log-answer-text">{render(result.fullText)}<LogEvidence content={result.fullText} allowedRefs={allowedRefs} evidence={evidence} isDark={isDark} onLocate={onLocateEvidence} /></div>;
  return <div className="log-answer">
    {result.sections.map((section, index) => <section key={index} data-part={section.kind}>
      {section.heading && <h4>{section.heading}</h4>}
      {render(section.content)}
      <LogEvidence content={section.content} allowedRefs={allowedRefs} evidence={evidence} isDark={isDark} onLocate={onLocateEvidence} />
    </section>)}
    <details onToggle={event => setOriginalOpen(event.currentTarget.open)}>
      <summary>{tr('查看完整原始分析报告')}</summary>
      <p className="mt-2 text-xs opacity-75">{tr('以下分区沿用 AI 返回的实际标题，不代表推测已被证实。')}</p>
      {originalOpen && <div className="mt-3">{render(result.fullText)}</div>}
    </details>
  </div>;
}
