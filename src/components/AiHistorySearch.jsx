import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { findMessages } from '../../electron/lib/ai-message-search.mjs';
import { sessionConversations } from './AiWorkspaceState.js';
import WindowedDeviceList from './WindowedDeviceList.jsx';

function Match({text,query}) {
  const at=text.toLowerCase().indexOf(query.toLowerCase());
  return at<0?text:<>{text.slice(0,at)}<mark>{text.slice(at,at+query.length)}</mark>{text.slice(at+query.length)}</>;
}

const empty={hits:[],pending:true,partial:false};
function useMatches(query,{current:{turns},recent,history}) {
  const [result,setResult]=useState(empty);
  useEffect(()=>{
    if(!query)return;
    const search=window.electronAPI?.aiWorkspaceHistorySearch;
    let live=true,running=false;
    const timer=setTimeout(async()=>{
      const sources=[
        ...sessionConversations([{turns}],recent).map(({turn})=>({id:turn.id,local:turn})),
        ...recent.map(row=>({id:row.id,recent:true})),
        ...history.map(row=>({id:row.id,recent:false})),
      ];
      let partial=false,last=0;
      const hits=[];
      for(const {id,local,recent} of sources){
        let start=0;
        do{
          if(!live)return;
          try{
            running=!local;
            const page=local?findMessages(local,query,start):await search({id,query,recent,start});
            running=false;
            if(!live)return;
            if(!page){partial=true;break;}
            for(const hit of page.hits)hits.push({...hit,id,local:!!local,recent,query});
            start=page.next;
            if(hits.length&&performance.now()-last>80){
              setResult({hits:[...hits],query,pending:true,partial});
              last=performance.now();
            }
            if(local&&start)await new Promise(resolve=>setTimeout(resolve,0));
          }catch{partial=true;break;}
        }while(start);
      }
      if(live)setResult({hits,query,pending:false,partial});
    },200);
    return ()=>{
      live=false;clearTimeout(timer);
      if(running)void search?.(null).catch(()=>{});
    };
  },[query,turns,recent,history]);
  return result.query===query?result:empty;
}

export default function AiHistorySearch({state,theme,children}){
  useLocale();
  const [input,setInput]=useState('');
  const field=useRef(null);
  const query=input.trim();
  const {hits,pending,partial}=useMatches(query,state);
  const disabled=Boolean(state.reportBusy||Object.values(state.cases).some(row=>row.busy));
  const open=hit=>{
    if(disabled||!hit)return;
    const point={turnId:hit.turnId,field:hit.field,query};
    if(hit.local)state.selectTurn(hit.id,point);
    else state.loadHistory(hit.id,point);
  };
  const label=tr('搜索对话标题和内容');
  return <div className="space-y-2">
    <div className={`flex items-center gap-2 rounded-lg border px-3 text-xs focus-within:border-emerald-500 ${theme.input}`}>
      <Search size={15} className={theme.textMuted} aria-hidden="true"/>
      <input type="text" autoFocus maxLength={200} placeholder={label} aria-label={label}
        ref={field} value={input} onChange={event=>setInput(event.target.value)}
        onKeyDown={event=>{
          if(event.nativeEvent.isComposing||event.keyCode===229)return;
          if(event.key==='ArrowDown'&&hits.length){
            event.preventDefault();
            event.currentTarget.closest('[popover]')?.querySelector('[data-history-match]')?.focus();
          }
          if(event.key==='Enter'&&!event.repeat&&query){event.preventDefault();open(hits[0]);}
        }}
        className="min-w-0 flex-1 border-0 bg-transparent py-2.5 outline-none"/>
      {input&&<button type="button" className="p-1" aria-label={tr('清空搜索')}
        onClick={()=>{setInput('');field.current.focus();}}><X size={14}/></button>}
    </div>
    {!query ? children : <>
      <div role="status" className={`flex flex-wrap justify-between gap-1 text-xs ${theme.textMuted}`}>
        <span>{pending?tr('搜索中…'):hits.length?tr('找到 {0} 条消息',{0:hits.length}):tr('没有匹配的对话')}</span>
        {partial&&<span>{tr('部分记录无法读取')}</span>}
      </div>
      <WindowedDeviceList key={query} className="max-h-80 overflow-y-auto overscroll-contain" items={hits}
        itemHeight={60} itemKey={row=>row.id+':'+row.turnId+':'+row.field}>
        {row=><button type="button" onClick={()=>open(row)} data-history-match={row.turnId} disabled={disabled}
          className="flex h-[60px] w-full flex-col justify-center gap-1 rounded-lg px-2.5 text-left text-xs hover:bg-emerald-500/10 focus-visible:bg-emerald-500/10 focus-visible:outline-emerald-500 disabled:opacity-50">
          <span className="flex w-full min-w-0 items-center gap-2">
            <strong className="min-w-0 flex-1 truncate"><Match text={row.title} query={query}/></strong>
            <span className={`shrink-0 text-[11px] ${theme.textMuted}`}>
              {row.local?tr('仅本次会话'):row.recent?tr('最近对话'):tr('手动保存的报告')} · {tr('第 {0} 轮',{0:row.number})} · {row.field==='title'?tr('标题'):row.field==='question'?tr('你'):tr('卓控台 AI')}
            </span>
          </span>
          <span className={`block w-full truncate ${theme.textMuted}`} title={row.snippet}><Match text={row.snippet} query={query}/></span>
        </button>}
      </WindowedDeviceList>
    </>}
  </div>;
}
