import { Package, Settings, ShieldCheck } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { nextSettingsCategory, settingsCategories } from '../shared/settingsNavigation.js';
import './WorkbenchTabs.css';

const icons = { software: Settings, legal: ShieldCheck, version: Package };

export default function SettingsCategoryTabs({ active, onChange, isDark }) {
  useLocale();
  const descriptions = {
    software: tr('快捷命令、投屏与外观'),
    legal: tr('数据使用与开源许可'),
    version: tr('版本信息与软件更新'),
  };
  return (
    <div role="tablist" aria-label={tr('设置分类')} className="preferences-category-grid workbench-tabs" data-dark={isDark}>
      {settingsCategories().map(({ id, label }) => {
        const Icon = icons[id];
        const selected = active === id;
        return (
          <button key={id} id={`settings-tab-${id}`} type="button" role="tab" aria-label={label} aria-selected={selected}
            title={descriptions[id]} aria-description={descriptions[id]}
            aria-controls={`settings-panel-${id}`} tabIndex={selected ? 0 : -1}
            onClick={() => onChange(id)}
            onKeyDown={event => {
              const next = nextSettingsCategory(id, event.key);
              if (!next) return;
              event.preventDefault();
              onChange(next);
              event.currentTarget.ownerDocument.getElementById(`settings-tab-${next}`)?.focus({ preventScroll: true });
            }}>
            <Icon aria-hidden="true" />
            <span>{label}</span>
          </button>
        );
      })}
      <span className="preferences-category-detail" aria-hidden="true">{descriptions[active]}</span>
    </div>
  );
}
