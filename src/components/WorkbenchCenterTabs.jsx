import { Activity, ClipboardCheck, ClipboardList, FolderOpen, Gauge, ShieldCheck, SlidersHorizontal, Sparkles } from 'lucide-react';
import { isDarkTheme } from '../shared/theme.js';
import { nextWorkbenchCenterPage } from '../shared/workbenchCenters.js';
import './WorkbenchTabs.css';

const icons = {
  quality: ShieldCheck, tasks: ClipboardList, artifacts: FolderOpen,
  troubleshoot: ClipboardCheck, performance: Gauge, perfetto: Activity,
  'ai-workspace': Sparkles, 'ai-analysis': Sparkles, 'ai-task': ClipboardCheck, 'ai-tools': SlidersHorizontal,
};
const tabId = page => `workbench-center-tab-${page}`;

export default function WorkbenchCenterTabs({ center, activeTab, onChange, onIntent, theme }) {
  if (!center) return null;

  function navigate(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const leaf = event.target.closest('[role="tab"]')?.dataset.centerPage;
    const next = nextWorkbenchCenterPage(center, leaf, event.key);
    if (!next) return;
    event.preventDefault();
    onChange(next);
    event.currentTarget.ownerDocument.getElementById(tabId(next))?.focus({ preventScroll: true });
  }

  return <div role="tablist" aria-label={center.title} aria-orientation="horizontal" onKeyDown={navigate}
    className="workbench-tabs" data-dark={isDarkTheme(theme)}>
    {center.pages.map(({ id, label }) => {
      const selected = id === activeTab;
      const Icon = icons[id];
      return <button key={id} id={tabId(id)} type="button" role="tab" data-center-page={id}
        aria-selected={selected} aria-controls="workbench-center-panel" tabIndex={selected ? 0 : -1}
        onPointerEnter={() => onIntent?.(id)} onFocus={() => onIntent?.(id)} onClick={() => onChange(id)}>
        {Icon && <Icon aria-hidden="true" />}
        <span>{label}</span>
      </button>;
    })}
  </div>;
}
