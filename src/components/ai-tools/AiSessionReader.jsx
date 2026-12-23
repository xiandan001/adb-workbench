import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Copy, MessageSquare, Search, X } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';
import { markdownNodes } from '../../shared/sshMarkdown.js';
import { nextMatch, sessionContext, sessionHighlight } from './aiSessionView.js';
import { sessionDetailFor } from './aiToolsModel.js';
import AiSessionResumeButton from './AiSessionResumeButton.jsx';

function CopyText({text, label}) {
  useLocale();
  const [result,setResult] = useState('');
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(''),1800);
    return () => clearTimeout(timer);
  },[result]);
  async function copy(){
    try { await navigator.clipboard.writeText(text); setResult('ok'); }
    catch { setResult('error'); }
  }
  return <button type="button" className="wb-icon-btn wb-compact wb-ghost" aria-label={label} title={label} onClick={copy}>
    {result==='ok'?<Check/>:<Copy/>}
    {result==='error'&&<span role="alert">{tr('复制失败')}</span>}
  </button>;
}

// The worker returns only Markdown tokens; no HTML, links or other active content is mounted.
function renderMarkdown(tokens) {
  let nodes;
  try {nodes=markdownNodes(tokens);}
  catch {return <div className="as-plain">{tokens.map(t=>t.raw).join('')}</div>;}
  return nodes.map((node,index) => {
    const token=tokens[index];
    if (token.type!=='code') return node;
    return <div key={index} className="as-code">
      <header><span>{token.lang}</span><CopyText text={token.text} label={tr('复制代码')}/></header>
      <pre><code>{token.parts?.map(([kind,text],i)=>kind?<span key={i} data-syntax={kind}>{text}</span>:text) || token.text}</code></pre>
    </div>;
  });
}

const Message = memo(function Message({message, tokens, highlighted, locale}) {
  useLocale();
  const roles={user:tr('用户'), assistant:tr('助手'), system:tr('系统'), tool:tr('工具')};
  const context=sessionContext(message);
  const content=highlighted
    ? <div className="as-plain">{highlighted[0]}<mark>{highlighted[1]}</mark>{highlighted[2]}</div>
    : tokens ? renderMarkdown(tokens) : <div className="as-plain">{message.text}</div>;
  const role=message.context?tr('会话上下文'):roles[message.role] || message.role;
  const body=<div className="as-message-body">{content}
    {message.truncated&&<p className="as-warning">{tr('此条内容已达到显示长度上限')}</p>}
  </div>;
  const time=message.timestamp&&new Date(message.timestamp).toLocaleString(locale,{hour12:false});
  const copy=<CopyText text={message.text} label={tr('复制消息')}/>;
  return <article data-role={message.role} data-context={context} data-hit={!!highlighted}>
    {context ? <details open={highlighted ? true : undefined}><summary>{role}<small>{time}</small></summary>{body}{copy}</details> :
      <><header><strong>{role}</strong><small>{time}</small>{copy}</header>{body}</>}
  </article>;
});

function Page({detail, locale}) {
  const [result,setResult]=useState(null);
  const messages=detail.messages;
  const root=useRef(null);
  useEffect(()=>{
    const items=messages.map((m,i)=>sessionContext(m)||sessionHighlight(detail,i,detail.keyword)?'':m.text);
    if (!items.some(Boolean) || !window.Worker) return;
    let worker;
    try {worker=new Worker(new URL('./aiSessionMarkdownWorker.js',import.meta.url), {type:'module'});}
    catch {return;}
    const timeout=setTimeout(()=>worker.terminate(),3500);
    worker.onmessage=({data})=>{setResult(data);worker.terminate();clearTimeout(timeout);};
    worker.postMessage(items);
    return ()=>{clearTimeout(timeout);worker.terminate();};
  },[messages,detail]);
  useLayoutEffect(()=>{
    const viewport=root.current;
    const hit=viewport.querySelector('mark');
    if (hit) viewport.scrollTop+=hit.getBoundingClientRect().top-viewport.getBoundingClientRect().top-viewport.clientHeight*.32;
  },[result,detail]);
  return <div className="as-messages" ref={root}>
    {messages.map((message,i)=><Message key={i} message={message} tokens={result?.[i]} locale={locale}
      highlighted={sessionHighlight(detail,i,detail.keyword)}/>)}
    {!messages.length&&<p className="as-empty">{tr('暂无消息')}</p>}
  </div>;
}

