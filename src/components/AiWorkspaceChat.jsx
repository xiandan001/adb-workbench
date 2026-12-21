import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronUp, Loader2, Sparkles, Square } from 'lucide-react';
import AiConversationFind from './AiConversationFind.jsx';
import { formatDateTime, tr, useLocale } from '../shared/i18n';
import { preferredScrollBehavior } from '../shared/uiMotionPreferences.js';
import { focusChatMatch, readingTop, watchChatScroll } from '../shared/aiChatScroll.js';
import AiWorkspaceLive, { AiWorkspaceProgressLabel } from './AiWorkspaceLive.jsx';
import AiMaterialBudget from './AiMaterialBudget.jsx';
import { AiAnalysisMode } from './AiAnalysisOptions.jsx';
import { retainHistoryLayout } from '../shared/aiHistoryLayout.js';
import { historyIndex, bindHistoryWindow } from '../shared/aiHistoryWindow.js';
import { AiWorkspaceAnalysis } from './AiWorkspaceResults.jsx';

function Exchange({ item, theme, children, historyIndex, memory, searchHit }) {
  const [expanded,toggle]=useState(searchHit?.field==='question'||memory?.expanded||false);
  const [lastHit,setLastHit]=useState(searchHit);
  if(lastHit!==searchHit){
    setLastHit(searchHit);
    if(searchHit?.field==='question')toggle(true);
  }
  const [long,showToggle]=useState(false);
  const body=useRef(null);
  useEffect(()=>{
    const node=body.current;
    if(!node)return;
    const watch=new ResizeObserver(()=>{
      if(!node.clientHeight)return;
      const limit=expanded?parseFloat(node.ownerDocument.defaultView.getComputedStyle(node).lineHeight)*3:node.clientHeight;
      showToggle(node.scrollHeight>limit+1);
    });
    watch.observe(node);
    return ()=>watch.disconnect();
  },[expanded,item.question]);
  return <article className="ai-exchange" data-ai-turn={item.id} data-history-index={historyIndex}>
    <div className="ai-chat-user">
      <span className={'ai-chat-author '+theme.textMuted}>{tr('你')}</span>
      <div className="ai-chat-bubble">
        <p ref={body} data-collapsed={!expanded}>{item.question}</p>
        {long&&<button type="button" aria-expanded={expanded} onClick={()=>{memory?.save('expanded',!expanded);toggle(!expanded);}}>
          {expanded?tr('收起'):tr('显示全部')}<ChevronUp size={12} className={expanded?'':'rotate-180'}/>
        </button>}
      </div>
    </div>
    <div className="ai-chat-answer">
      <div className="ai-chat-author">
        <span className="ai-chat-emblem"><Sparkles size={15} aria-hidden="true"/></span>
        <strong>{tr('卓控台 AI')}</strong>
        {item.createdAt&&<time className={theme.textMuted}>{formatDateTime(item.createdAt)}</time>}
      </div>
      {children || <div className="ai-chat-summary">
        <p data-answer-field="summary">{item.summary}</p>
        {!!item.nextSteps?.length&&<details key={searchHit?.occurrence} open={searchHit?.field==='steps'} data-answer-field="steps">
          <summary>{tr('建议的下一步')} · {item.nextSteps.length}</summary>
          <ol>{item.nextSteps.map((step,index)=><li key={index} data-answer-text="">{step}</li>)}</ol>
        </details>}
      </div>}
    </div>
  </article>;
}

// Keep page boundaries stable from the newest end, so prepending history
// doesn't rerender existing answers or reset their expanded details.
const EARLIER_PAGE = 8;
const EarlierPage = memo(function EarlierPage({ entries, end, theme, searchHit }) {
  useLocale();
  return entries.slice(Math.max(0, end - EARLIER_PAGE), end).map(entry =>
    <Exchange key={entry.id} item={entry} theme={theme} searchHit={entry.id===searchHit?.turnId?searchHit:null}>
      {entry.result && <AiWorkspaceAnalysis chat searchHit={entry.id===searchHit?.turnId?searchHit:null} result={entry.result} usage={entry.usage} theme={theme}/>}
    </Exchange>);
});

