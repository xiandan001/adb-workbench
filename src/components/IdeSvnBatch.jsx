import {useEffect,useRef,useState} from 'react';
import {Check,CheckCircle2,ChevronDown,Copy,FolderOpen,Loader2,Pencil,Send,UploadCloud,X} from 'lucide-react';
import {serviceBase,svnTarget} from '../shared/ideSvn.js';
import {tr,useLocale} from '../shared/i18n.js';
import {svnReason} from '../shared/ideSvnFeedback.js';
import './IdeSvnBatch.css';

const invoke=request=>window.electronAPI.deskIde(request).catch(()=>({ok:false}));
const call=(op,fields)=>invoke({action:'library',op,...fields});
const stop=()=>invoke({action:'svnCancel'});
const target=row=>row.url||svnTarget(row,row.name);
const phases=()=>({check:tr('核验 APK'),upload:tr('上传到 SVN'),prepare:tr('准备发布'),publish:tr('发布到 FSCP')});

function Fields({value,change,disabled,common}){
  return <div className="ide-svn-batch-fields">
    {[['parent',tr('父目录')],['subdir',tr('子目录')],['repository',tr('SVN 仓库地址')]].map(([key,label])=>
      <label key={key}>{label}
        <input className="wb-field" spellCheck={false} disabled={disabled} maxLength={key==='repository'?2048:255}
          value={value[key]||''} placeholder={common?tr('留空不变'):label} onChange={e=>change({[key]:e.target.value})}/>
      </label>)}
  </div>;
}

function Item({row,disabled,conflict,active,change}){
  const [expanded,expand]=useState(false);
  const issue=conflict?'SVN_CONFLICT':row.code||(!row.available&&!row.uploaded?'SVN_CLIENT':!target(row)?'SVN_TARGET':'');
  const label=row.published?tr('已发布到 FSCP'):row.uploaded?tr('已上传到 SVN'):tr('待上传');
  return <article className="ide-svn-batch-apk" data-active={!!active} data-enabled={row.enabled}>
    <div className="ide-svn-batch-row">
      <input type="checkbox" className="ide-clean-check" aria-label={row.name} checked={row.enabled}
        disabled={disabled||row.published} onChange={e=>change({enabled:e.target.checked})}/>
      <div className="ide-svn-batch-title">
        <div><strong title={row.channel}>{row.channel}</strong><span title={row.name}>{row.name}</span></div>
        <small title={target(row)}><FolderOpen/>{row.parent||'—'} / {row.subdir||'—'}</small>
      </div>
      <span className={row.uploaded?'ide-ok':''}>{active||label}</span>
      <button className="ide-link" aria-expanded={expanded} title={tr('上传目标')} aria-label={tr('上传目标')+' · '+row.name}
        onClick={()=>expand(!expanded)}>{!expanded&&!row.uploaded?<Pencil/>:<ChevronDown/>}</button>
    </div>
    {issue&&row.enabled&&!active&&<small className="ide-error">{svnReason(issue)}</small>}
    {expanded&&<div className="ide-svn-batch-edit">
      <small>{[row.project,row.variant,row.packageName].filter(Boolean).join(' · ')}</small>
      {!row.uploaded&&<Fields {...{disabled,change}} value={row}/>}
      <code>{target(row)||'—'}</code>
    </div>}
  </article>;
}

