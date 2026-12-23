import { useState } from 'react';
import { Cable, CheckCheck, Clock3, Fingerprint, Gauge, GripVertical, Hand, Layers, MousePointer2, Network,
  Plus, ScanSearch, Search, TextCursorInput, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

const icons = { tap:MousePointer2, longPress:Fingerprint, input:TextCursorInput, swipe:Hand, delay:Clock3,
  assertText:CheckCheck, imageCompare:ScanSearch, rs232Query:Cable, ipControlQuery:Network, perfSnapshot:Gauge };

function categories() {
  return [
    [tr('常用步骤'), 'mint', ['delay','rs232Query','ipControlQuery','screenshot','shell']],
    [tr('交互操作'), 'blue', ['tap','longPress','swipe','input','keyevent']],
    [tr('等待与验收'), 'violet', ['waitText','assertText','waitLog','imageCompare','perfSnapshot','inspection']],
    [tr('应用与文件'), 'amber', ['installApk','launchApp','pushFile','externalScript']],
  ];
}

export default function TaskStepLibrary({ types, onAdd, onClose, floating, disabled, position, cancelInsert }) {
  useLocale();
  const [query, setQuery] = useState('');
  const search = query.toLowerCase().trim();
  const matches = new Map(types.filter(item =>
    [item.label,item.value,item.description].some(text => text.toLowerCase().includes(search))
  ).map(item => [item.value,item]));
  const groups = categories().map(([title,color,keys]) =>
    [title,color,keys.map(key => matches.get(key)).filter(Boolean)]).filter(([, ,rows]) => rows.length);
  return <aside className="wf-library" aria-label={tr('步骤库')}>
    <header className="wf-line">
      <Layers size={16}/><strong>{tr('步骤库')}</strong>
      <button type="button" className="wb-icon-btn wb-compact wb-ghost" onClick={onClose}
        title={tr('收起步骤库')} aria-label={tr('收起步骤库')}><X/></button>
    </header>
    <div className="wb-input-group wb-compact">
      <Search size={14}/><input type="search" autoFocus={floating} aria-label={tr('搜索步骤')} placeholder={tr('搜索步骤')}
        value={query} onChange={event=>setQuery(event.target.value)}
        onKeyDown={event=>{
          if(event.key==='Enter'&&!event.nativeEvent.isComposing && groups.length) {
            event.preventDefault();
            onAdd(groups[0][2][0].value);
          }
        }}/>
    </div>
    {position && <div className="wf-insert-hint wf-line" role="status">
      <span>{tr('插入步骤')} · {position}</span>
      <button type="button" className="wb-icon-btn wb-compact wb-ghost" title={tr('取消')} aria-label={tr('取消')}
        onClick={cancelInsert}><X/></button>
    </div>}
    <div className="wf-types">
      {groups.map(([title,color,rows])=><section key={title} data-color={color}>
        <h4>{title}</h4>
        {rows.map(item=>{
          const Icon=icons[item.value] || item.icon;
          return <button type="button" key={item.value} disabled={disabled} title={item.description}
            draggable={!disabled} data-step-type={item.value} onDragStart={event=>{
              event.dataTransfer.effectAllowed='copy';
              event.dataTransfer.setData('application/x-task-step-type',item.value);
            }} onClick={()=>onAdd(item.value)}>
            <span className="wf-type-icon"><Icon size={15}/></span>
            <span>{item.label}</span>
            <GripVertical className="wf-grip" size={14}/><Plus className="wf-plus" size={15}/>
          </button>;
        })}
      </section>)}
      {!groups.length&&<p className="wf-muted">{tr('没有匹配的步骤')}</p>}
    </div>
  </aside>;
}