const ShortHistory = memo(function ShortHistory({ entries, theme, active, logRef, reading, searchHit }) {
  const [count, setCount] = useState(() => {
    const turnId = reading?.current?.turnId;
    const index = turnId ? entries.findIndex(entry => entry.id === turnId) : -1;
    const needed = index < 0 ? 0 : Math.ceil((entries.length - index) / EARLIER_PAGE);
    return Math.max(3, needed) * EARLIER_PAGE;
  });
  const start = Math.max(0, entries.length - count);
  const edge = useRef(null);
  const anchor = useRef(null);

  useEffect(() => {
    if (active && entries.length >= EARLIER_PAGE * 3) return retainHistoryLayout(logRef.current);
  }, [active, entries, logRef, start]);

  useLayoutEffect(() => {
    const saved = anchor.current;
    anchor.current = null;
    if (active && saved && saved.node.isConnected) {
      // Account for variable answer heights and any native scroll anchoring.
      saved.panel.scrollTop += saved.node.getBoundingClientRect().top - saved.top;
    }
  }, [active, start]);

  useEffect(() => {
    const panel = logRef.current, marker = edge.current;
    if (!active || !start || !panel || !marker) return;
    let observing = true;
    const observer = new IntersectionObserver(([entry]) => {
      if (!observing || !entry.isIntersecting || !panel.clientHeight) return;
      observing = false;
      observer.disconnect();
      const node = marker.nextElementSibling;
      if (node) anchor.current = { panel, node, top: node.getBoundingClientRect().top };
      setCount(value => value + EARLIER_PAGE);
    }, { root: panel, rootMargin: '640px 0px 0px' });
    observer.observe(marker);
    return () => { observing = false; observer.disconnect(); };
  }, [active, start, logRef]);

  const pages = [];
  for (let end = entries.length; end > start; end -= EARLIER_PAGE) {
    pages.push(<EarlierPage key={end} entries={entries} end={end} theme={theme} searchHit={searchHit}/>);
  }
  return <>
    {start > 0 && <div ref={edge} data-ai-history-edge aria-hidden="true" className="h-px"/>}
    {pages.reverse()}
  </>;
});

const HistoryRow=memo(function HistoryRow({item,theme,index,cache,searchHit}) {
  const [memory]=useState(()=>({
    ...cache.get(item.id),
    save(key,value){cache.set(item.id,{...cache.get(item.id),[key]:value});},
  }));
  return <Exchange item={item} theme={theme} historyIndex={index} memory={memory} searchHit={searchHit}>
    {item.result&&<AiWorkspaceAnalysis chat result={item.result} usage={item.usage} theme={theme} memory={memory} searchHit={searchHit}/>}
  </Exchange>;
});

function WindowedHistory({entries,theme,active,logRef,reading,searchHit}) {
  const [index]=useState(()=>historyIndex(entries.length));
  const [cache]=useState(()=>new Map());
  const [range,setRange]=useState(()=>{
    const target=reading?.current?.turnId;
    const position=target?entries.findIndex(item=>item.id===target):-1;
    return index.centered(position<0?entries.length-1:position);
  });
  // Select the destination window before the layout effect looks for text.
  // Manual scrolling afterwards must not recenter on that same hit.
  const [lastHit,setLastHit]=useState(searchHit);
  if(lastHit!==searchHit){
    setLastHit(searchHit);
    const target=searchHit?.turnIndex;
    if(target<range.start||target>=range.end)setRange(index.centered(Math.min(target,entries.length-1)));
  }
  const root=useRef(null);
  useLayoutEffect(()=>{
    // Child layout effects can run before React attaches the parent ref.
    const panel=logRef.current??root.current?.closest('[role="log"]');
    if(active)return bindHistoryWindow(panel,root.current,index,range,setRange);
  },[active,index,range,logRef]);
  return <div ref={root} data-history-window style={{overflowAnchor:'none'}}>
    {/* A global transition duration must never animate virtual spacer heights. */}
    <div aria-hidden="true" style={{height:index.offset(range.start),transitionProperty:'none'}}/>
    {entries.slice(range.start,range.end).map((item,i)=><HistoryRow
      key={item.id} index={i+range.start} item={item} theme={theme} cache={cache} searchHit={item.id===searchHit?.turnId?searchHit:null}/>)}
    <div aria-hidden="true" style={{height:index.offset(index.length)-index.offset(range.end),transitionProperty:'none'}}/>
  </div>;
}

