import { useId } from 'react';
import { tr, useLocale } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import SelectMenu from './SelectMenu.jsx';
import './WorkbenchTabs.css';

export default function SettingsSoftwareDirectory({ sections, active, select, theme }) {
  useLocale();
  const id = useId();
  const label = tr('设置项目');
  const dark = isDarkTheme(theme);
  return (
    <>
      <nav aria-label={label} className="preferences-software-directory workbench-tabs" data-dark={dark}>
        <p className={`px-3 pt-2 pb-1.5 text-xs font-medium ${theme.textMuted}`}>{label}</p>
        {sections.map(item => {
          const { id, label: title, icon: Icon } = item;
          return (
            <button key={id} type="button" aria-controls={id} aria-current={active === id ? 'true' : undefined}
              onClick={() => select(id)}>
              <Icon aria-hidden="true" />
              <span>{title}</span>
            </button>
          );
        })}
      </nav>
      <div className={`preferences-software-select flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 ${theme.card}`}>
        <label htmlFor={id} className={`text-sm ${theme.textMuted}`}>{label}</label>
        <SelectMenu id={id} ariaLabel={label} value={active} onChange={select} isDark={dark}
          className="min-w-36 flex-1" options={sections.map(item => ({value:item.id, label:item.label}))} />
      </div>
    </>
  );
}
