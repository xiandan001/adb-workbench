import { useSyncExternalStore } from 'react';
import { Loader2 } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

// Warm code, never a mounted workspace: hovering a destination cannot open
// ports, subscribe to data, or restore a saved task. Only the active route mounts.
function route(load) {
  let pending, snapshot = null;
  const listeners = new Set();
  const notify = () => { for (const listener of listeners) listener(); };
  const warm = () => {
    if (!pending && !snapshot?.Page) {
      snapshot = null;
      pending = load().then(module => { snapshot = { Page: module.default }; }, () => { snapshot = listeners.size ? { failed: true } : null; })
        .finally(() => { pending = null; notify(); });
    }
  };
  const subscribe = listener => { listeners.add(listener); warm(); return () => listeners.delete(listener); };
  const read = () => snapshot;
  function DeferredPage(props) {
    useLocale();
    const state = useSyncExternalStore(subscribe, read);
    if (state?.Page) return <state.Page {...props} />;
    if (state?.failed) return <div className="flex items-center gap-2 p-4 text-sm" role="alert">{tr('读取失败')}<button type="button" className="underline" onClick={() => { warm(); notify(); }}>{tr('重试')}</button></div>;
    return <div className="flex items-center gap-2 p-4 text-sm opacity-70" role="status"><Loader2 size={16} className="animate-spin" />{tr('加载中…')}</div>;
  }
  return { Page: DeferredPage, warm };
}

const pages = {
  tasks: route(() => import('./TaskCenter.jsx')), quality: route(() => import('./QualityWorkspace.jsx')),
  serial: route(() => import('./SerialPanel.jsx')), artifacts: route(() => import('./ArtifactCenter.jsx')),
  performance: route(() => import('./PerformanceDashboard.jsx')), troubleshoot: route(() => import('./TroubleshootingWizard.jsx')),
  perfetto: route(() => import('./PerfettoPage.jsx')), member: route(() => import('./MemberCenter.jsx')),
};
export const TaskCenter = pages.tasks.Page, QualityCenter = pages.quality.Page, SerialPanel = pages.serial.Page,
  ArtifactCenter = pages.artifacts.Page, PerformanceDashboard = pages.performance.Page, PerfettoPage = pages.perfetto.Page,
  TroubleshootingWizard = pages.troubleshoot.Page, MemberCenter = pages.member.Page;
export function warmWorkbenchPage(id) { pages[id]?.warm(); }
