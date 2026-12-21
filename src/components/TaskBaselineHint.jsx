import { tr, useLocale } from '../shared/i18n';

export default function TaskBaselineHint({ selection, selected, firmwareOnly, onChange, disabled }) {
  useLocale();
  const candidate=selection.candidates.find(item=>item.id===selected);
  const notice=!selected ? selection.issues.join(' · ') : candidate?.issues.length ?
    [tr('仅并列展示，不判定改善或退化。'),...candidate.issues].join(' · ') :
    selected!==selection.beforeId ? tr('手动选择基准') :
    selection.parent ? tr('已优先选择本次复跑的原运行；比较只读取已有结果，不会执行任务。') : tr('已选择最近且条件一致的完整运行');
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-5">
    {onChange && <label className="inline-flex items-center gap-1.5">
      <input type="checkbox" checked={firmwareOnly} disabled={disabled} onChange={event=>onChange(event.target.checked)} className="accent-emerald-500"/>
      {tr('允许仅固件版本不同')}
    </label>}
    {notice && <p role="status" className={candidate?.issues.length || !selected ? 'text-amber-600 dark:text-amber-400' : 'opacity-75'}>{notice}</p>}
  </div>;
}
