import { useState } from 'react';
import { ArrowLeftRight, BookCheck, History, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { isDarkTheme } from '../shared/theme';
import AiWorkspaceHistory, { AiWorkspaceComparison } from './AiWorkspaceHistory';
import AiWorkspaceCasebook from './AiWorkspaceCasebook';
import AiHistorySearch from './AiHistorySearch.jsx';
import './WorkbenchTabs.css';

export default function AiWorkspaceTools({ state, theme, active, children }) {
  useLocale();
  const [tool, setTool] = useState('history');
  const tools = [
    { id: 'history', label: tr('历史记录'), icon: History },
    { id: 'casebook', label: tr('本地验证案例库'), icon: BookCheck },
    { id: 'compare', label: tr('前后对比'), icon: ArrowLeftRight },
  ];
  const canCompare = state.mode !== 'task' && Boolean(state.current.preview || state.current.reportView);
  const selected = !canCompare && tool === 'compare' ? 'history' : tool;
  return <>
    <div className="flex shrink-0 items-center gap-1 p-2">
      <div className="workbench-tabs flex-1" data-dark={isDarkTheme(theme)} role="group" aria-label={tr('历史报告与案例')}>
        {tools.filter(item => canCompare || item.id !== 'compare').map(item => (
          <button key={item.id} type="button" aria-pressed={selected === item.id} onClick={() => setTool(item.id)}>
            <item.icon aria-hidden="true" /><span>{item.label}</span>
          </button>
        ))}
      </div>
      <button type="button" popoverTarget="ai-workspace-tools" popoverTargetAction="hide" aria-label={tr('关闭')}
        className="wb-icon-btn wb-ghost"><X size={16} /></button>
    </div>
    <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-3">
      {state.reportError && <p role="alert" className="break-words text-xs text-red-500">{state.reportError}</p>}
      {active && selected === 'history' && <AiHistorySearch state={state} theme={theme}>
        <AiWorkspaceHistory state={state} theme={theme} />
      </AiHistorySearch>}
      <div hidden={selected !== 'casebook'}><AiWorkspaceCasebook state={state} theme={theme} active={active && selected === 'casebook'} /></div>
      {canCompare && <div hidden={selected !== 'compare'}><AiWorkspaceComparison state={state} theme={theme} /></div>}
      {children}
    </div>
  </>;
}
