import { Check } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

export default function LogBufferPicker({ options, selected, onChange, disabled, visible }) {
  useLocale();
  if (!visible) return null;
  return <div className="log-buffer-grid" role="group" aria-label={tr('选择日志类型（可多选）')}>
    {options.map(option => {
      const checked = selected.includes(option.id);
      return <button type="button" key={option.id} aria-pressed={checked} disabled={disabled}
        onClick={() => onChange(option.id)}>
        <span className="log-buffer-check">{checked && <Check size={12} strokeWidth={3}/>}</span>
        <span><strong>{option.label}</strong><small>{option.desc}</small></span>
      </button>;
    })}
  </div>;
}
