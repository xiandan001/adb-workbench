import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, GitBranch, Globe, Loader2, RefreshCw, Search, X } from 'lucide-react';
import { tr } from '../shared/i18n.js';
import './IdeCleanup.css';

const pageSize=40;
const branchLabel=row=>row.remote?row.remote+'/'+row.name:row.name;

function resolveTarget(data,row){
  if(!row?.remote)return {target:row};
  const tracking=data.local.filter(local=>local.upstream===branchLabel(row));
  const same=tracking.find(local=>local.name===row.name);
  if(same||tracking.length===1)return {target:same||tracking[0]};
  if(tracking.length>1)return {conflict:tr('多个本地分支跟踪此分支，请在本地列表中选择。')};
  if(data.local.some(local=>local.name===row.name))return {conflict:tr('同名本地分支已存在，但未跟踪此远端分支。请在本地列表选择分支。')};
  return {target:row};
}

export default function IdeBranchDialog({data,current,error,busy,disabled,onClose,onRefresh,onSwitch,errorMessage}){
  const dialog=useRef(null),input=useRef(null);
  const [remote,setRemote]=useState(false);
  const [query,setQuery]=useState('');
  const [page,setPage]=useState(0);
  const [choice,select]=useState(null);
  const loading=busy==='gitBranches',switching=busy==='gitSwitch';
  const branch=data?.current??current;
  const matches=useMemo(()=>{
    if(!data)return [];
    const needle=query.trim().toLowerCase();
    const rows=(remote?data.remote:data.local).filter(row=>branchLabel(row).toLowerCase().includes(needle));
    if(!remote){
      const index=rows.findIndex(row=>row.name===branch);
      if(index>0)rows.unshift(...rows.splice(index,1));
    }
    return rows;
  },[data,branch,remote,query]);
  const pages=Math.ceil(matches.length/pageSize),offset=page*pageSize;
  const visible=matches.slice(offset,offset+pageSize);
  const {target,conflict}=resolveTarget(data,visible.includes(choice)?choice:null);
  const isCurrent=target&&!target.remote&&target.name===branch;
  const stale=error==='GIT_BRANCH_STALE'||error==='GIT_BRANCH_INVALID';
  const refresh=network=>{
    select(null);setPage(0);
    return onRefresh(network);
  };
  useEffect(()=>{
    const node=dialog.current;
    node.showModal();
    input.current?.focus();
    return ()=>node.close();
  },[]);

  return <dialog ref={dialog} className="ide-clean-dialog ide-branch-dialog" aria-labelledby="ide-branch-title"
    onCancel={event=>{event.preventDefault();if(!switching)onClose();}}>
    <header className="ide-section-head">
      <h3 id="ide-branch-title" className="ide-label"><GitBranch/>{tr('切换分支')}</h3>
      <button type="button" className="ide-clean-icon" disabled={switching} aria-label={tr('关闭')} onClick={onClose}><X/></button>
    </header>
    <small className="ide-label">{tr('当前分支')} <strong className="ide-truncate" title={branch||'HEAD'}>{branch||'HEAD'}</strong>
      {data?.head&&<code>{data.head.slice(0,9)}</code>}
    </small>
    <div className="ide-branch-search">
      <Search/>
      <input ref={input} type="search" className="wb-field" placeholder={tr('搜索分支')} aria-label={tr('搜索分支')}
        value={query} disabled={switching} onChange={e=>{setQuery(e.target.value);setPage(0);select(null);}}/>
    </div>
    <div className="ide-section-head">
      <div className="ide-clean-options">
        {[false,true].map(network=><button key={String(network)} type="button" disabled={switching}
          aria-pressed={remote===network} onClick={()=>{setRemote(network);setPage(0);select(null);}}>
          {network?tr('远端分支'):tr('本地分支')}<span>{data?.[network?'remote':'local'].length}</span>
        </button>)}
      </div>
      <button type="button" className="ide-link" disabled={disabled}
        onClick={()=>refresh(!!data?.remotes.length)}>
        {loading?<Loader2 className="animate-spin"/>:<RefreshCw/>}
        {data?.remotes.length?tr('刷新远端'):tr('刷新')}
      </button>
    </div>
    <div className="ide-branch-list" key={remote+':'+page+':'+query} aria-busy={loading}>
      {loading?<span role="status">{tr('正在读取分支…')}</span>:visible.length?visible.map(row=>{
        const label=branchLabel(row),here=!remote&&row.name===branch;
        return <button key={label} type="button" title={label} aria-label={label}
          aria-pressed={row===choice} disabled={disabled||here||stale} onClick={()=>select(row)}>
          {remote?<Globe/>:<GitBranch/>}
          <span className="ide-truncate">{label}</span>
          {here?<span className="ide-ok">{tr('当前分支')}</span>:row===choice?<Check/>:<code>{row.oid.slice(0,9)}</code>}
        </button>;
      }):!error&&<span>{query.trim()?tr('没有匹配的分支'):remote&&data?.remotes.length?
        tr('暂无远端分支，请刷新远端。'):tr('暂无可用分支')}</span>}
    </div>
    {pages>1&&<div className="ide-section-head">
      <button type="button" disabled={disabled||!page} onClick={()=>{select(null);setPage(page-1);}}>{tr('上一页')}</button>
      <small>{page+1} / {pages}</small>
      <button type="button" disabled={disabled||page+1===pages} onClick={()=>{select(null);setPage(page+1);}}>{tr('下一页')}</button>
    </div>}
    {(error||conflict)&&<div role="alert" className="ide-error">{error?errorMessage(error):conflict}</div>}
    <div className="ide-branch-hint" role="status">
      {target&&<strong>{isCurrent?tr('当前分支'):target.remote?tr('创建本地分支并跟踪远端'):tr('切换到本地分支')} · {target.name}</strong>}
      <small>{tr('保留本地改动，不自动清理。若切换会覆盖文件，将停止操作。')}</small>
    </div>
    <footer className="ide-buttons">
      <button type="button" disabled={switching} onClick={onClose}>{tr('取消')}</button>
      <button type="button" className="desk-primary" disabled={disabled||!target||isCurrent||stale}
        onClick={()=>onSwitch({current:data.current,head:data.head,branch:target.name,remote:target.remote||'',oid:target.oid})}>
        {switching?<Loader2 className="animate-spin"/>:<GitBranch/>}
        {switching?tr('正在切换…'):target?.remote?tr('创建并切换'):tr('切换分支')}
      </button>
    </footer>
  </dialog>;
}
