import { tr, useLocale } from '../shared/i18n';
import { useRef, useState } from 'react';
import { BookmarkPlus, Trash2, X } from 'lucide-react';
import { deleteLogPreset, normalizeLogFilter, readLogPresets, saveLogPreset } from '../shared/logWorkspace';
import SelectMenu from './SelectMenu';

export default function LogFilterPresets({ filter, buffers, onApply, isDark }) {
  useLocale();
  const [presets, setPresets] = useState(() => {
    try { return readLogPresets(localStorage); } catch { return []; }
  });
  const [selection, setSelection] = useState(null);
  const [name, setName] = useState(null);
  const [message, setMessage] = useState('');
  const trigger = useRef(null);
  // A live capture can apply filters without changing its active buffers.
  const selected = selection && JSON.stringify(selection.filter) === JSON.stringify(normalizeLogFilter(filter)) ? selection : null;

  function apply(id) {
    const preset = presets.find(item => item.id === id);
    if (!preset) return;
    onApply(preset);
    setSelection(preset);
    setMessage('');
  }

  function finish(status = '') {
    setName(null);
    setMessage(status);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }

  function save(event) {
    event.preventDefault();
    try {
      const id = crypto.randomUUID();
      const next = saveLogPreset(localStorage, presets, { name, filter, buffers }, id);
      setPresets(next);
      setSelection(next.at(-1));
      finish(tr('已保存当前过滤条件和日志缓冲区'));
    } catch (error) { setMessage(error.message); }
  }

  function remove() {
    try {
      setPresets(deleteLogPreset(localStorage, presets, selected.id));
      setSelection(null);
      finish(tr('已删除预设，当前过滤条件不变'));
    } catch (error) { setMessage(tr("删除失败：{0}", { 0: error.message })); }
  }

  return (
    <div className="wb-compact min-w-0 space-y-2 text-xs">
      {name === null ? <div className="flex items-center gap-2">
        <span className="shrink-0 font-medium">{tr('常用过滤')}</span>
        {!!presets.length && <SelectMenu
          ariaLabel={tr('常用过滤')} value={selected?.id || ''} onChange={apply} isDark={isDark}
          compact className="min-w-0 flex-1" placeholder={tr('选择已保存的预设')}
          options={presets.map(item => ({ value: item.id, label: item.name }))}
        />}
        <button type="button" ref={trigger} aria-label={tr('保存当前配置')} title={tr('保存当前配置')}
          className={presets.length ? 'wb-icon-btn wb-ghost' : 'wb-btn wb-ghost ms-auto'}
          onClick={() => { setMessage(''); setName(''); }}>
          <BookmarkPlus size={14} />{!presets.length && tr('保存当前配置')}
        </button>
        {selected && <button type="button" aria-label={tr('删除选中的过滤预设')} title={tr('删除选中的过滤预设')}
          onClick={remove} className="wb-icon-btn wb-ghost"><Trash2 size={14} /></button>}
      </div> : <form className="flex items-center gap-2" onSubmit={save} onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault(); event.stopPropagation(); finish();
      }}>
        <input autoFocus value={name} maxLength={40} onChange={event => { setMessage(''); setName(event.target.value); }}
          placeholder={tr('新预设名称')} aria-label={tr('新过滤预设名称')} className="wb-field min-w-0 flex-1" />
        <button type="submit" className="wb-btn wb-primary" disabled={!name.trim()}>{tr('保存')}</button>
        <button type="button" aria-label={tr('取消')} title={tr('取消')} onClick={() => finish()} className="wb-icon-btn wb-ghost"><X size={14}/></button>
      </form>}
      {message && <p role="status" className="break-words text-[var(--control-muted)]">{message}</p>}
    </div>
  );
}
