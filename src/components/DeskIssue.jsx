import ChoiceMenu from './ChoiceMenu.jsx';
import IssueEvidence from './IssueEvidence.jsx';
import { useEffect, useRef, useState } from 'react';
import { saveDraft } from '../shared/deskBook.js';
import WindowedDeviceList from './WindowedDeviceList.jsx';
import { ArrowLeft, ArrowUpRight, Check, ChevronDown, CirclePlus, ClipboardPenLine, Download, FlaskConical, History, Link2, NotebookPen, Plus, ScanLine, Smartphone, Sparkles, Trash2, X } from 'lucide-react';
import { applicationForDevice } from '../shared/applicationContext.js';
import './DeskIssue.css';
import { tr, useLocale, formatDateTime } from '../shared/i18n.js';
import { phases, linkKinds, exportIssue, linkToIssue, writeIssue, eraseIssue, phaseLabel } from '../shared/deskBook.js';

const notes = () => [
  ['observed',tr('已确认的现象')],['cause',tr('已确认原因')],['excluded',tr('已排除')],['next',tr('下一步')],['verification',tr('复测结果')],
  ['notes',tr('排查笔记')],
];

function exportNote(issue) {
  const url = URL.createObjectURL(new Blob([exportIssue(issue)],{ type:'application/json' }));
  const a = document.createElement('a');
  a.href=url;a.download='issue-'+issue.id+'.json';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
}

