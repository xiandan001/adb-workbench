import { ChevronDown, FileText } from 'lucide-react';
import { formatNumber, tr, useLocale } from '../shared/i18n';
import { selectedWorkspaceBasketItems } from './AiWorkspaceState';
import { AiWorkspaceContext } from './AiWorkspaceControls';
import AiWorkspaceHandoff from './AiWorkspaceHandoff';

export default function AiWorkspaceMaterials({ current, sources, state, disabled, theme, children, detailsRef }) {
  useLocale();
  const basket = selectedWorkspaceBasketItems(current);
  const selectedSources = current.sourceIds.map(id => sources.find(source => source.id === id)?.label || id);
  const labels = [...basket.map(item => item.title), ...selectedSources,
    ...(current.handoffId ? [current.handoff?.title || tr('已带入的上下文')] : []),
    ...(current.contextRef ? [tr('已选择的分析上下文')] : []), ...(current.text.trim() ? [tr('补充文本')] : [])];
  const count = labels.length;
  return <details ref={detailsRef} data-ai-material-details className={`group rounded-lg border ${theme.input}`}>
    <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
      <FileText size={16} aria-hidden="true" className="shrink-0 text-emerald-500" />
      <span className="min-w-0 flex-1"><span className="block text-xs font-medium">{count ? tr('已选择 {0} 份材料', { 0: formatNumber(count) }) : tr('添加分析材料')}</span>
        {count > 0 && <span className={`mt-0.5 block truncate text-[11px] ${theme.textMuted}`}>{labels.join(' · ')}</span>}
      </span><span className={`shrink-0 text-[11px] ${theme.textMuted}`}>{tr('查看与调整')}</span><ChevronDown size={14} aria-hidden="true" className="shrink-0 transition-transform group-open:rotate-180" />
    </summary>
    <div className="space-y-3 border-t border-current/10 p-3">
      <AiWorkspaceContext context={current.context} disabled={disabled} onClear={() => state.edit({ contextRef: null, context: null, findingIndex: null })} theme={theme} />
      <AiWorkspaceHandoff handoff={current.handoff} targets={current.targets} disabled={disabled} onClear={() => state.edit({ handoffId: '', handoff: null, targets: [], targetSelection: { tokens: [] } })} theme={theme} />
      {current.basketItems.length > 0 && <AiWorkspaceHandoff basket={current.basketItems} selectedIds={current.basketItemIds} onToggle={state.toggleBasketItem} disabled={disabled} onRemove={state.removeBasketItem} onClearBasket={state.clearBasket} theme={theme} />}
      {children}
    </div>
  </details>;
}
