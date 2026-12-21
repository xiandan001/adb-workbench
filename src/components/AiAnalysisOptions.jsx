import ChoiceMenu from './ChoiceMenu.jsx';
import { AiWorkspaceComparison } from './AiWorkspaceHistory.jsx';
import { useState } from 'react';
import { History, RotateCcw, Trash2 } from 'lucide-react';
import { formatDateTime, formatNumber, tr, useLocale } from '../shared/i18n';

export function AiAnalysisMode({ state, disabled, theme }) {
  useLocale();
  const value = state.current.strategy || 'full';
  const hint = value === 'comparison' ? tr('前后对比') : value === 'quick' ? tr('本地归并，抽取代表性样本') : value === 'focus'
    ? tr('重点抽样：异常与邻近时段') : tr('分析全部已选材料，大材料分批汇总');
  return <><div className="shrink-0" title={hint}>
    <ChoiceMenu disabled={disabled} value={value} aria-label={tr('分析范围')}
      onChange={event=>state.setStrategy(event.target.value)}>
      <option className={theme.input} value="full">{tr('全量分析')}</option>
      <option className={theme.input} value="quick">{tr('快速抽样')}</option>
      <option className={theme.input} value="focus">{tr('重点抽样')}</option>
      <option className={theme.input} value="comparison">{tr('前后对比')}</option>
    </ChoiceMenu>
  </div>{value==='comparison'&&<AiWorkspaceComparison compact state={state} theme={theme}/>}</>;
}

export default function AiRecoveryStrip({ items, busy, onContinue, onDiscard, theme }) {
  useLocale();
  const [discardId, setDiscardId] = useState('');
  if (!items?.length) return null;
  return <details className={'mb-2 shrink-0 rounded-xl border px-3 py-2 text-xs '+theme.card}>
    <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
      <History size={15} className="shrink-0 text-amber-500"/>
      <span className="shrink-0 font-medium">{tr('可继续的分析')} · {items.length}</span>
      <span className={'min-w-0 flex-1 truncate '+theme.textMuted}>{items[0].question}</span>
      <ChevronDown size={14}/>
    </summary>
    <div className="mt-2 max-h-56 divide-y divide-current/10 overflow-y-auto">
      {items.map(item=><div className="space-y-1.5 py-2" key={item.id}>
        {item.corrupt?<p role="alert">{tr('分析断点不可用，请重新准备材料。')}</p>:<>
          <p className="truncate" title={item.question}>{item.question}</p>
          <p className={'break-words tabular-nums '+theme.textMuted}>
            {item.model} · {formatDateTime(item.updatedAt)} · {tr('已校验 {0} 个请求', {0:formatNumber(item.completed)})}
            {Number.isFinite(item.tokens)&&' · '+formatNumber(item.tokens)+' tokens'}
          </p>
          <details><summary className="cursor-pointer">{tr('查看最后一个已验证片段（不是最终结论）')}</summary>
            <p className={'mt-1 break-words leading-5 '+theme.textMuted}>{item.lastSummary}</p></details>
        </>}
        <div className="flex flex-wrap items-center gap-2">
          {discardId===item.id?<><span>{tr('移除此断点？已完成的报告保留。')}</span>
            <button type="button" disabled={busy} className="text-red-500" onClick={()=>{setDiscardId('');void onDiscard(item.id);}}>{tr('移除')}</button>
            <button type="button" onClick={()=>setDiscardId('')}>{tr('取消')}</button></>:<>
            {!item.corrupt&&<button type="button" className={'inline-flex items-center gap-1 rounded-lg px-3 py-2 disabled:opacity-40 '+theme.button.primary}
              disabled={busy} onClick={()=>onContinue(item.id)}><RotateCcw size={13}/>{tr('继续分析')}</button>}
            <button type="button" disabled={busy} aria-label={tr('移除分析断点')} title={tr('移除分析断点')} className={'rounded-lg p-2 '+theme.button.secondary} onClick={()=>setDiscardId(item.id)}><Trash2 size={14}/></button>
            {!item.corrupt&&<span className={theme.textMuted}>{tr('复用已校验的结果，重新确认后再发送剩余请求。')}</span>}
          </>}
        </div>
      </div>)}
    </div>
  </details>;
}
