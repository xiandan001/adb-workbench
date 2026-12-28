import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Link2, Plus, X } from 'lucide-react';
import { tr, useLocale, formatDateTime } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import { issueLink, issues, linkToIssue, writeIssue } from '../shared/deskBook.js';
import './WorkbenchHome.css';

async function preview({kind,id,line}) {
  const api=window.electronAPI;
  if(kind==='reproduction'){
    const result=await api.reproductionReview(id);
    if(!result.ok)throw Error();
    return result.now.findings.map(item=>'L'+item.line+' · '+item.example).join('\n')||tr('暂无记录');
  }
  if(kind==='saved-log'){
    const rows=await api.deskReadLogMatch({id,line:line??1});
    if(!rows.length)throw Error();
    return rows.map(item=>(item.line===line?'▶ ':'')+'L'+item.line+'  '+item.snippet).join('\n');
  }
  if(kind==='history'||kind==='casebook'){
    const value=await (kind==='history'?api.aiWorkspaceHistoryLoad({id}):api.aiWorkspaceCasebookLoad({id}));
    if(value?.report)return [value.report.result.summary,...value.report.result.nextSteps].join('\n\n');
  }else if(kind==='trace'){
    const value=await api.perfTrace({action:'detail',id});
    if(value?.result)return Object.entries(value.result.summary?.anomalyCounts||{}).map(([key,n])=>key+' × '+n).join(' · ');
  }
  return '';
}

export default function DeskInspector({theme,run,showToast,deviceId,packageName}) {
  useLocale();
  const dialog=useRef(null);
  const [record,select]=useState(null),[items,load]=useState([]),[text,show]=useState('');
  const [title,name]=useState(''),[error,fail]=useState(false);
  useEffect(()=>{
    const inspect=event=>{
      if(!['saved-log','device','apk'].includes(event.detail?.destination?.kind)){
        try {issueLink(event.detail);}catch{return;}
      }
      select(event.detail);fail(false);show('');name(event.detail.title?.slice(0,160)||'');
    };
    window.addEventListener('workbench:link',inspect);
    return ()=>window.removeEventListener('workbench:link',inspect);
  },[]);
  useEffect(()=>{
    const node=dialog.current;
    if(!record)return;
    let alive=true;
    node.showModal();
    if(!record.fields)issues().then(rows=>{if(alive)load(rows.filter(row=>row.phase!=='closed'));}).catch(()=>{if(alive)fail(true);});
    preview(record.destination).then(result=>{if(alive)show(result);}).catch(()=>{if(alive)fail(true);});
    return ()=>{alive=false;node.close();};
  },[record]);
  if(!record)return null;
  const save=async row=>{
    try{
      const base=row||{title,deviceId,packageName,phase:'new',links:[]};
      await writeIssue(linkToIssue(base,record),row);
      showToast(tr('已关联到问题：{0}',{0:base.title}));
      select(null);
    }catch{fail(true);}
  };
  return <dialog ref={dialog} className="wb-desk desk-side" data-dark={isDarkTheme(theme)}
    aria-label={tr('关联问题')} onCancel={()=>select(null)} onClick={event=>{if(event.target===dialog.current)select(null);}}>
    <div>
      <header className="desk-bar"><strong>{record.group||tr('关联记录')}</strong>
        <button aria-label={tr('关闭')} onClick={()=>select(null)}><X size={16}/></button></header>
      <h3 className="break-words text-lg font-semibold">{record.title}</h3>
      {record.description&&<p className="desk-empty select-text break-all">{record.description}</p>}
      {record.fields&&<dl className="my-4 space-y-3 text-sm">
        {record.fields.map(([label,value])=><div key={label}>
          <dt className="desk-empty">{label}</dt><dd className="max-h-60 select-text overflow-auto whitespace-pre-wrap break-all">{value||'—'}</dd>
        </div>)}
      </dl>}
      {record.createdAt&&<p className="desk-empty">{formatDateTime(record.createdAt)}</p>}
      {text&&<p className="mb-3 max-h-[32vh] overflow-auto whitespace-pre-wrap break-words text-sm">{text}</p>}
      {(record.destination.kind==='task'||(record.destination.kind==='saved-log'&&text))&&<button
        onClick={()=>{select(null);window.dispatchEvent(new CustomEvent('workbench:ide',{detail:{
          destination:record.destination,title:record.title,text,
        }}));}}>{tr('IDE 调试')}</button>}
      {record.fields?record.destination.kind==='device'&&record.online&&
        <button className="desk-primary" onClick={()=>{select(null);run({destination:{kind:'reproduction',deviceId:record.destination.id}});}}>
          <ArrowUpRight size={15}/>{tr('复现采证')}</button>:
        record.destination.kind==='saved-log'?<>{error&&<p role="alert">{tr('无法读取或保存本地记录。')}</p>}</>:<>
      <button className="desk-primary" onClick={()=>{select(null);run(record);}}><ArrowUpRight size={15}/>{tr('打开来源')}</button>
      <hr className="my-4 opacity-15"/>
      <h3 className="mb-2 font-semibold">{tr('关联问题')}</h3>
      {error&&<p role="alert">{tr('无法读取或保存本地记录。')}</p>}
      <form className="desk-link" onSubmit={event=>{event.preventDefault();void save();}}>
        <input className="wb-field flex-1" maxLength={240} aria-label={tr('问题标题')} value={title} onChange={e=>name(e.target.value)}/>
        <button disabled={!title.trim()}><Plus size={14}/>{tr('新建问题')}</button>
      </form>
      {items.map(row=><button key={row.id} className="desk-row" onClick={()=>save(row)}><Link2/><span>{row.title}</span><small>{row.project}</small></button>)}
      </>}
    </div>
  </dialog>;
}
