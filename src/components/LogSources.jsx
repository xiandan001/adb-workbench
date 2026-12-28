import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ChevronDown, ChevronLeft, ChevronRight, FileSearch, Filter, Folder, FolderOpen, Loader2, Search, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import SelectMenu from './SelectMenu';
import './LogLibraryDialogs.css';
import './LogSources.css';

const logName = row => [row.fileName, row.lineNumber].filter(Boolean).join(':');
const blank = {needle:'', pkg:'', tag:'', from:'', to:'', fileId:'', line:''};
const number = n => Number.isFinite(n) ? n.toLocaleString() : '—';
const noFiles = [];

function FileDetails({files, alignment}) {
  const [expanded, setExpanded] = useState(false);
  return <details className="log-lib-files" onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary><ChevronDown size={14}/>{alignment==='aligned' ? tr('已按统一时间合并') : alignment==='unverified' ?
      tr('时钟基准不一致或时间缺失，保留各来源顺序') : tr('文件与时间来源')}</summary>
    {expanded && <div>{files.map(file=><div key={file.id} className="log-lib-file">
      <b>{file.name}</b>
      <span>{[file.format || file.kind, file.encoding, file.clockBasis || '—', number(file.lines)].filter(Boolean).join(' · ')}</span>
    </div>)}</div>}
  </details>;
}

function NearbyLines({selected, onBack}) {
  const hit = useRef(null);
  useLayoutEffect(()=>{
    const line = hit.current;
    if (!line) return;
    const list = line.parentElement;
    list.scrollTop = line.offsetTop - Math.max(0, (list.clientHeight - line.offsetHeight)/2);
    list.focus({preventScroll:true});
    list.scrollIntoView({block:'nearest'});
  },[selected]);
  return <section className="log-lib-preview">
    <div className="log-lib-caption">
      <button type="button" className="wb-icon-btn wb-ghost" aria-label={tr('返回检索结果')} title={tr('返回检索结果')} onClick={onBack}><ChevronLeft/></button>
      <strong className="truncate" title={logName(selected.focus)}>{logName(selected.focus)}</strong>
    </div>
    <div tabIndex={0} className="log-lib-lines" aria-label={tr('上下文')} role="region">
      {selected.rows.map(row=>{
        const current = row.lineNumber===selected.focus.lineNumber && row.fileId===selected.focus.fileId;
        return <pre key={row.id} ref={current ? hit : null} data-hit={current} aria-current={current || undefined}>
          <span>{row.lineNumber}</span><code>{row.raw}</code>
        </pre>;
      })}
      {!selected.rows.length && <p className="log-vault-blank">{tr('没有匹配的记录')}</p>}
    </div>
  </section>;
}

