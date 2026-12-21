import { tr, useLocale } from '../shared/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Command, Keyboard, Plus, RotateCcw, Search, Trash2, X, PanelRightOpen } from 'lucide-react';
import { isDarkTheme } from '../shared/theme';
import SelectMenu from './SelectMenu';
import { filterSearchItems, selectedSearchIndex } from '../shared/workbenchSearch';
import { linkKinds } from '../shared/deskBook.js';
import { readApplications } from '../shared/applicationPicker.js';
import {
  COMMAND_ACTIONS,
  DEFAULT_COMMAND_SHORTCUT,
  actionLabel,
  eventToCommandShortcut,
  formatCommandShortcut
} from '../data/globalCommands';

function GlobalCommandPalette({ open, commands, theme, onClose, onRun, device, loading = false, error = '' }) {
  const locale = useLocale();
  const isDark = isDarkTheme(theme);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState({});
  const deviceId=device?.id,generation=device?.generation,online=device?.status==='device';
  const [activeId, setActiveId] = useState(null);
  const resultsRef = useRef(null);
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const text = isDark ? 'text-[#E8EAED]' : 'text-slate-800';
  const muted = isDark ? 'text-[#9AA0A6]' : 'text-slate-500';

  useEffect(()=>{
    const api=window.electronAPI;
    if(!open||!api||!query.trim())return;
    let current=true;
    const receive=(group,rows)=>{
      if(!current||!Array.isArray(rows))return;
      setMatches(prev=>({...prev,[group]:{query,rows}}));
    };
    const timer=setTimeout(()=>{
      if(online)readApplications(api,{id:deviceId,generation,status:'device'}).then(items=>{
        if(!current)return;
        const terms=query.trim().toLocaleLowerCase().split(/\s+/u);
        receive('apps',items.filter(item=>{
          const text=(item.label+' '+item.packageName).toLocaleLowerCase();
          return terms.every(word=>text.includes(word));
        }).map(item=>({id:'package:'+deviceId+':'+item.packageName,group:tr('应用'),title:item.label,
          description:item.packageName+' · '+deviceId,destination:{kind:'application',id:deviceId,name:item.packageName,generation}})));
      }).catch(()=>{});
      if(query.trim().length<2)return;
      api.deskFindTurns?.(query).then(rows=>receive('answers',rows.map(row=>({id:'answer:'+row.id+':'+row.turnId,
        group:tr('对话')+' · '+row.number,title:row.title,description:row.snippet,
        destination:{kind:'history',id:row.id,focusTurn:row.turnId}})))).catch(()=>{});
      api.deskFindLogs?.(query).then(rows=>receive('logs',rows.map(row=>({id:'log:'+row.id+':'+row.line,
        group:tr('日志会话'),title:row.title+' · L'+row.line,description:row.snippet,
        destination:{kind:'saved-log',id:row.id,line:row.line}})))).catch(()=>{});
    },260);
    return ()=>{current=false;clearTimeout(timer);void api.deskFindTurns?.('').catch(()=>{});void api.deskFindLogs?.('').catch(()=>{});};
  },[query,open,deviceId,generation,online,locale]);
  const filtered = useMemo(() => {
    void locale;
    const normal=filterSearchItems(commands, query);
    const group=k=>matches[k]?.query===query?matches[k].rows:[];
    const apps=group('apps').filter(r=>online&&r.destination.id===deviceId&&r.destination.generation===generation);
    const deep=[...apps.slice(0,8),...group('answers'),...group('logs'),...apps.slice(8)];
    const seen=new Set();
    return [...normal.slice(0,5),...deep,...normal.slice(5)].filter(row=>!seen.has(row.id)&&seen.add(row.id)).slice(0,60);
  }, [commands, query, locale, matches,deviceId,generation,online]);
  const selectedIndex = selectedSearchIndex(filtered, activeId);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    inputRef.current?.focus();
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, [open]);
  useEffect(() => {
    if (open) resultsRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, selectedIndex, query]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'Tab') {
        const controls = [...(dialogRef.current?.querySelectorAll('input, button:not([tabindex="-1"])') || [])];
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  const runCommand = (command) => {
    onRun(command);
    setQuery('');
    setActiveId(null);
    onClose();
  };

  const onInputKeyDown = (event) => {
    if (event.isComposing) return;
    if (event.key === 'Enter' && event.altKey && linkKinds.includes(filtered[selectedIndex]?.destination?.kind)) {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent('workbench:link',{detail:filtered[selectedIndex]}));
      onClose();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveId(filtered[Math.min(selectedIndex + 1, Math.max(filtered.length - 1, 0))]?.id ?? null);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveId(filtered[Math.max(selectedIndex - 1, 0)]?.id ?? null);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (filtered[selectedIndex]) runCommand(filtered[selectedIndex]);
    }
  };

  return (
    <div className="fixed inset-0 z-[220] bg-black/55 backdrop-blur-sm flex items-start justify-center px-4 pt-[12vh]" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={tr('搜索功能、设置和报告')}
        className={`w-full max-w-2xl rounded-xl border shadow-2xl overflow-hidden ${isDark ? 'bg-[#202124] border-[#3E4145]' : 'bg-white border-slate-200'}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className={`px-4 py-3 border-b flex items-center gap-3 ${isDark ? 'border-[#3E4145]' : 'border-slate-200'}`}>
          <Command size={18} className="text-emerald-400" />
          <div className="relative flex-1">
            <Search size={16} className={`absolute left-0 top-1/2 -translate-y-1/2 ${muted}`} />
            <input
              ref={inputRef}
              role="combobox"
              aria-expanded="true"
              aria-controls="workbench-search-results"
              aria-activedescendant={selectedIndex >= 0 ? `workbench-search-result-${selectedIndex}` : undefined}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveId(null);
              }}
              onKeyDown={onInputKeyDown}
              aria-label={tr('搜索功能、设置和报告')}
              placeholder={tr('搜索功能、设置和报告')}
              className={`w-full pl-7 pr-3 py-2 bg-transparent outline-none text-sm ${text}`}
            />
          </div>
          <button aria-label={tr('关闭')} onClick={onClose} className={`p-1.5 rounded-lg ${isDark ? 'hover:bg-[#3E4145] text-[#9AA0A6]' : 'hover:bg-slate-100 text-slate-500'}`}>
            <X size={18} />
          </button>
        </div>

        {loading && <p role="status" className={`px-4 py-2 text-xs ${muted}`}>{tr('正在读取本地报告和历史…')}</p>}
        {error && <p role="status" className="px-4 py-2 text-xs text-amber-600">{error}</p>}
        <div ref={resultsRef} id="workbench-search-results" role="listbox" aria-label={tr('搜索结果')} className="max-h-[56vh] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className={`py-10 text-center text-sm ${muted}`}>{tr("未找到命令")}</div>
          ) : filtered.map((command, index) => (
            <button
              key={command.id}
              type="button"
              role="option"
              id={`workbench-search-result-${index}`}
              tabIndex={-1}
              aria-selected={selectedIndex === index}
              onMouseMove={() => setActiveId(command.id)}
              onClick={event => {
                if(event.target.closest('[data-detail-action]')){
                  window.dispatchEvent(new CustomEvent('workbench:link',{detail:command}));onClose();
                }else runCommand(command);
              }}
              onContextMenu={event=>{
                if(!linkKinds.includes(command.destination?.kind))return;
                event.preventDefault();
                window.dispatchEvent(new CustomEvent('workbench:link',{detail:command}));onClose();
              }}
              className={`w-full text-left rounded-lg px-3 py-3 flex items-center justify-between gap-3 transition-colors ${
                selectedIndex === index
                  ? isDark ? 'bg-[#3E4145]' : 'bg-emerald-50'
                  : isDark ? 'hover:bg-[#2D2F33]' : 'hover:bg-slate-50'
              }`}
            >
              <span className="min-w-0 flex-1">
                <span className={`block text-sm font-semibold truncate ${text}`}>{command.title}</span>
                <span className={`block text-xs mt-0.5 truncate ${muted}`}>{command.description || actionLabel(command.action)}</span>
              </span>
              <span className={`shrink-0 text-[11px] px-2 py-1 rounded-full ${isDark ? 'bg-[#202124] text-[#9AA0A6]' : 'bg-white text-slate-500 border border-slate-200'}`}>
                {tr(command.group) || tr("命令")}
              </span>
              {linkKinds.includes(command.destination?.kind)&&<span data-detail-action="" title={tr('查看详情')+' · Alt + Enter'}
                className="shrink-0 p-1.5 hover:text-emerald-500"><PanelRightOpen size={15}/></span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function GlobalCommandSettings({ settings, theme, onChange }) {
  useLocale();
  const isDark = isDarkTheme(theme);
  const [draft, setDraft] = useState({ title: '', description: '', action: COMMAND_ACTIONS[0].value });
  const [recordingShortcut, setRecordingShortcut] = useState(false);
  const text = isDark ? 'text-[#E8EAED]' : 'text-slate-700';
  const muted = isDark ? 'text-[#9AA0A6]' : 'text-[#9AA0A6]';
  const field = 'wb-field';
  const customCommands = Array.isArray(settings.customCommands) ? settings.customCommands : [];
  const shortcutLabel = formatCommandShortcut(settings.shortcut);

  const update = useCallback((patch) => onChange({ ...settings, ...patch }), [onChange, settings]);
  const addCommand = () => {
    const title = draft.title.trim();
    if (!title) return;
    const next = {
      id: `custom-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      title,
      description: draft.description.trim(),
      action: draft.action,
      group: tr("自定义")
    };
    update({ customCommands: [...customCommands, next] });
    setDraft({ title: '', description: '', action: COMMAND_ACTIONS[0].value });
  };
  const removeCommand = (id) => {
    update({ customCommands: customCommands.filter(command => command.id !== id) });
  };

  useEffect(() => {
    if (!recordingShortcut) return undefined;
    const onKeyDown = (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        setRecordingShortcut(false);
        return;
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        update({ shortcut: null });
        setRecordingShortcut(false);
        return;
      }
      const shortcut = eventToCommandShortcut(event);
      if (!shortcut) return;
      update({ shortcut });
      setRecordingShortcut(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingShortcut, update]);

  return (
    <div className={`mb-6 p-4 rounded-xl border ${isDark ? 'bg-[#202124] border-[#3E4145]' : 'bg-slate-50 border-slate-200'}`}>
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className={`font-semibold ${text}`}>{tr("全局命令面板")}</div>
          <div className={`text-xs mt-1 ${muted}`}>{tr("通过自定义快捷键打开，可添加常用命令")}</div>
        </div>
        <label className="relative inline-flex items-center cursor-pointer">
          <input
            type="checkbox"
            checked={settings.enabled !== false}
            onChange={(event) => update({ enabled: event.target.checked })}
            className="sr-only peer"
          />
          <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-emerald-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500"></div>
        </label>
      </div>

      <div className={`mt-4 rounded-lg border p-3 ${isDark ? 'border-[#3E4145] bg-[#2D2F33]' : 'border-slate-200 bg-white'}`}>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <div className={`text-sm font-medium flex items-center gap-2 ${text}`}>
              <Keyboard size={15} className="text-emerald-400" />{tr("打开快捷键")}</div>
            <div className={`mt-1 text-xs ${muted}`}>{tr("需要包含 Ctrl / Alt / Shift / Win 中至少一个组合键；录制时 Esc 取消，Backspace 清除。")}</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setRecordingShortcut(true)}
              className="wb-btn min-w-[132px]" aria-pressed={recordingShortcut}
            >
              {recordingShortcut ? tr("按下组合键...") : shortcutLabel}
            </button>
            <button
              type="button"
              onClick={() => update({ shortcut: { ...DEFAULT_COMMAND_SHORTCUT } })}
              className="wb-icon-btn"
              title={tr("恢复默认 Ctrl+K")}
            >
              <RotateCcw size={15} />
            </button>
            <button
              type="button"
              onClick={() => update({ shortcut: null })}
              className="wb-btn"
            >{tr("清除")}</button>
          </div>
        </div>
      </div>

      <div className="grid lg:grid-cols-[1fr_1fr_220px_auto] gap-2 mt-4">
        <input
          value={draft.title}
          onChange={(event) => setDraft(prev => ({ ...prev, title: event.target.value }))}
          placeholder={tr("命令名称")}
          className={field}
        />
        <input
          value={draft.description}
          onChange={(event) => setDraft(prev => ({ ...prev, description: event.target.value }))}
          placeholder={tr("描述")}
          className={field}
        />
        <div><label htmlFor="global-command-action" className="sr-only">{tr("命令操作")}</label><SelectMenu
          id="global-command-action"
          value={draft.action}
          onChange={action => setDraft(prev => ({ ...prev, action }))}
          isDark={isDark}
          options={COMMAND_ACTIONS}
        /></div>
        <button
          type="button"
          onClick={addCommand}
          className="wb-btn wb-primary"
        >
          <Plus size={15} />{tr("添加")}</button>
      </div>

      {customCommands.length > 0 && (
        <div className="mt-4 space-y-2">
          {customCommands.map(command => (
            <div key={command.id} className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 ${isDark ? 'border-[#3E4145] bg-[#2D2F33]' : 'border-slate-200 bg-white'}`}>
              <div className="min-w-0">
                <div className={`text-sm font-medium truncate ${text}`}>{command.title}</div>
                <div className={`text-xs truncate ${muted}`}>{command.description || actionLabel(command.action)}</div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs text-emerald-400 flex items-center gap-1"><Check size={13} />{tr("已启用")}</span>
                <button onClick={() => removeCommand(command.id)} className={`p-1.5 rounded-lg ${isDark ? 'hover:bg-[#3E4145] text-[#9AA0A6]' : 'hover:bg-slate-100 text-slate-500'}`}>
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default GlobalCommandPalette;