const EarlierExchanges=memo(function EarlierExchanges(props) {
  // Paged history skips offscreen answers with content-visibility:auto.
  // A search jump needs the destination laid out before measuring its range.
  const windowed=props.entries.length>56 || (props.searchHit && props.entries.length>=EARLIER_PAGE*3);
  return windowed?<WindowedHistory {...props}/>:<ShortHistory {...props}/>;
});

export function ChatScrollButton({ active, theme, log, content, stream, view, modeRequest, onAway, readingState, hit=view?.searchHit, clearHighlight }) {
  useLocale();
  const control=useRef(null);
  const located=useRef(null);
  const [away,setAway]=useState(false);
  useLayoutEffect(()=>{
    if(!active||!log.current||!content.current)return;
    const reading=stream?.reading??view?.reading??readingState;
    const target=hit&&located.current!==hit?focusChatMatch(log.current,hit):null;
    if(clearHighlight)clearHighlight.current=target?.clear;
    if(target)located.current=hit;
    const top=target?.top??readingTop(content.current,reading?.current,Boolean(stream));
    const watcher=watchChatScroll(log.current,content.current,top,value=>{
      setAway(value);
      onAway?.(value);
    },Boolean(stream),reading);
    control.current=watcher;
    return ()=>{target?.clear();watcher.dispose();control.current=null;};
  },[active,log,content,stream,view,modeRequest,onAway,readingState,hit,clearHighlight]);
  return active&&away?<button type="button" className={'ai-chat-down '+theme.button.secondary}
    title={tr('回到最新消息')} aria-label={tr('回到最新消息')}
    onClick={()=>control.current?.jump(preferredScrollBehavior())}><ArrowDown size={16}/></button>:null;
}