function Library({importState, onClose, onOpen, isDark, canImport}) {
  const files = importState?.status==='completed' ? importState.files || noFiles : noFiles;
  const logs = useMemo(()=>files.filter(row=>row.kind==='log'),[files]);
  const [archives,toggle] = useState(!logs.length);
  const [filters,change] = useState(blank);
  const [advanced,setAdvanced] = useState(false);
  const [result,show] = useState(null), [selected,select] = useState(null);
  const [busy,setBusy] = useState(false), [progress,update] = useState(null), [error,warn] = useState('');
  const dialog = useRef(null), flight = useRef(null), queryInput = useRef(null), lastHit = useRef(null);
  const api = window.electronAPI;
  useEffect(()=>{
    const node = dialog.current;
    node.showModal();
    queryInput.current?.focus();
    const off = api?.onLogSourceStatus?.(value=>{ if (flight.current) update(value); });
    return ()=>{
      off?.();
      if (flight.current) { flight.current=null; void api?.logSourceCancel?.(); }
      node.close();
    };
  },[api]);
  function cancel() {
    if (flight.current) {
      flight.current=null;
      void api?.logSourceCancel?.();
      setBusy(false);
      update(null);
    }
    warn('');
  }
  function reset(next=blank) {
    cancel();
    show(null);
    select(null);
    change(next);
  }
  function set(key,value) { reset({...filters,[key]:value}); }
  function switchSource(value) {
    if (value===archives) return;
    reset();
    toggle(value);
    queryInput.current?.focus();
  }
  const filesMenu = [{value:'',label:tr('全部日志文件')},...logs.map(file=>({value:file.id,label:file.name}))];
  const fields = {pkg:tr('包名'),tag:'Tag',from:tr('开始时间'),to:tr('结束时间')};
  const count = Object.keys(fields).filter(key=>filters[key]).length;
  const invalid = filters.from && filters.to && Date.parse(filters.to)<Date.parse(filters.from);
  const run = async (page=0,focus=null) => {
    if (flight.current || invalid || (focus && focus.id===selected?.focus.id)) return;
    const query = {...filters, line:Number(filters.line), archives, requestId:importState?.requestId, page};
    if (focus) Object.assign(query,{fileId:focus.fileId,line:focus.lineNumber,radius:12});
    flight.current=query;
    update(null);setBusy(true);warn('');
    try {
      const next=await api.logSourceQuery(query);
      if (flight.current!==query) return;
      if (!next?.ok) throw Error('query');
      if (focus) select({...next,focus});
      else { show(next);select(null); }
    } catch {
      if (flight.current===query) warn(tr('检索未完成，请检查文件是否已变更或重新导入。'));
    } finally {
      if (flight.current===query) { flight.current=null;setBusy(false); }
    }
  };
  const open=input=>{onClose();void onOpen(input);};
  const back=()=>{select(null);requestAnimationFrame(()=>lastHit.current?.focus());};
  return <dialog ref={dialog} aria-label={tr('日志库')} className="log-library log-vault" data-dark={isDark}
    onCancel={event=>{event.preventDefault();onClose();}}>
    <header className="log-vault-head">
      <span className="log-vault-icon"><FileSearch size={19}/></span><h2>{tr('日志库')}</h2>
      {canImport && <div className="wb-actions wb-compact">
        <button type="button" className="wb-btn" disabled={busy} onClick={()=>open()}><FolderOpen/>{tr('打开文件')}</button>
        <button type="button" className="wb-btn" disabled={busy} onClick={()=>open({kind:'directory'})}><Folder/>{tr('导入目录')}</button>
      </div>}
      <button type="button" className="wb-icon-btn wb-ghost" aria-label={tr('关闭')} onClick={onClose}><X/></button>
    </header>
    <div className="log-lib-main">
      <div className="log-lib-row wb-compact">
        <div className="log-vault-tabs">
          <button type="button" disabled={!logs.length} aria-pressed={!archives} onClick={()=>switchSource(false)}>
            <FileSearch size={14}/>{tr('当前导入')}<span className="log-vault-badge">{files.length}</span>
          </button>
          <button type="button" aria-pressed={archives} onClick={()=>switchSource(true)}><Archive size={14}/>{tr('本机归档')}</button>
        </div>
        {!archives && <SelectMenu value={filters.fileId} options={filesMenu} onChange={value=>set('fileId',value)}
          ariaLabel={tr('选择日志文件')} isDark={isDark} compact className="log-lib-pick"/>}
      </div>
      {!archives && <FileDetails files={files} alignment={importState.alignment}/>}
      <form onSubmit={event=>{event.preventDefault();void run();}}>
        <div className="log-lib-search">
          <div className="log-vault-search">
            <Search size={15}/>
            <input ref={queryInput} aria-label={tr('全文检索')} placeholder={tr('检索日志原文或按行号定位')}
              title={tr('检索原始全文，包括已移出显示窗口的日志')} value={filters.needle}
              onChange={event=>set('needle',event.target.value)} maxLength={256}/>
            {filters.needle && <button type="button" className="wb-icon-btn wb-compact wb-ghost" aria-label={tr('清空')}
              onClick={()=>{set('needle','');queryInput.current?.focus();}}><X/></button>}
          </div>
          <input type="number" className="wb-field" aria-label={tr('原始行号')} placeholder={tr('原始行号')} min={1} max={Number.MAX_SAFE_INTEGER}
            value={filters.line} onChange={event=>set('line',event.target.value)}/>
          <button type="button" className="wb-btn" aria-expanded={advanced} aria-pressed={advanced || !!count} onClick={()=>setAdvanced(!advanced)}>
            <Filter/>{tr('筛选')}{count>0 && <span className="log-vault-badge">{count}</span>}
          </button>
          {busy ? <button type="button" className="wb-btn" onClick={cancel}><Loader2 className="motion-safe:animate-spin"/>{tr('取消')}</button> :
            <button type="submit" disabled={!!invalid} className="wb-btn wb-primary">{tr('检索')}</button>}
        </div>
        {advanced && <div className="log-lib-fields">
          {Object.entries(fields).map(([key,label])=>{
            const time=key==='from'||key==='to';
            return <label key={key}>{label}<input type={time?'datetime-local':'text'} aria-label={label} className="wb-field"
              value={filters[key]} step={time?1:undefined} onChange={event=>set(key,event.target.value)} maxLength={256}/></label>;
          })}
          <button type="button" className="wb-btn wb-ghost" onClick={()=>reset({...filters,pkg:'',tag:'',from:'',to:''})}>{tr('重置筛选')}</button>
        </div>}
      </form>
      {busy && <p className="log-vault-feedback" role="status">{tr('本机检索中…')} {progress && number(progress.percent)+'%'}</p>}
      {(invalid || error) && <p className="log-vault-feedback" role="alert">{invalid ? tr('结束时间不能早于开始时间') : error}</p>}
      {!result && !busy && !error && !invalid && <div className="log-vault-blank">
        <FileSearch size={28}/>
        <p>{tr('检索原始全文，包括已移出显示窗口的日志')}</p>
        {!files.length && <small>{tr('可在日志窗口拖入文件或目录，支持多选。归档检索仅在本机执行。')}</small>}
      </div>}
      {result && <>
        <div className="log-lib-row wb-compact">
          <strong>{tr('匹配 {0} 条 · 第 {1} 页',{0:number(result.total),1:result.page+1})}</strong>
          {(result.more || result.page>0) && <div className="wb-actions">
            <button type="button" className="wb-icon-btn" aria-label={tr('上一页')} disabled={busy || !result.page} onClick={()=>run(result.page-1)}><ChevronLeft/></button>
            <button type="button" className="wb-icon-btn" aria-label={tr('下一页')} disabled={busy || !result.more} onClick={()=>run(result.page+1)}><ChevronRight/></button>
          </div>}
        </div>
        {(result.partial || selected?.partial) && <p className="log-vault-feedback" role="alert">{tr('部分内容不可读、时间不明或归档不完整，未计入相应结果。')}</p>}
        {!result.rows.length ? <div className="log-vault-blank">{tr('没有匹配的记录')}</div> :
          <div className="log-lib-split" data-selected={!!selected}>
            <div className="log-lib-items" key={result.page}>
              {result.rows.map(row=><button key={row.id} type="button" className="log-lib-hit" title={tr('查看匹配的原文及上下文')}
                aria-pressed={selected?.focus.id===row.id} disabled={busy} onClick={event=>{lastHit.current=event.currentTarget;void run(0,row);}}>
                <small><span title={logName(row)}>{logName(row)}</span><time>{row.timestamp}</time></small>
                <code>{row.message||row.raw}</code>
              </button>)}
            </div>
            {selected ? <NearbyLines selected={selected} onBack={back}/> :
              <div className="log-vault-blank"><FileSearch size={23}/>{tr('选择一条结果，查看相邻日志')}</div>}
          </div>}
      </>}
    </div>
  </dialog>;
}

export default function LogSources({importState,onOpen,disabled,isDark}) {
  useLocale();
  const [opened,toggle]=useState(false);
  useEffect(()=>{
    const hover=e=>{if(e.dataTransfer?.types.includes('Files'))e.preventDefault();};
    const drop=e=>{
      if(!e.dataTransfer?.files?.length || e.defaultPrevented)return;
      e.preventDefault();
      if(disabled || document.querySelector('dialog[open]'))return;
      void onOpen({kind:'drop',files:Array.from(e.dataTransfer.files)});
    };
    window.addEventListener('dragover',hover);window.addEventListener('drop',drop);
    return ()=>{window.removeEventListener('dragover',hover);window.removeEventListener('drop',drop);};
  },[onOpen,disabled]);
  return <>
    <button type="button" className="wb-btn" onClick={()=>toggle(true)} aria-label={tr('日志库')}><FileSearch size={14}/>{tr('日志库')}</button>
    {opened&&createPortal(<Library key={importState?.requestId||'none'} {...{importState,onOpen,isDark}} canImport={!disabled} onClose={()=>toggle(false)}/>,document.body)}
  </>;
}
