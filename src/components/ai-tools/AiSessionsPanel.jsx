import { tr, useLocale } from '../../shared/i18n.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileSearch, GripVertical, Loader2, MessageSquare, Search, X } from 'lucide-react';
import SelectMenu from '../SelectMenu';
import AiSessionReader from './AiSessionReader.jsx';
import AiUsageOverview from './AiUsageOverview.jsx';
import { sessionDateGroup } from './aiSessionView.js';
import './AiSessionsPanel.css';

const PAGE_SIZE = 50;
const widthKey = 'ai.sessions.split.v1';
function savedWidth() {
  try {return Math.min(48,Math.max(24,parseInt(localStorage.getItem(widthKey),10)||32));}
  catch {return 32;}
}
function Divider() {
  useLocale();
  const [width, setWidth]=useState(savedWidth);
  const handle=useRef(null);
  const drag=useRef(null);
  const update=value=>{
    handle.current.parentElement.style.setProperty('--as-width',value+'%');
    handle.current.setAttribute('aria-valuenow',String(value));
  };
  useEffect(()=>{update(width);},[width]);
  const commit=value=>{
    update(value);setWidth(value);
    try {localStorage.setItem(widthKey,String(value));} catch { /* In-memory only. */ }
  };
  return <div ref={handle} role="separator" tabIndex={0} aria-orientation="vertical" aria-valuemin={24} aria-valuemax={48}
    aria-label={tr('调整会话列表宽度')} aria-valuenow={width} className="as-divider" onDoubleClick={()=>commit(32)}
    onKeyDown={e=>{
      const next={ArrowLeft:width-2,ArrowRight:width+2,Home:24,End:48,Enter:32}[e.key];
      if(typeof next==='number'){e.preventDefault();commit(Math.min(48,Math.max(24,next)));}
    }}
    onPointerDown={e=>{
      if(e.button!==0||drag.current)return;
      const rect=e.currentTarget.parentElement.getBoundingClientRect();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current={id:e.pointerId,rect,width};
    }}
    onPointerMove={e=>{
      if(drag.current?.id!==e.pointerId)return;
      const {rect}=drag.current;
      const next=Math.min(48,Math.max(24,Math.round(100*(e.clientX-rect.left)/rect.width)));
      if(drag.current.width!==next){drag.current.width=next;update(next);}
    }}
    onPointerUp={e=>{
      if(drag.current?.id!==e.pointerId)return;
      commit(drag.current.width);drag.current=null;
    }}
    onLostPointerCapture={()=>{if(drag.current){drag.current=null;update(width);}}}><GripVertical size={14}/></div>;
}

function useSessionBounds(enabled) {
  const split=useRef(null);
  useLayoutEffect(()=>{
    const panel=split.current;
    const main=panel?.closest('main');
    if(!enabled||!main)return;
    const resize=()=>{
      const top=panel.getBoundingClientRect().top-main.getBoundingClientRect().top+main.scrollTop;
      const padding=parseFloat(getComputedStyle(main).paddingBottom)||0;
      const height=Math.max(228,Math.floor(main.clientHeight-top-padding-1))+'px';
      if(panel.style.height!==height)panel.style.height=height;
    };
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(main);
    // Only the chrome preceding the split can change its available height.
    for(let current=panel;current!==main;current=current.parentElement){
      for(let sibling=current.previousElementSibling;sibling;sibling=sibling.previousElementSibling){
        observer.observe(sibling);
      }
    }
    return ()=>observer.disconnect();
  },[enabled]);
  return split;
}

const emptyList={sessions:[],count:0,offset:0,scannedAt:null,roots:[]};
const initialFilters={search:'',toolId:''};

