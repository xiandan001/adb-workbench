import { useEffect, useRef, useState } from 'react';
import { Pencil, Plus, TerminalSquare, X } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';
import { moveTerminal, orderedTerminals, terminalShortcut } from '../../shared/sshWorkspaceView.js';

export default function SshTerminalTabs({ terminals, selectedId, onSelect, onAction, busy, connected, theme, titleFor, children }) {
  useLocale();
  const [order, setOrder] = useState([]);
  const [names, setNames] = useState({});
  const [editing, setEditing] = useState(null);
  const [dropTarget, setDropTarget] = useState('');
  const drag = useRef('');
  const pane = useRef(null);
  const items = orderedTerminals(terminals, order);
  const ids = items.map(item => item.id);
  const title = item => names[item.id] || titleFor(item);
  const select = terminalId => {
    onSelect(terminalId);
    requestAnimationFrame(() => {
      if (!pane.current || pane.current.querySelector('[data-ssh-rename]') || !pane.current.getClientRects().length) return;
      pane.current.querySelector('[data-ssh-pty]:not([hidden]) .xterm-helper-textarea')?.focus({ preventScroll:true });
    });
  };
  useEffect(() => {
    pane.current?.querySelector('[role="tab"][aria-selected="true"]')?.scrollIntoView({ block:'nearest', inline:'nearest' });
  }, [selectedId, order]);
  const startRename = item => setEditing({ id:item.id, value:title(item) });
  const finishRename = () => {
    if (editing) setNames(previous=>({ ...previous, [editing.id]:editing.value.trim() }));
    setEditing(null);
  };
  const keyDown = event => {
    if (editing || event.target.closest('dialog') || event.nativeEvent.isComposing) return;
    const key = terminalShortcut(event, ids, selectedId);
    if (key) { event.preventDefault(); event.stopPropagation(); select(key); }
  };
  const endDrag = () => { drag.current=''; setDropTarget(''); };
  return <section ref={pane} data-ssh-terminal-pane="" onKeyDownCapture={keyDown} aria-label={tr('SSH 多终端')}
    className={`flex h-full min-h-0 min-w-0 flex-col rounded-lg border ${theme.card}`}>
    <div className="ssh-terminal-strip flex min-w-0 shrink-0 items-center border-b border-slate-400/20">
      <div role="tablist" aria-label={tr('SSH 终端标签')} className="flex min-w-0 shrink overflow-x-auto">
        {items.map((item, index) => {
          const selected = item.id === selectedId;
          const label = title(item);
          return <div key={item.id} draggable={!editing} data-ssh-terminal-tab={item.id}
            onDragStart={e=>{drag.current=item.id;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('application/x-ssh-tab','tab');}}
            onDragOver={e=>{if(drag.current){e.preventDefault();e.dataTransfer.dropEffect='move';setDropTarget(item.id);}}}
            onDrop={e=>{if(!drag.current)return;e.preventDefault();setOrder(moveTerminal(ids,drag.current,item.id));endDrag();}}
            onDragEnd={endDrag} className={`group flex shrink-0 items-center border-r border-slate-400/15 px-1
              ${selected?'bg-emerald-500/10 shadow-[inset_0_-2px_0_#10b981]':theme.textMuted}
              ${dropTarget===item.id?'bg-emerald-500/25':''}`}>
            {editing?.id===item.id ? <input autoFocus data-ssh-rename="" maxLength={48} aria-label={tr('终端名称')} className={`my-1 w-36 rounded border px-2 py-1 text-xs ${theme.input}`}
              onFocus={e=>e.target.select()} value={editing.value} onChange={e=>setEditing({...editing,value:e.target.value})}
              onKeyDown={e=>{if(e.nativeEvent.isComposing)return;if(e.key==='Escape'||e.key==='Enter'){e.preventDefault();e.stopPropagation();if(e.key==='Escape')setEditing(null);else finishRename();}}}
              onBlur={finishRename} /> : <>
              <button type="button" role="tab" aria-selected={selected} onClick={()=>select(item.id)} onDoubleClick={()=>startRename(item)}
                onKeyDown={e=>{
                  if(e.key==='F2'){e.preventDefault();startRename(item);return;}
                  if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
                  e.preventDefault();
                  const other=ids[(index+(e.key==='ArrowLeft'?-1:1)+ids.length)%ids.length];
                  if(e.shiftKey)setOrder(moveTerminal(ids,item.id,other));else select(other);
                }}
                title={label+' · '+tr('双击重命名，拖动排序，Ctrl+Tab 切换终端')}
                className="inline-flex min-h-9 items-center gap-1.5 px-2 text-xs">
                <TerminalSquare size={14} className={selected?'text-emerald-500':''}/>
                <span className="max-w-40 truncate">{label}</span>
                {item.status==='closed' && tr('（已结束）')}
              </button>
              {selected && <button type="button" onClick={()=>startRename(item)} aria-label={tr('重命名终端')} title={tr('重命名终端')}
                className="ssh-rename-terminal rounded p-1 hover:bg-current/10"><Pencil size={12}/></button>}
              <button type="button" aria-label={tr('关闭 SSH 终端 {0}',{0:label})} title={tr('只关闭该终端，不影响文件传输')}
                disabled={Boolean(busy)} onClick={()=>onAction(item.id)} className="ssh-close-terminal rounded p-1 hover:bg-current/10 disabled:opacity-40"><X size={13}/></button>
            </>}
          </div>;
        })}
      </div>
      <button type="button" aria-label={tr('新建 SSH 终端')} title={tr('在当前主机新建终端')} disabled={!connected || Boolean(busy)}
        onClick={()=>onAction()} className="mx-1 shrink-0 rounded-md p-2 hover:bg-current/10 disabled:opacity-40"><Plus size={15}/></button>
      <div data-ssh-toolbar-slot="" />
    </div>
    {children}
  </section>;
}
