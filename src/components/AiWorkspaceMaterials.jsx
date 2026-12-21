import { ChevronDown, FileText } from 'lucide-react';
import { formatNumber, tr, useLocale } from '../shared/i18n';
import { selectedWorkspaceBasketItems } from './AiWorkspaceState';
import { AiWorkspaceContext } from './AiWorkspaceControls';
import AiWorkspaceHandoff from './AiWorkspaceHandoff';
import WindowedDeviceList from './WindowedDeviceList.jsx';

function LinkedMaterials({ handoff, disabled, onChange }) {
  const rows = handoff.materials;
  const hasLogs = rows.some(row => row.selected && row.kind === 'reproduction');
  return <section className="rounded-lg border border-cyan-500/25 px-3 py-2 text-xs">
    <div className="flex items-center gap-2"><p className="flex-1 break-words font-medium">{handoff.title}</p>
      <button type="button" className="shrink-0 hover:underline" disabled={disabled} onClick={()=>onChange(null)}>{tr('移除已带入上下文')}</button>
    </div>
    <p className="my-1 opacity-75">{tr('预览时在本机读取并脱敏，确认前不会发送。')}</p>
    {hasLogs && <div className="my-2 flex flex-wrap items-center gap-2">
      {['full','recent'].map(scope => {
        const active = scope === (handoff.scope || 'full');
        return <button key={scope} type="button" aria-pressed={active} disabled={disabled}
          className={`rounded-lg px-2 py-1.5 ${active ? 'bg-emerald-500/15 ring-1 ring-emerald-500/60 font-medium' : 'opacity-75'}`}
          onClick={()=>!active && onChange({...handoff,scope})}>
          {scope === 'full' ? tr('全部原文') : tr('近期片段（每份最后 500 行）')}
        </button>;
      })}
      <span className="opacity-75">{tr('只处理已保存的文本，视频不带入。')}</span>
    </div>}
    <WindowedDeviceList className="max-h-48 overflow-y-auto" items={rows} itemHeight={36} itemKey={row=>row.index}>
      {item => <label className="flex h-9 min-w-0 items-center gap-2" title={item.label}>
        <input type="checkbox" className="accent-emerald-500" checked={item.selected} disabled={disabled || !!item.reason} onChange={()=>
          onChange({ ...handoff, materials:rows.map(row=>row===item ? { ...row, selected:!row.selected } : row) })} />
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {item.reason && <span className="max-w-[60%] truncate text-amber-600 dark:text-amber-400" title={item.reason}>{item.reason}</span>}
      </label>}
    </WindowedDeviceList>
  </section>;
}

export default function AiWorkspaceMaterials({ current, sources, state, disabled, theme, children, detailsRef, inline = false }) {
  useLocale();
  const basket = selectedWorkspaceBasketItems(current);
  const linked = current.handoff?.materials;
  const selected = linked?.filter(row=>row.selected);
  const omitted = (linked?.length || 0) - (selected?.length || 0);
  const hasLogs = selected?.some(row=>row.kind==='reproduction');
  const controls = <div className={inline ? 'space-y-3' : 'space-y-3 border-t border-current/10 p-3'}>
    <AiWorkspaceContext context={current.context} disabled={disabled} onClear={() => state.edit({ contextRef: null, context: null, findingIndex: null })} theme={theme} />
    {linked?.length ? <LinkedMaterials handoff={current.handoff} disabled={disabled} onChange={handoff=>state.edit({handoff,...(!handoff&&{handoffId:''})})}/> :
      <AiWorkspaceHandoff handoff={current.handoff} targets={current.targets} disabled={disabled} onClear={() => state.edit({ handoffId: '', handoff: null, targets: [], targetSelection: { tokens: [] } })} theme={theme} />}
    {current.basketItems.length > 0 && <AiWorkspaceHandoff basket={current.basketItems} selectedIds={current.basketItemIds} onToggle={state.toggleBasketItem} disabled={disabled} onRemove={state.removeBasketItem} onClearBasket={state.clearBasket} theme={theme} />}
    {(!state.traceBudget || state.traceConflict) && children}
  </div>;
  if (inline) return controls;
  const selectedSources = current.sourceIds.map(id => sources.find(source => source.id === id)?.label || id);
  const labels = [...basket.map(item => item.title), ...selectedSources,
    ...(linked?.length ? selected.map(row=>row.label) : current.handoffId ? [current.handoff?.title || tr('已带入的上下文')] : []),
    ...(current.contextRef ? [tr('已选择的分析上下文')] : []), ...(current.text.trim() ? [tr('补充文本')] : [])];
  const count = labels.length;
  return <details ref={detailsRef} data-ai-material-details className={`group rounded-lg border ${theme.input}`}>
    <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
      <FileText size={16} aria-hidden="true" className="shrink-0 text-emerald-500" />
      <span className="min-w-0 flex-1"><span className="block text-xs font-medium">{count ? tr('已选择 {0} 份材料', { 0: formatNumber(count) }) : tr('添加分析材料')}</span>
        {hasLogs && <span className="ml-2 text-xs opacity-80">{current.handoff.scope==='recent'?tr('近期片段'):tr('全部原文')}</span>}
        {omitted > 0 && <span className="ml-2 text-xs text-amber-600 dark:text-amber-400">{tr('另有 {0} 项未带入，展开查看', {0:omitted})}</span>}
        {count > 0 && <span className={`mt-0.5 block truncate text-[11px] ${theme.textMuted}`}>{labels.join(' · ')}</span>}
      </span><span className={`shrink-0 text-[11px] ${theme.textMuted}`}>{tr('查看与调整')}</span><ChevronDown size={14} aria-hidden="true" className="shrink-0 transition-transform group-open:rotate-180" />
    </summary>
    {controls}
  </details>;
}
