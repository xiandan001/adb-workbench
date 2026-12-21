import { useId, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { filterVariants } from '../shared/ideVariants.js';
import WindowedDeviceList from './WindowedDeviceList.jsx';

export default function IdeVariantSelect({variants,value,disabled,onChange}){
  useLocale();
  const id=useId(),popup=useRef(null),trigger=useRef(null);
  const [query,search]=useState(''),[open,setOpen]=useState(false);
  const rows=open?filterVariants(variants,query):[];
  function pick(row){
    popup.current.hidePopover();
    if(row.name!==value)onChange(row.name);
    trigger.current.focus();
  }
  return <div className="ide-variant-field">
    <span>{tr('构建变体')} <small>{variants.length}</small></span>
    <button className="wb-select-trigger" ref={trigger} type="button" disabled={disabled}
      role="combobox" aria-controls={id} aria-haspopup="dialog" aria-expanded={open} aria-label={tr('构建变体')}
      popoverTarget={id} title={value}>
      <span className="ide-truncate">{value}</span><ChevronDown/>
    </button>
    <div ref={popup} id={id} popover="auto" className="ide-variant-pop" role="dialog"
      aria-label={tr('构建变体')} onToggle={e=>{
        const shown=e.currentTarget.matches(':popover-open');
        setOpen(shown);search('');
        if(shown)e.currentTarget.querySelector('input').focus();
      }}>
      <div className="ide-variant-search">
        <Search/>
        <input className="wb-field" type="search" value={query} aria-label={tr('搜索构建变体')} placeholder={tr('搜索构建变体')}
          onChange={event=>search(event.target.value)}
          onKeyDown={event=>{
            if(!rows.length||event.nativeEvent.isComposing)return;
            if(event.key==='Enter'){event.preventDefault();pick(rows[0]);}
            if(event.key==='ArrowDown'){event.preventDefault();popup.current.querySelector('[role=option]')?.focus();}
          }}/>
      </div>
      {open&&<WindowedDeviceList key={query} role="listbox" items={rows} itemHeight={36} itemKey={row=>row.name}
        className="ide-variant-options" empty={<p>{tr('没有匹配的变体')}</p>}>
        {row=><button type="button" role="option" aria-selected={row.name===value} onClick={()=>pick(row)} title={row.name}>
          <span className="ide-truncate">{row.name}</span>{row.name===value&&<Check/>}
        </button>}
      </WindowedDeviceList>}
    </div>
  </div>;
}