export default function AiSessionsPanel({ onRequest, tools, canScan, canOpen, theme, isDark,
  view='sessions', projectFilter, onClearProjectFilter, active=true, can }) {
  const locale=useLocale();
  const alive=useRef(true), revision=useRef({id:0}), delay=useRef(null);
  const [listing,setListing]=useState(emptyList);
  const [filters,changeFilters]=useState(initialFilters);
  const [selected,setSelected]=useState(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const [detailLoading,setDetailLoading]=useState(false);
  const [scanning,setScanning]=useState(false);
  const usage=view==='usage';
  const split=useSessionBounds(active&&!usage);
  const projectPath=!usage && projectFilter?.path;
  const toolName=value=>tools.find(tool=>tool.id===value)?.label || value;
  const load=useCallback(async (nextFilters,offset=0)=>{
    clearTimeout(delay.current);
    const ticket=++revision.current.id;
    setSelected(null);setError('');setLoading(true);
    try {
      const result=await onRequest('sessions_list',{...nextFilters,offset,...(projectPath && {projectPath})});
      if(!Array.isArray(result?.sessions))throw new Error(tr('会话列表格式无效'));
      if(alive.current && ticket===revision.current.id)setListing(result);
    } catch (failure) {
      if(alive.current && ticket===revision.current.id){setError(failure.message);setListing(emptyList);}
    } finally { if(alive.current && ticket===revision.current.id)setLoading(false); }
  },[onRequest,projectPath]);

  useEffect(()=>{
    const request=revision.current;
    alive.current=true;
    changeFilters(initialFilters);
    void load(initialFilters);
    return ()=>{alive.current=false;clearTimeout(delay.current);request.id++;};
  },[load,projectFilter?.requestId,view]);

  function filter(next, immediate=false){
    clearTimeout(delay.current);
    changeFilters(next);
    if(immediate || !next.search) void load(next);
    else {
      revision.current.id++;
      setLoading(true);
      delay.current=setTimeout(()=>void load(next),280);
    }
  }
  async function scan(){
    if(!active||scanning||loading||detailLoading)return;
    const ticket=++revision.current.id;
    setScanning(true);setError('');setSelected(null);
    try {
      await onRequest('sessions_scan',{});
      if(alive.current&&ticket===revision.current.id)await load(filters);
    } catch(failure) {
      if(alive.current&&ticket===revision.current.id)setError(failure.message);
    } finally { if(alive.current)setScanning(false); }
  }

  const offset=listing.offset||0;
  const availableTools=[...new Set((listing.roots||[]).map(root=>root.toolId))];
  const labels={today:tr('今天'),yesterday:tr('昨天'),week:tr('最近 7 天'),older:tr('更早')};
  const [now]=useState(Date.now);
  const dates=listing.sessions.map(s=>sessionDateGroup(s.updatedAt || s.modifiedAt,now));
  const stamp=new Intl.DateTimeFormat(locale,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const selection=selected && !usage;
  const globalSearch=useRef(null);
  useEffect(()=>{
    if(!active||selection||usage)return;
    const shortcut=e=>{
      if(!e.defaultPrevented&&(e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&e.key.toLowerCase()==='f'&&!document.querySelector('dialog[open]')){
        e.preventDefault();globalSearch.current?.focus();globalSearch.current?.select();
      }
    };
    window.addEventListener('keydown',shortcut);
    return ()=>window.removeEventListener('keydown',shortcut);
  },[active,selection,usage]);
  return <section className="as-panel" data-dark={isDark} aria-label={tr('AI 会话与本机用量')}>
    <div className="as-toolbar">
      {!usage&&<>
        <form role="search" onSubmit={e=>{e.preventDefault();if(!scanning)void load(filters);}}>
          <Search size={15}/>
          <input ref={globalSearch} type="search" className="wb-field" maxLength={200} value={filters.search} disabled={scanning}
            onChange={e=>filter({...filters,search:e.target.value})} aria-label={tr('搜索 AI 本机会话')}
            placeholder={tr('搜索标题、正文、项目或模型')}/>
        </form>
        <SelectMenu ariaLabel={tr('AI 会话工具筛选')} value={filters.toolId}
          options={[{value:'',label:tr('全部扫描工具')},...availableTools.map(value=>({value,label:toolName(value)}))]}
          onChange={toolId=>filter({...filters,toolId},true)} disabled={scanning} isDark={isDark} className="as-tool-picker"/>
      </>}
      {usage&&<strong>{tr('本次扫描全部会话的本机 Token')}</strong>}
      <button type="button" className="wb-btn wb-primary" disabled={!active||!canScan||scanning||loading||detailLoading} onClick={scan}>
        {scanning?<Loader2 className="animate-spin"/>:<FileSearch/>}{scanning?tr('正在扫描本机会话…'):tr('扫描本机会话')}
      </button>
    </div>
    <div className="as-index">
      {projectPath&&<button type="button" className="wb-btn wb-compact" onClick={onClearProjectFilter}
        title={projectPath} aria-label={tr('清除项目筛选')}><span>{projectPath.split(/[\\/]/).filter(Boolean).at(-1) || projectPath}</span><X/></button>}
      <span role="status">{listing.scannedAt?tr('最近扫描：{0} · 当前筛选 {1} 个会话{2}',{
        0:stamp.format(listing.scannedAt),1:listing.count,2:listing.skipped?tr(' · 跳过 {0} 项',{0:listing.skipped}):''
      }):tr('尚未扫描，不会自动读取你的历史文件。')}</span>
      {listing.reused>0&&<span>{tr('已复用 {0} 个索引',{0:listing.reused})}</span>}
      {listing.incomplete&&<span className="as-warning">{tr(' · 已达到扫描边界，结果不完整')}</span>}
      <details><summary>{tr('扫描范围')}</summary>
        <div>
          <p>{tr('打开页面不会扫描文件。点击扫描后读取下列工具目录，不修改、不删除源会话，也不会执行其中的内容。')}</p>
          {(listing.roots||[]).map(root=><p key={root.toolId+root.root}>{toolName(root.toolId)} · {root.root}</p>)}
        </div>
      </details>
    </div>
    {error&&<p className="as-warning" role="alert">{error}</p>}
    {usage ? <AiUsageOverview listing={listing} toolName={toolName} theme={theme} /> :
      <div ref={split} className="as-split" data-reading={Boolean(selection)}>
        <aside aria-label={tr('AI 本机会话列表')}>
          <div className="as-list" key={offset+':'+listing.scannedAt}>
            {listing.sessions.map((session,index)=>{
              const time=session.updatedAt||session.modifiedAt;
              const cwd=session.cwd || session.path || '';
              const title=session.title || session.sessionId || tr('未命名会话');
              return <div key={session.id}>
                {dates[index]!==dates[index-1]&&<h4>{labels[dates[index]]}</h4>}
                <button type="button" aria-pressed={selected?.id===session.id} disabled={!canOpen||scanning||loading}
                  onClick={()=>setSelected({...session,keyword:filters.search.trim()})}>
                  <strong title={title}>{title}</strong>
                  {session.snippet&&<span className="as-snippet">{session.snippet}</span>}
                  <small>{tr('{0} · {1} · {2} 条消息',{0:toolName(session.toolId),1:session.model || tr('未知模型'),2:session.messageCount})}</small>
                  <div><span title={cwd}>{session.imported?tr('迁移归档 · 只读'):cwd.split(/[\\/]/).filter(Boolean).at(-1)}</span>
                    <time>{time?stamp.format(new Date(time)):'—'}</time></div>
                </button>
              </div>;
            })}
            {!listing.sessions.length&&<p className="as-empty">{loading?tr('正在读取索引…'):listing.scannedAt?tr('没有匹配的会话'):tr('点击扫描后显示会话列表')}</p>}
          </div>
          {(offset || listing.hasMore)?<footer className="as-pagination">
            <button type="button" aria-label={tr('上一页 AI 会话')} disabled={!offset || scanning || loading}
              onClick={()=>load(filters,Math.max(0,offset-PAGE_SIZE))} className="wb-icon-btn wb-compact wb-ghost"><ChevronLeft/></button>
            <span>{tr('每页 50 条 · 第 {0} 页',{0:Math.floor(offset/PAGE_SIZE)+1})}</span>
            <button type="button" aria-label={tr('下一页 AI 会话')} disabled={!listing.hasMore||scanning||loading}
              onClick={()=>load(filters,offset+PAGE_SIZE)} className="wb-icon-btn wb-compact wb-ghost"><ChevronRight/></button>
          </footer>:null}
        </aside>
        <Divider/>
        {selection?<AiSessionReader key={selected.id} session={selected} {...{onRequest,theme,isDark,active,can}}
          onBusy={setDetailLoading} onBack={()=>setSelected(null)}/> :
          <div className="as-empty"><MessageSquare size={28}/>{tr('选择一个会话阅读')}</div>}
      </div>}
  </section>;
}
