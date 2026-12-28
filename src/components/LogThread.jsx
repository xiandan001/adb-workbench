import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

// Only visit rendered answer text. Never parse the model's response as HTML.
function findInThread(view, query) {
  const matches = [], needle = query.trim().toLowerCase();
  if (!needle || !view) return matches;
  const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode()) && matches.length < 2000;) {
    if (!node.parentElement?.getClientRects().length || node.parentElement.closest('button,[aria-hidden="true"]')) continue;
    const text = node.data.toLowerCase();
    for (let i=text.indexOf(needle); i>=0 && matches.length<2000;i=text.indexOf(needle,i+needle.length)) {
      if (i + needle.length > node.length) break;
      const range = new Range();
      range.setStart(node, i); range.setEnd(node, i+needle.length); matches.push(range);
    }
  }
  return matches;
}

export default function LogThread({findRef,children,active,initialQuery,revision,onMatch}) {
  useLocale();
  const box=useRef(null),body=useRef(null),input=useRef(null),following=useRef(true);
  const [behind,setBehind]=useState(false);
  const [query,setQuery]=useState(initialQuery || ''),[show,setShow]=useState(Boolean(initialQuery));
  useImperativeHandle(findRef,()=>()=>{setShow(true);input.current?.select();},[]);
  const [at,move]=useState(0),[count,setCount]=useState(0);
  const bottom=()=>{const el=box.current;if(el)el.scrollTop=el.scrollHeight;following.current=true;setBehind(false);};
  useLayoutEffect(()=>{
    if (!active) return;
    const el=box.current;
    if (following.current) el.scrollTop=el.scrollHeight;
    let raf;
    const observer=new ResizeObserver(()=>{
      cancelAnimationFrame(raf);
      raf=requestAnimationFrame(()=>{if(following.current && !show) el.scrollTop=el.scrollHeight;});
    });
    observer.observe(body.current);
    return ()=>{observer.disconnect();cancelAnimationFrame(raf);};
  },[active,show]);
  useEffect(()=>{
    if (!active) return;
    function key(e){
      if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='f' && !document.querySelector('dialog[open]')){
        e.preventDefault();setShow(true);input.current?.select();
      }
    }
    document.addEventListener('keydown',key);
    return ()=>document.removeEventListener('keydown',key);
  },[active]);
  useEffect(()=>{
    if (!show || !active) return;
    input.current?.focus();
  },[show,active]);
  useEffect(()=>{
    if(!show || !active) return;
    const timer=setTimeout(()=>{
      const matches=findInThread(body.current,query);
      setCount(matches.length);
      const selected=matches[at%matches.length];
      const match = selected?.startContainer.parentElement.closest('[data-log-turn]');
      onMatch(match ? Number(match.dataset.logTurn) : null);
      if(!selected)return;
      following.current=false;
      if (CSS.highlights && globalThis.Highlight) {
        CSS.highlights.set('log-thread-found',new Highlight(...matches));
        CSS.highlights.set('log-thread-current',new Highlight(selected));
      }
      const el=box.current;
      el.scrollTop += selected.getBoundingClientRect().top-el.getBoundingClientRect().top-el.clientHeight/3;
    },100);
    return ()=>{clearTimeout(timer);CSS.highlights?.delete('log-thread-found');CSS.highlights?.delete('log-thread-current');};
  },[at,query,show,active,revision,onMatch]);
  const jump=n=>{if(count)move((at+n+count)%count);};
  return <div className="log-thread">
    {show && <div className="wb-actions wb-compact px-3 py-1">
      <input className="wb-field flex-1 min-w-0" value={query} ref={input} placeholder={tr('搜索当前对话')}
        onChange={e=>{setQuery(e.target.value);move(0);}} onKeyDown={e=>{
          if(e.key==='Escape'){e.stopPropagation();setShow(false);}
          if(e.key==='Enter'&&!e.nativeEvent.isComposing)jump(e.shiftKey?-1:1);
        }}/>
      <span className="text-xs">{count?at%count+1:0}/{count}{count===2000?'+':''}</span>
      <button className="wb-icon-btn" aria-label={tr('上一条')} onClick={()=>jump(-1)} disabled={!count}><ArrowUp/></button>
      <button className="wb-icon-btn" aria-label={tr('下一条')} onClick={()=>jump(1)} disabled={!count}><ArrowDown/></button>
      <button className="wb-icon-btn" aria-label={tr('关闭')} onClick={()=>setShow(false)}><X/></button>
    </div>}

    <div ref={box} className="min-h-0 flex-1 overflow-y-auto" onWheel={e=>{if(e.deltaY<0)following.current=false;}}
      onScroll={e=>{const el=e.currentTarget;if(!el.clientHeight)return;const away=el.scrollHeight-el.scrollTop-el.clientHeight>32;following.current=!away;setBehind(away);}}>
      <div ref={body}>{children}</div>
    </div>
    {behind && <button type="button" className="log-return-latest wb-btn wb-compact" onClick={bottom}><ArrowDown size={14}/>{tr('回到最新消息')}</button>}
  </div>;
}