export default function DeskIssue({ issue, draftKey, restored, project, activeId, packageName, applicationMemory, devices, onClose, onSaved, run, capture, showToast, records }) {
  useLocale();
  const contextFor=deviceId=>{
    const device=devices.find(row=>row.id===deviceId);
    const app=deviceId===activeId?packageName:applicationMemory&&applicationForDevice(applicationMemory,deviceId);
    return {deviceId,packageName:deviceId ? app||'' : '',firmware:device?.proof?.version||device?.systemVersion||''};
  };
  const [draft,set]=useState(()=>issue||{project,title:'',phase:'new',...contextFor(activeId||''),links:[]});
  const [details,setDetails]=useState(false);
  const topics=notes();
  const [note,setNote]=useState(()=>topics.find(([key])=>issue?.[key])?.[0]);
  const hasTitle=Boolean(draft.title.trim());
  const [undo,remember]=useState([]);
  const [busy,pending]=useState(false),[dirty,mark]=useState(!issue||restored);
  const [picker,toggle]=useState(false);
  const [query,filter]=useState('');
  const lock=useRef(false),editing=useRef(issue);
  const online=devices.some(d=>d.id===draft.deviceId&&d.status==='device');
  const staged=useRef(null);
  useEffect(()=>{
    if(!dirty&&draft.id)onSaved?.(draft.id);
  },[dirty,draft.id,onSaved]);
  useEffect(()=>{
    const linked=event=>{
      const row=event.detail;
      if(row.id!==editing.current?.id)return;
      editing.current=row;
      set(old=>({...old,links:row.links,phase:row.phase,updated:row.updated}));
    };
    window.addEventListener('desk:capture-linked',linked);
    return ()=>window.removeEventListener('desk:capture-linked',linked);
  },[]);
  useEffect(()=>()=>{
    const item=staged.current;
    if(item&&!item.saving){
      clearTimeout(item.timer);
      void saveDraft(draftKey,item.value).then(()=>window.dispatchEvent(new Event('desk:changed')))
        .catch(()=>showToast(tr('未能保存问题，请检查本机可用空间。')));
    }
  },[draftKey,showToast]);
  const update=patch=>{
    const value={...draft,...patch};
    mark(true);set(value);
    clearTimeout(staged.current?.timer);
    const timer=setTimeout(()=>{void saveDraft(draftKey,value).catch(()=>showToast(tr('未能保存问题，请检查本机可用空间。')));},350);
    staged.current={value,timer};
  };
  const commit=async (value=draft,back=false)=>{
    if (lock.current||!value.title.trim()) return;
    lock.current=true;pending(true);
    try {
      const entry=staged.current;
      clearTimeout(entry?.timer);
      if(entry)entry.saving=true;
      const saved=await writeIssue(value,draft.id?draft:null,draftKey);
      if(staged.current!==entry){
        editing.current=saved;
        set(row=>({...row,id:saved.id,created:saved.created}));
        return;
      }
      staged.current=null;
      if(!back&&editing.current)remember(list=>[editing.current,...list].slice(0,20));
      editing.current=saved;set(saved);mark(false);return saved;
    } catch {
      const entry=staged.current;
      if(entry?.saving){
        entry.saving=false;
        await saveDraft(draftKey,entry.value).then(()=>window.dispatchEvent(new Event('desk:changed'))).catch(()=>{});
      }
      showToast(tr('未能保存问题，请检查本机可用空间。'));
    }
    finally {lock.current=false;pending(false);}
  };
  const apply=async patch=>{ const next={...draft,...patch};update(patch);if(next.title.trim())await commit(next); };
  const leave=async action=>{if(!dirty||await commit())action();};
  const linked=picker&&new Set(draft.links.map(row=>row.kind+':'+row.id));
  const matches=picker&&records.filter(row=>linkKinds.includes(row.destination.kind)&&!linked.has(row.id)
    && [row.title,row.description,row.group].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const openLink=link=>leave(()=>run({destination:{kind:link.kind,id:link.id,
    ...(link.kind==='saved-log'?{line:link.line}:{}),
    ...(link.kind==='reproduction'?{issueId:editing.current.id,deviceId:draft.deviceId}:{})}}));
  const source=draft.links.find(link=>link.kind==='reproduction');
  const analyze=async()=>{
    if(lock.current)return;
    lock.current=true;pending(true);
    try{
      const result=await window.electronAPI.reproductionAnalyze({links:draft.links,issue:{
        title:draft.title,deviceId:draft.deviceId,firmware:draft.firmware,packageName:draft.packageName,
        observed:draft.observed,cause:draft.cause,excluded:draft.excluded,next:draft.next,
        verification:draft.verification,notes:draft.notes
      }});
      if(!result?.ok)throw Error(result?.error||tr('证据读取失败。'));
    }catch(error){showToast(error.message);}
    finally{lock.current=false;pending(false);}
  };
  return <section className="desk-issue">
    <div className="desk-bar">
      <button onClick={onClose}><ArrowLeft size={15}/>{tr('问题工作区')}</button>
      {draft.id&&<div className="desk-controls">
        {!!undo.length&&<button disabled={busy} onClick={async()=>{if(await commit(undo[0],true))remember(undo.slice(1));}}><History size={15}/>{tr('撤销')}</button>}
        <button disabled={busy||!hasTitle} onClick={async()=>{
          const row=dirty?await commit():draft;
          if(row)exportNote(row);
        }}><Download size={15}/>{tr('导出交接卡')}</button>
        <button className="wb-icon-btn wb-danger" aria-label={tr('删除问题')} title={tr('删除问题')} disabled={busy} onClick={async()=>{
          clearTimeout(staged.current?.timer);staged.current=null;
          try{await eraseIssue(draft.id);onClose();}catch{showToast(tr('删除失败'));}
        }}><Trash2 size={15}/></button>
      </div>}
    </div>
    <div className="desk-paper issue-compose">
      <div className="issue-heading">
        <h3>{draft.id?<ClipboardPenLine/>:<CirclePlus/>}{draft.id?tr('编辑问题'):tr('新建问题')}</h3>
        <ChoiceMenu compact={false} value={draft.phase} aria-label={tr('状态')} onChange={e=>apply({phase:e.target.value})}>
          {phases.map(key=><option key={key} value={key}>{phaseLabel(key)}</option>)}
        </ChoiceMenu>
      </div>
      <div className="desk-title">
        <input autoFocus={!draft.id} required aria-label={tr('问题标题')} placeholder={tr('用一句话描述遇到的问题')}
          maxLength={240} value={draft.title} onChange={e=>update({title:e.target.value})}
          onKeyDown={e=>{
            if(e.key==='Enter'&&!e.nativeEvent.isComposing&&e.keyCode!==229&&!e.repeat&&dirty&&hasTitle)void commit();
          }}/>
        <button disabled={!dirty||busy||!hasTitle} className="desk-primary"
          title={!hasTitle?tr('请先填写问题标题'):dirty?tr('按 Enter 保存'):tr('已保存')}
          onClick={()=>commit()}><Check size={16}/>{dirty?tr('保存'):tr('已保存')}</button>
      </div>
      {!draft.id&&<p className="issue-hint">{tr('写下问题即可保存，也可以直接开始采证。')}</p>}
      <div className="issue-context">
        <Smartphone size={16} aria-hidden="true"/>
        <ChoiceMenu compact={false} aria-label={tr('关联设备')} value={draft.deviceId} onChange={e=>{
          if(e.target.value!==draft.deviceId)update(contextFor(e.target.value));
        }}>
          <option value="">{tr('不指定设备')}</option>
          {draft.deviceId&&!devices.some(d=>d.id===draft.deviceId)&&<option value={draft.deviceId}>{draft.deviceId} · {tr('离线')}</option>}
          {devices.map(d=><option key={d.id} value={d.id}>{d.model||d.id} · {d.id}</option>)}
        </ChoiceMenu>
        {!details&&[draft.project,draft.packageName].filter(Boolean).map((value,index)=><small key={index} title={value}>{value}</small>)}
        <button aria-expanded={details} onClick={()=>setDetails(!details)}>{tr('补充信息')}<ChevronDown size={15}/></button>
      </div>
      {details&&<div className="desk-fields">
        {[['project',tr('项目')],['owner',tr('负责人')],['firmware',tr('固件版本')],['packageName',tr('应用包名')]].map(([key,label])=>
          <label key={key}>{label}<input className="wb-field" placeholder={tr('可选')} maxLength={240} value={draft[key]||''} onChange={e=>update({[key]:e.target.value})}/></label>)}
      </div>}
    </div>
    <section className="desk-paper issue-evidence">
      <h3><Link2/>{tr('证据与复测')}<small>{draft.links.length}</small>
        <button className="ml-auto" aria-expanded={picker} onClick={()=>toggle(!picker)}>{picker?<X/>:<Plus/>}{picker?tr('收起'):tr('关联记录')}</button>
      </h3>
      {source&&<IssueEvidence key={source.id} source={source} deviceId={draft.deviceId} online={online}
        device={devices.find(d=>d.id===draft.deviceId)} packageName={draft.packageName}
        locked={busy||!draft.title.trim()} run={run} beforeRepeat={async()=>dirty?(await commit())?.id:editing.current?.id}
        onPin={text=>{
          if(draft.notes?.includes(text))return;
          const notes=[draft.notes,text].filter(Boolean).join('\n');
          if(notes.length>8000){showToast(tr('笔记已满，原内容已保留。'));return;}
          setNote('notes');void apply({notes});
        }}/>}
      <div className="desk-controls issue-actions">
        <button disabled={busy||!online||!hasTitle} title={!online?tr('选择在线设备后可复现采证'):!hasTitle?tr('请先填写问题标题'):undefined}
          onClick={()=>leave(()=>capture(draft.deviceId,editing.current))}><ScanLine/>{tr('复现采证')}</button>
        <button disabled={busy||!hasTitle} onClick={()=>leave(analyze)}><Sparkles/>{tr('AI 分析')}</button>
        <button disabled={busy||!hasTitle} onClick={()=>leave(()=>run({action:'tab:tasks'}))}><FlaskConical/>{tr('测试中心')}</button>
      </div>
      {picker&&<div className="desk-picker">
        <input className="wb-field" value={query} onChange={e=>filter(e.target.value)} placeholder={tr('搜索已有记录')} aria-label={tr('搜索已有记录')}/>
        <WindowedDeviceList key={query} className="max-h-52 overflow-auto" items={matches} itemHeight={44} itemKey={r=>r.id}>
          {row=><button key={row.id} className="desk-row" disabled={busy} onClick={()=>apply(linkToIssue(draft,row))}>
            <Plus/><span>{row.title}</span><small>{row.group}</small></button>}
        </WindowedDeviceList>
        {!matches.length&&<p className="desk-empty">{tr('暂无记录')}</p>}
      </div>}
      {!draft.links.length&&!picker&&<p className="desk-empty">{tr('可关联测试、复现、跟踪、报告和 AI 对话。')}</p>}
      {draft.links.map((link,i)=><div key={link.kind+link.id} className="desk-link">
        <button className="desk-row" onClick={()=>openLink(link)}><ArrowUpRight/><span>{link.title}</span>
        <small>{link.createdAt&&formatDateTime(link.createdAt)}</small></button>
        <button disabled={busy} aria-label={tr('解除关联')} onClick={()=>apply({links:draft.links.filter((_,n)=>n!==i)})}><X size={14}/></button></div>)}
    </section>
    <section className="desk-paper issue-journal">
      <h3><NotebookPen/>{tr('排查记录')}<small>{tr('选择要补充的内容')}</small></h3>
      <div className="issue-topics">
        {topics.map(([key,label])=><button key={key} aria-pressed={note===key}
          onClick={()=>setNote(note===key?null:key)}>
          {draft[key]?.trim()?<Check size={14}/>:<Plus size={14}/>}{label}
        </button>)}
      </div>
      {topics.map(([key,label])=>note===key&&<label className="desk-note" key={key}>
        <textarea className="wb-field" autoFocus={!draft[key]} rows={3} aria-label={label} placeholder={label} maxLength={8000} value={draft[key]||''}
          onChange={e=>update({[key]:e.target.value})}/>
      </label>)}
    </section>
  </section>;
}