export default function AiSessionReader({session, onRequest, can, theme, isDark, active, onBack, onBusy}) {
  const locale=useLocale();
  const initial=session.matchCount>0 ? session.keyword : '';
  const [query, setQuery]=useState(initial);
  const [showFind,setFind]=useState(Boolean(initial));
  const [detail,setDetail]=useState(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const ticket=useRef({id:0}), timer=useRef(null), find=useRef(null);
  const keyword=query.trim();
  const matched=detail?.keyword===keyword && keyword;
  const count=matched?detail.matchCount:0;
  const current=matched?detail.matchIndex:-1;
  const load=useCallback(async (offset=0, search='', matchIndex)=>{
    clearTimeout(timer.current);
    const id=++ticket.current.id;
    setLoading(true);onBusy(true);setError('');
    try {
      const result=await onRequest('sessions_open',{id:session.id,offset,...(search&&{search}),
        ...(search&&matchIndex!==undefined&&{matchIndex})});
      if(ticket.current.id!==id)return;
      const page=sessionDetailFor(result,session.id);
      if(!page)throw new Error(tr('会话结果与当前选择不一致，未显示内容'));
      setDetail({...page,keyword:search,revision:id});
    } catch(failure) { if(ticket.current.id===id){setDetail(null);setError(failure.message);} }
    finally {if(ticket.current.id===id){setLoading(false);onBusy(false);}}
  },[session.id,onRequest,onBusy]);
  useEffect(()=>{
    const request=ticket.current;
    void load(0,initial,0);
    return ()=>{request.id++; clearTimeout(timer.current);onBusy(false);};
  },[initial,load,onBusy]);

  const focusSearch=()=>{setFind(true);find.current?.focus();find.current?.select();};
  useEffect(()=>{
    const shortcut=e=>{
      if(!active||e.defaultPrevented||e.altKey||e.shiftKey||!(e.ctrlKey||e.metaKey)||e.key.toLowerCase()!=='f'||
        document.querySelector('dialog[open]'))return;
      e.preventDefault();focusSearch();
    };
    window.addEventListener('keydown',shortcut);
    return ()=>window.removeEventListener('keydown',shortcut);
  },[active]);
  const jump=direction=>{
    if(!keyword || loading)return;
    void load(detail?.offset || 0,keyword,nextMatch(current,count,direction));
  };
  function change(value){
    setQuery(value);clearTimeout(timer.current);
    if(!value.trim()){if(detail?.keyword || loading) void load(detail?.offset || 0);return;}
    timer.current=setTimeout(()=>void load(0,value.trim(),0),270);
  }
  function closeSearch(){setFind(false);change('');}
  return <section className="as-reader" aria-label={tr('会话内容')}>
    <header>
      <button type="button" className="wb-icon-btn wb-compact wb-ghost as-back" aria-label={tr('返回会话列表')} onClick={onBack}><ChevronLeft/></button>
      <MessageSquare size={16} />
      <strong title={session.title}>{session.title || tr('未命名会话')}</strong>
      {detail&&<AiSessionResumeButton key={session.id} {...{session,onRequest,theme,isDark,can}}/>}
      <button type="button" className="wb-icon-btn wb-compact wb-ghost" title={tr('在对话中查找（Ctrl+F）')}
        aria-label={tr('在对话中查找（Ctrl+F）')} aria-expanded={showFind} onClick={showFind?closeSearch:focusSearch}><Search/></button>
    </header>
    {showFind&&<div role="search" className="as-find">
      <input ref={find} autoFocus={!initial} className="wb-field wb-compact" type="search" value={query}
        aria-label={tr('在对话中查找')} placeholder={tr('在对话中查找')} maxLength={200}
        onChange={e=>change(e.target.value)}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return;
          if(e.key==='Escape'){e.preventDefault();closeSearch();}
          if(e.key==='Enter'){e.preventDefault();jump(e.shiftKey?-1:1);}
        }}/>
      <span role="status">{loading?'…':(current>=0?current+1:0)+' / '+(count||0)}</span>
      <button type="button" className="wb-icon-btn wb-compact wb-ghost" disabled={loading||!count} onClick={()=>jump(-1)} aria-label={tr('上一个匹配')}><ChevronLeft/></button>
      <button type="button" className="wb-icon-btn wb-compact wb-ghost" disabled={loading||!count} onClick={()=>jump(1)} aria-label={tr('下一个匹配')}><ChevronRight/></button>
      <button type="button" className="wb-icon-btn wb-compact wb-ghost" onClick={closeSearch} aria-label={tr('关闭查找')}><X/></button>
    </div>}
    {error?<p role="alert" className="as-empty">{error}
      <button type="button" className="wb-btn wb-compact" onClick={()=>load(0,keyword,0)}>{tr('重试')}</button></p>
      :detail?<Page key={detail.revision} locale={locale} detail={detail}/>:<p className="as-empty">{tr('正在读取会话…')}</p>}
    {detail&&<footer className="as-pagination">
      <button type="button" aria-label={tr('上一页 AI 会话消息')} disabled={!detail.offset||loading}
        onClick={()=>load(Math.max(0,detail.offset-50),keyword)} className="wb-icon-btn wb-compact wb-ghost"><ChevronLeft/></button>
      <span>{tr('{0} 条消息 · 第 {1} 页{2}{3}',{0:detail.messageCount,1:Math.floor((detail.offset||0)/50)+1,2:detail.truncated?tr(' · 内容已截断'):'',3:detail.invalidLines?tr(' · {0} 行无法解析',{0:detail.invalidLines}):''})}</span>
      <button type="button" aria-label={tr('下一页 AI 会话消息')} disabled={!detail.hasMore||loading}
        onClick={()=>load(detail.offset+50,keyword)} className="wb-icon-btn wb-compact wb-ghost"><ChevronRight/></button>
    </footer>}
  </section>;
}