export default function AiWorkspaceChat({ state, theme, view, active, model, children, editing, renderOptions, canCollect, modeRequest, findControl }) {
  useLocale();
  const { current, entitled, reportBusy }=state;
  const [question,setQuestion]=useState('');
  const [away,setAway]=useState(false);
  const [materialsOpen,setMaterialsOpen]=useState(false);
  const log=useRef(null),content=useRef(null),input=useRef(null);
  const readingState=useRef(null);
  const { report }=view;
  const [hit,setHit]=useState(view.searchHit);
  const clearHighlight=useRef(null);
  const latestHit=hit?.turnId===(report.turnId||report.id)?hit:null;
  const previous=report.conversation || [];
  const item={id:report.turnId||report.id,question:report.preview.question,createdAt:report.createdAt};
  const busy=Boolean(current.busy||reportBusy);
  const value=editing?current.question:question;
  const comparing=current.strategy==='comparison';
  const disabled=busy||!entitled||(comparing?!current.baseline:!value.trim())||(editing&&!canCollect);
  useEffect(()=>{
    if(editing)input.current?.focus({preventScroll:true});
  },[editing]);
  useLayoutEffect(()=>{
    if(active&&previous.length&&!document.querySelector('dialog[open]'))input.current?.focus({preventScroll:true});
  },[active,view,previous.length,modeRequest]);
  function submit(event) {
    event.preventDefault();
    if(!disabled)void (editing?state.collectAndReview():comparing?state.compareAndReview(question):state.followUp(question,view));
  }
  function keyDown(event) {
    if(event.key!=='Enter'||event.shiftKey||event.nativeEvent.isComposing||event.keyCode===229)return;
    if(event.repeat){event.preventDefault();return;}
    submit(event);
  }
  return <section className="ai-report-chat" aria-label={tr('分析对话')}>
    <AiConversationFind active={active} report={report} initial={view.searchHit} log={log}
      trigger={findControl} onJump={setHit} clearHighlight={clearHighlight}/>
    <div className="ai-chat-stream" role="log" aria-label={tr('对话记录')} tabIndex={0} ref={log}>
      <div ref={content}>
        {previous.length>0&&<EarlierExchanges entries={previous} theme={theme} active={active} logRef={log} reading={current.liveOutput?.reading??view.reading??readingState} searchHit={hit}/>}
        <div data-ai-latest>
          <Exchange item={item} theme={theme} searchHit={latestHit}>{typeof children==='function'?children(latestHit):children}</Exchange>
        </div>
        {current.busy&&<AiWorkspaceLive active={active}
          question={editing?current.question:question||current.preview?.question} stream={current.liveOutput} theme={theme}
          label={current.busy==='analyze'?tr('正在进行 AI 分析…'):tr('正在准备追问…')}/>}
        {current.busy==='analyze'&&(state.materialBudget?.local?.perfetto||state.materialBudget?.local?.batched)&&<AiMaterialBudget running strategy={current.strategy} collected={state.materialBudget} theme={theme}/>}
      </div>
    </div>
    <div className="ai-chat-footer">
      <ChatScrollButton active={active} theme={theme} log={log} content={content}
        stream={current.liveOutput} hit={hit} clearHighlight={clearHighlight} view={view} modeRequest={modeRequest} onAway={setAway} readingState={readingState}/>
      {current.error&&<p role="alert" className="ai-chat-error">{tr(current.error)}</p>}
      {editing&&!busy&&materialsOpen&&<div data-ai-edit-materials className={'mb-2 max-h-[min(32vh,20rem)] overflow-y-auto rounded-xl border p-3 '+theme.card}>
        {renderOptions()}
      </div>}
      <form className={'ai-chat-composer '+theme.card} onSubmit={submit}>
        <textarea data-ai-followup ref={input} rows={2} maxLength={4000} disabled={busy}
          value={value} onChange={event=>editing?state.edit({question:event.target.value}):setQuestion(event.target.value)} onKeyDown={keyDown}
          aria-label={editing?tr('编辑问题与材料'):tr('继续追问')} placeholder={tr('输入追问，Enter 预览，Shift + Enter 换行')}/>
        <div className="ai-chat-toolbar">
          {!busy&&<AiAnalysisMode state={state} theme={theme}/>}
          {current.busy?<span role="status" className={'ai-chat-privacy '+theme.textMuted}>
            <Loader2 size={14} className="animate-spin"/>{current.busy==='analyze'
              ? <AiWorkspaceProgressLabel stream={away?current.liveOutput:null} fallback={tr('正在进行 AI 分析…')}/>
              : tr('正在准备追问…')}
          </span>:editing?<button type="button" aria-expanded={materialsOpen} onClick={()=>setMaterialsOpen(open=>!open)}
            className={'ai-chat-send '+theme.button.secondary}>{materialsOpen?tr('收起材料'):tr('调整材料')}</button>:
            <span className={'ai-chat-privacy '+theme.textMuted}>{tr('沿用当前回答的证据，确认前不会发送。')}</span>}
          {model&&<span className={'ai-chat-model '+theme.textMuted} title={model}>{model}</span>}
          {editing&&!busy&&<button type="button" onClick={()=>{setMaterialsOpen(false);state.cancelEdit();}}
            className={'ai-chat-send '+theme.button.secondary}>{tr('取消编辑')}</button>}
          {current.busy?<button type="button" disabled={current.busy==='cancelling'} onClick={state.cancel}
            className={'ai-chat-send '+theme.button.secondary}><Square size={13}/>{tr('取消')}</button>:
            <button className={'ai-chat-send '+theme.button.primary} disabled={disabled} type="submit">
              {reportBusy?<Loader2 size={14} className="animate-spin"/>:<ArrowUp size={15}/>}{comparing?tr('预览对比'):editing?(state.mode==='diagnose'?tr('采集并核对发送'):tr('查看并确认发送')):tr('预览追问')}
            </button>}
        </div>
      </form>
    </div>
  </section>;
}
