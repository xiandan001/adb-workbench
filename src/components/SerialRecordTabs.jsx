import { tr, useLocale } from '../shared/i18n.js';
import './WorkbenchTabs.css';

export default function SerialRecordTabs({ label, viewMode, wide, responseCount, onViewMode, isDark }) {
  useLocale();
  const modes = [['raw', tr('原始收发')], ['transactions', tr('命令响应')]];
  if (wide) modes.push(['desk', tr('并排查看')]);
  return <div role="group" aria-label={label} className="workbench-tabs serial-tabs max-w-full" data-dark={isDark}>
    {modes.map(([value, name]) => <button key={value} type="button" aria-pressed={viewMode === value}
      onClick={() => onViewMode(value)} className={value === 'desk' ? 'serial-wide-only' : undefined}>
      {name}{value === 'transactions' && responseCount > 0 ? ` ${responseCount}` : ''}
    </button>)}
  </div>;
}