export default function IdeSvnBatch({selection,close}){
  useLocale();
  const dialog=useRef(null), pending=useRef(false);
  const [rows,setRows]=useState([]),[token,setToken]=useState('');
  const [busy,work]=useState('detect'),[progress,track]=useState(null),[error,warn]=useState('');
  const [common,fields]=useState({}),[remarks,edit]=useState(''),[fscp,service]=useState('');
  const [copied,copy]=useState(false);
  useEffect(()=>{
    const node=dialog.current;
    node.showModal();
    let live=true;
    queueMicrotask(async()=>{
      if(!live)return;
      pending.current=true;
      const result=await call('svnBatchPrepare',{ids:selection.map(row=>row.id)});
      pending.current=false;
      if(!live)return;
      if(result.ok){
        setToken(result.token);
        setRows(result.items.map(row=>({...row,enabled:!row.code})));
      }else warn(svnReason(result.code));
      work('');
    });
    return ()=>{live=false;node.close();if(pending.current)void stop();};
  },[selection]);
  useEffect(()=>{
    if(!token||!busy)return;
    let timer,live=true,cursor=0;
    async function poll(){
      const value=await invoke({action:'svnBatchStatus',token,cursor});
      if(!live)return;
      if(value.progress){
        const finished=value.progress.finished;
        if(finished.length){
          cursor+=finished.length;
          const updates=new Map(finished.map(row=>[row.id,row]));
          setRows(list=>list.map(row=>updates.has(row.id)?{...row,...updates.get(row.id)}:row));
        }
        track(value.progress);
      }
      timer=setTimeout(poll,500);
    }
    timer=setTimeout(poll,300);
    return ()=>{live=false;clearTimeout(timer);};
  },[token,busy]);

  const selected=rows.filter(row=>row.enabled&&!row.published);
  const upload=selected.filter(row=>!row.uploaded);
  const completed=rows.filter(row=>row.uploaded);
  const manual=selected.some(row=>!row.fscpConfigured);
  const urls=new Set(),conflicts=new Set();
  for(const row of selected){
    const url=target(row);
    if(!url)continue;
    if(urls.has(url))conflicts.add(url);
    urls.add(url);
  }
  const blocked=!!busy||!!conflicts.size||upload.some(row=>!target(row)||!row.available);

  function patch(row,changes){
    setRows(list=>list.map(item=>item.id===row.id?{...item,...changes,code:''}:item));
    warn('');
  }
  function applyCommon(){
    const changes=Object.fromEntries(Object.entries(common).filter(([,value])=>value.trim()));
    setRows(list=>list.map(item=>item.enabled&&!item.uploaded?{...item,...changes,code:''}:item));
    fields({});warn('');
  }
  async function execute(mode){
    if(pending.current||blocked)return;
    pending.current=true;work(mode);track(null);warn('');copy(false);
    const items=(mode==='publish'?selected:upload).map(({id,repository,parent,subdir})=>({id,repository,parent,subdir}));
    const result=await call('svnBatchRun',{token,mode,items,remarks,fscp});
    pending.current=false;work('');track(null);
    if(result.cancelled)return;
    if(!result.ok){warn(svnReason(result.code));return;}
    const updated=new Map(result.items.map(item=>[item.id,item]));
    const included=new Set(items.map(item=>item.id));
    setRows(list=>list.map(row=>{
      if(!included.has(row.id))return row;
      const item=updated.get(row.id);
      return {...row,...item,...(!item.uploaded&&{parent:row.parent,subdir:row.subdir,repository:row.repository})};
    }));
    if(result.interrupted)warn(svnReason('STALE'));
  }
  const failed=selected.filter(row=>row.code).length;
  const publishTitle=upload.length?tr('上传并发布到 FSCP'):tr('批量发布到 FSCP');
  const counts=tr('已上传 {0} · 已发布 {1}',{0:completed.length,1:rows.filter(row=>row.published).length});
  const total=rows.length;
  return <dialog ref={dialog} className="ide-clean-dialog ide-svn ide-svn-batch" aria-labelledby="ide-svn-batch-title"
    onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <div className="ide-section-head">
      <strong className="ide-label" id="ide-svn-batch-title"><UploadCloud/>{tr('批量上传 SVN')} · {selection.length}</strong>
      <button aria-label={tr('关闭')} disabled={!!busy} onClick={close}><X/></button>
    </div>
    {!!total&&<>
      <div className="ide-section-head">
        <span className="ide-label">{completed.length===total&&<CheckCircle2 className="ide-ok"/>}{counts}
          {!!failed&&<small className="ide-error">{tr('失败')} {failed}</small>}</span>
        {!!completed.length&&<button className="ide-link" onClick={async()=>{
          try{await navigator.clipboard.writeText(completed.map(row=>row.url).join('\n'));copy(true);}
          catch{warn(tr('复制失败，请手动复制。'));}
        }}>{copied?<Check/>:<Copy/>}{copied?tr('已复制'):tr('复制全部地址')}</button>}
      </div>
      <div className="ide-svn-batch-list">
        {rows.map(row=><Item key={row.id} row={row} disabled={!!busy} conflict={conflicts.has(target(row))}
          active={progress?.id===row.id&&phases()[progress.phase]} change={changes=>patch(row,changes)}/>)}
      </div>
      {!busy&&rows.some(row=>!row.published)&&<details className="ide-svn-batch-common">
        <summary><ChevronDown/>{tr('批量设置与更新说明')}</summary>
        <div>
          {!!upload.length&&<>
            <Fields common value={common} change={changes=>fields({...common,...changes})}/>
            <button disabled={!Object.values(common).some(v=>v.trim())} onClick={applyCommon}>{tr('应用到选中的未上传项')}</button>
          </>}
          <label>{tr('更新说明')}
            <textarea className="wb-field" rows={2} value={remarks} maxLength={4000}
              placeholder={tr('留空则按各项目的 Git 提交自动生成')} onChange={e=>edit(e.target.value)}/>
          </label>
        </div>
      </details>}
      {!busy&&manual&&<label>{tr('FSCP 服务地址')}<input className="wb-field" maxLength={2048}
        value={fscp} autoComplete="off" onChange={e=>service(e.target.value)}/></label>}
    </>}
    {error&&<div className="ide-error" role="alert">{error}</div>}
    <footer className="ide-svn-actions">
      {busy?<><span className="ide-label" role="status"><Loader2 className="animate-spin"/>
        {busy==='detect'?tr('正在识别仓库和分支…'):progress?
          (progress.index+1)+' / '+progress.total+' · '+phases()[progress.phase]:tr('等待确认')}</span>
        <button onClick={stop}>{tr('取消')}</button></>:<>
        {!total||rows.every(row=>row.published)?<button className="desk-primary" onClick={close}>{tr('关闭')}</button>:<>
          <small>{tr('已选 {0} 项',{0:selected.length})}</small>
          {!!upload.length&&<button disabled={blocked} onClick={()=>execute('upload')}><UploadCloud/>{tr('仅上传 SVN')}</button>}
          <button className="desk-primary" disabled={blocked||!selected.length||manual&&!serviceBase(fscp)}
            onClick={()=>execute('publish')}><Send/>{publishTitle}</button>
        </>}
      </>}
    </footer>
  </dialog>;
}
