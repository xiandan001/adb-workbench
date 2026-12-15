import { ChevronRight, File, Folder, Link2, Loader2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { tr, useLocale } from '../../shared/i18n.js';
import { DIRECTORY_ROW_HEIGHT as height, directoryIndent, revealDirectoryLevel, windowRange } from '../../shared/sshDirectoryView.js';

function hint(kind) {
  if (kind === 'loading') return tr('正在读取目录…');
  if (kind === 'limit') return tr('层级较深，请在路径栏打开该目录');
  if (kind === 'hidden') return tr('隐藏项已折叠');
  if (kind === 'no-match') return tr('当前目录没有匹配项');
  return tr('空目录');
}

export default function SshDirectoryList({ rows, selected, nodes, expanded, onSelect, onMenu, theme, fallback }) {
  useLocale();
  const scroll = useRef(null), pending = useRef(null);
  const opening = useRef(null);
  const [top,setTop] = useState(0), [size,setSize] = useState(360);
  const {start,end} = windowRange(rows.length,top,size);
  useLayoutEffect(() => {
    const target = scroll.current;
    let previousWidth = target.clientWidth, previousHeight = target.clientHeight;
    const observe = new ResizeObserver(() => {
      const width = target.clientWidth, viewport = target.clientHeight;
      if (!width || !viewport) return;
      setSize(viewport);
      if (width < previousWidth || viewport < previousHeight) {
        const top = target.scrollTop;
        for (const row of target.querySelectorAll('[role="treeitem"][aria-selected="true"]')) {
          const y = Number(row.dataset.sshIndex) * height;
          if (y + height <= top || y >= top + previousHeight) continue;
          if (viewport < previousHeight && y + height > top + viewport) target.scrollTop = y + height - viewport;
          if (width < previousWidth) target.scrollLeft = revealDirectoryLevel(target.scrollLeft, width, Number(row.getAttribute('aria-level')) - 1);
          break;
        }
      }
      previousWidth = width;
      previousHeight = viewport;
    });
    observe.observe(target);
    return () => observe.disconnect();
  },[]);
  useLayoutEffect(() => {
    const item=opening.current;
    if (!item || !expanded[item.path]) return;
    const target=scroll.current;
    target.scrollLeft=revealDirectoryLevel(target.scrollLeft,target.clientWidth,item.depth+1);
    opening.current=null;
  },[expanded]);
  useLayoutEffect(() => {
    const index=pending.current;
    if (index===null) return;
    const target=scroll.current.querySelector('[data-ssh-index="'+index+'"]');
    if (target) {
      const tree=scroll.current;
      tree.scrollLeft=revealDirectoryLevel(tree.scrollLeft,tree.clientWidth,rows[index].depth);
      target.focus({ preventScroll:true }); pending.current=null;
    }
  },[top,rows]);
  const focus = (event,index,item) => {
    if (event.key==='ContextMenu' || (event.shiftKey && event.key==='F10')) { onMenu(event,item); return; }
    const page=Math.max(1,Math.floor(size/height));
    const keys={ ArrowUp:index-1, ArrowDown:index+1, Home:0, End:rows.length-1, PageUp:index-page, PageDown:index+page };
    if (!Object.hasOwn(keys,event.key)) return;
    event.preventDefault();
    let next=Math.min(rows.length-1,Math.max(0,keys[event.key]));
    const direction=event.key==='End' || event.key==='PageDown' ? -1 : event.key==='Home' || event.key==='PageUp' ? 1 : Math.sign(next-index);
    if (next===index) return;
    while (rows[next]?.hint) next+=direction;
    if (!rows[next]) return;
    const target=scroll.current;
    if (event.shiftKey) onSelect(rows[next],event);
    if (next*height<target.scrollTop) target.scrollTop=next*height;
    else if ((next+1)*height>target.scrollTop+size) target.scrollTop=(next+1)*height-size;
    target.scrollLeft=revealDirectoryLevel(target.scrollLeft,target.clientWidth,rows[next].depth);
    const button=target.querySelector('[data-ssh-index="'+next+'"]');
    if (button) button.focus({preventScroll:true});
    else pending.current=next;
    setTop(target.scrollTop);
  };
  return <div role="tree" aria-label={tr('SSH 文件树')} aria-multiselectable="true" ref={scroll}
    onContextMenu={event=>onMenu(event,null)} onScroll={event=>setTop(event.currentTarget.scrollTop)}
    className="min-h-0 flex-1 overflow-auto px-1" style={{overflowAnchor:'none'}}>
    {fallback ? <p className={`p-3 text-xs ${theme.textMuted}`}>{fallback}</p> :
      <div style={{width:'max-content',minWidth:'100%',paddingTop:start*height,paddingBottom:(rows.length-end)*height,transitionProperty:'none'}}>
        {rows.slice(start,end).map((item,i)=>{
          const indent=directoryIndent(item.depth);
          if (item.hint) return <div key={'hint:'+item.path} className={`flex items-center gap-2 truncate text-xs ${theme.textMuted}`} style={{height,paddingLeft:indent}} title={hint(item.hint)}>
            {item.hint==='loading' && <Loader2 size={12} className="shrink-0 animate-spin"/>}<span className="truncate">{hint(item.hint)}</span>
          </div>;
          const folder=item.type==='directory';
          const Icon=folder?Folder:item.type==='symlink'?Link2:File;
          const chosen=selected.has(item.path);
          return <button key={item.path} type="button" role="treeitem" aria-level={item.depth+1} aria-selected={chosen}
            aria-expanded={folder?Boolean(expanded[item.path]):undefined} data-ssh-index={start+i} title={item.path}
            onContextMenu={event=>onMenu(event,item)} onKeyDown={event=>focus(event,start+i,item)} onClick={event=>{
              opening.current=folder && !expanded[item.path] && !event.ctrlKey && !event.metaKey && !event.shiftKey ? item : null;
              onSelect(item,event);
            }}
            style={{height,paddingLeft:indent}} className={`relative flex w-full min-w-0 items-center gap-2 rounded-md pr-2 text-left text-xs focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-emerald-500 ${chosen?'bg-emerald-500/15':'hover:bg-slate-400/10'}`}>
            {/* Retain a smaller depth step for ancestors scrolled past the left edge. */}
            <span className="sticky flex h-full shrink-0 items-center gap-2" style={{left:indent/4}}>
              {item.depth>0 && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 border-l border-slate-400/20" style={{left:-10}}/>}
              {folder?<ChevronRight size={12} className={`shrink-0 ${theme.textMuted} ${expanded[item.path]?'rotate-90':''}`}/>:<span className="w-3 shrink-0"/>}
              <Icon size={15} className={`shrink-0 ${folder?'text-amber-500':theme.textMuted}`}/>
              <span className="shrink-0 whitespace-nowrap" data-ssh-entry-name="">{item.name}</span>
            </span>
            {nodes[item.path]?.loading && <Loader2 size={12} className="ml-auto shrink-0 animate-spin"/>}
          </button>;
        })}
      </div>}
  </div>;
}
