import { tr, useLocale } from '../shared/i18n.js';

export default function SerialRecordTabs({ label, viewMode, wide, responseCount, onViewMode, theme, isDark }) {
  useLocale();
  const modes = [['raw', tr('原始收发')], ['transactions', tr('命令响应')]];
  if (wide) modes.push(['desk', tr('并排查看')]);
  const activeStyle = isDark ? 'bg-emerald-500/15 text-emerald-300' : 'bg-emerald-50 text-emerald-800';
  return <div role="group" aria-label={label} className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-slate-400/20 p-0.5">
    {modes.map(([value, name]) => <button key={value} type="button" aria-pressed={viewMode === value}
      onClick={() => onViewMode(value)} className={`rounded-md px-2.5 py-1.5 text-xs focus-visible:outline-2 focus-visible:outline-emerald-500 ${value === 'desk' ? 'serial-wide-only' : ''} ${viewMode === value ? activeStyle : theme.textMuted}`}>
      {name}{value === 'transactions' && responseCount > 0 ? ` ${responseCount}` : ''}
    </button>)}
  </div>;
}
