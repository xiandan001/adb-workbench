import { useMemo } from 'react';
import { Plus, Star } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { readIpFavorites } from '../shared/ipControlCommands.js';
import './SerialComposer.css';

export default function SerialFavorites({ network = false, items, revision, active, disabled, onFill, onAdd, canAdd }) {
  useLocale();
  const rows = useMemo(() => {
    if (!active) return [];
    if (!network) return items || [];
    // IP and COM commands must never fall back to each other's storage.
    void revision;
    try { return readIpFavorites(); } catch { return []; }
  }, [active, network, items, revision]);
  if (!rows.length && !canAdd) return null;
  return <div className="serial-favorites" role="group" aria-label={tr('常用命令')}>
    <Star size={14} aria-hidden="true"/>
    <div className="serial-favorites-items">
      {rows.map(row => <button type="button" key={row.id} disabled={disabled} data-command-shortcut={row.id}
        title={tr('{0} · {1} · 仅回填', { 0:row.name, 1:(row.mode || 'hex').toUpperCase() })}
        onClick={() => onFill(row)}>
        <span>{row.name}</span>
      </button>)}
    </div>
    {canAdd && <button type="button" className="wb-btn wb-compact wb-ghost" disabled={disabled}
      title={tr('保存常用命令')} aria-label={tr('保存常用命令')} onClick={onAdd}>
      <Plus size={14}/>{!rows.length && tr('保存常用命令')}
    </button>}
  </div>;
}
