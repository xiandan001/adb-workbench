import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown, Clock3, Plug, Search, Server, X } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';

const destination = profile => profile.username + '@' + profile.host + ':' + profile.port;

export default function SshHostPicker({ profiles, profile, memory, onSearch, onSelect, onConnect, connecting, theme }) {
  useLocale();
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState('');
  const listId = useId();
  const box = useRef(null);
  const input = useRef(null);
  const selected = profiles.find(item=>item.id===cursor) || profiles[0];
  const label = profile ? profile.name + '  ·  ' + destination(profile) : '';
  useEffect(()=>{
    if (!open) return;
    const close = event => { if (!box.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown',close);
    return () => document.removeEventListener('pointerdown',close);
  },[open]);
  useEffect(()=>{
    if (open && selected) {
      const option = document.getElementById(listId+'-'+selected.id);
      option?.scrollIntoView({ block:'nearest' });
    }
  },[open,selected,listId]);
  const choose = (item,connect=false) => {
    setOpen(false); setCursor(item.id);
    if (!connect) onSelect(item.id);
    input.current?.blur();
    if (connect) void onConnect(item);
  };
  const keyDown = event => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.stopPropagation(); event.preventDefault();
      if (memory.search) { onSearch(''); setCursor(''); }
      else { setOpen(false); input.current.blur(); }
    }
    if (!profiles.length) return;
    if (event.key === 'Enter' && selected && open) {
      event.preventDefault(); choose(selected);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const index=profiles.findIndex(item=>item.id===selected?.id);
      setCursor(profiles[(index+(event.key==='ArrowUp'?-1:1)+profiles.length)%profiles.length].id);
      setOpen(true);
    }
  };
  return <div ref={box} className="ssh-host-picker relative min-w-0 flex-1"
    onBlur={e=>{if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);}}>
    <Search size={15} aria-hidden="true" className={`pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 ${theme.textMuted}`} />
    <input ref={input} role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={open?listId:undefined}
      aria-activedescendant={open && selected?listId+'-'+selected.id:undefined} aria-label={tr('搜索 SSH 名称或主机')}
      placeholder={tr('搜索 SSH 名称或主机')} maxLength={200} autoComplete="off" spellCheck={false} title={label}
      className={`h-9 w-full min-w-0 truncate rounded-lg border pl-9 pr-10 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 ${theme.input}`}
      value={open?memory.search:label || memory.search} onFocus={()=>{setCursor(profile?.id || '');setOpen(true);}}
      onClick={()=>setOpen(true)} onKeyDown={keyDown} onChange={e=>{onSearch(e.target.value);setCursor('');setOpen(true);}} />
    <button type="button" tabIndex={-1} aria-label={open && memory.search ? tr('清空搜索') : tr('已保存 SSH 连接')}
      onMouseDown={e=>e.preventDefault()} onClick={()=>{
        if (open && memory.search) { onSearch(''); setCursor(''); input.current.focus(); }
        else if (open) { setOpen(false); input.current.blur(); }
        else input.current.focus();
      }} className={`absolute right-1 top-1/2 -translate-y-1/2 rounded p-1.5 hover:bg-current/10 ${theme.textMuted}`}>
      {open && memory.search?<X size={14}/>:<ChevronDown size={15}/>}
    </button>
    {open && <div id={listId} role="listbox" aria-label={tr('已保存 SSH 连接')}
      className={`absolute left-0 top-full z-40 mt-1 max-h-[min(42vh,360px)] w-full overflow-y-auto rounded-xl border p-1.5 shadow-xl ${theme.card}`}>
      {!profiles.length && <p className={`px-3 py-4 text-sm ${theme.textMuted}`}>{memory.search.trim()?tr('没有匹配的 SSH 连接'):tr('暂无连接，点击新建连接')}</p>}
      {profiles.map(item=><div key={item.id} id={listId+'-'+item.id} role="option" aria-selected={profile?.id===item.id}
        className={`flex min-w-0 items-center gap-1 rounded-lg p-1 ${selected?.id===item.id?'bg-emerald-500/10':'hover:bg-current/5'}`}>
        <button type="button" tabIndex={-1} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(item)}
          className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-left" title={destination(item)}>
          {memory.recentIds.includes(item.id)?<Clock3 size={15} aria-label={tr('最近')} className="shrink-0 text-emerald-500"/>:<Server size={15} className={`shrink-0 ${theme.textMuted}`}/>}
          <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{item.name}</span>
            <span className={`block truncate text-xs ${theme.textMuted}`}>{destination(item)}</span></span>
          {profile?.id===item.id && <Check size={14} className="shrink-0 text-emerald-500"/>}
        </button>
        <button type="button" disabled={connecting} tabIndex={-1} aria-label={tr('连接到 {0}',{0:item.name})} title={tr('连接到 {0}',{0:item.name})}
          onMouseDown={e=>e.preventDefault()} onClick={()=>choose(item,true)}
          className="shrink-0 rounded-md p-2 text-emerald-500 hover:bg-emerald-500/10 disabled:opacity-40"><Plug size={16}/></button>
      </div>)}
    </div>}
  </div>;
}
