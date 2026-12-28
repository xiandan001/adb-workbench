import IdeOverview from './IdeOverview.jsx';
import ChoiceMenu from './ChoiceMenu.jsx';
import { createElement, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, CirclePlus, CodeXml, FileUp, FolderKanban, Gauge, History, LayoutGrid, Settings2, Smartphone } from 'lucide-react';
import { tr, useLocale, formatDateTime } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import { issues, writeIssue, importIssue, phaseLabel } from '../shared/deskBook.js';
import { recoveryList,forgetDraft,saveDraft } from '../shared/deskBook.js';
import { issueFromLog } from '../shared/logBridge.js';
import { issueId, openIssueKey, selectedIssueKey, previousIssue, resumeIssue } from '../shared/deskIssueScene.js';
import useWorkbenchSearch from './useWorkbenchSearch.js';
import DeskRecovery from './DeskRecovery.jsx';
import DeskMonitor from './DeskMonitor.jsx';
import DeskExtensions from './DeskExtensions.jsx';
import DeskIssue from './DeskIssue.jsx';
import WindowedDeviceList from './WindowedDeviceList.jsx';
import './WorkbenchHome.css';
import './WorkbenchTabs.css';

const startKey='workbench.start-page';
const projectKey='workbench.active-project';
function preference(key) {
  try { return localStorage.getItem(key)||''; } catch { return ''; }
}
export default function WorkbenchHome({ theme, devices, names, activeDeviceId, packageName, applicationMemory, request, onLogOpened, run, restore, capture, showToast }) {
  useLocale();
  const [startup,setStartup]=useState(()=>preference(startKey));
  const [project,setProject]=useState(()=>preference(projectKey));
  const [items,setItems]=useState([]);
  const [backups,setBackups]=useState([]);
  const [newKey,setKey]=useState(()=>crypto.randomUUID());
  const [recovery,preview]=useState(null);
  const [loaded,setLoaded]=useState(false);
  const [selected,setSelected]=useState('');
  const [tab,setTab]=useState('overview');
  const [initial]=useState(()=>previousIssue(request));
  const resume=useRef(initial);
  const [reviewDraft,setReviewDraft]=useState(false);
  const [failure,setFailure]=useState(false);
  const [jobs,setJobs]=useState([]);
  const file=useRef(null);
  const {records,loading,error}=useWorkbenchSearch(true);
  const reload=useCallback(async()=>{
    try {
      const [list,local]=await Promise.all([issues(),recoveryList()]);
      setItems(list);setBackups(local);setFailure(false);
      if(resume.current){
        const scene=resumeIssue(resume.current,project,list,local);
        resume.current='';
        if(scene?.id)setSelected(scene.id);
        if(scene?.reviewDraft){setTab('problems');setReviewDraft(true);}
      }
    }
    catch { setFailure(true); }
    finally { setLoaded(true); }
  },[project]);
  const openedLog=useRef('');
  useEffect(()=>{
    if (!request?.log || openedLog.current===request.requestId) return;
    openedLog.current=request.requestId;
    const draft=issueFromLog(request.log,{project,devices});
    setKey(request.requestId);
    preview({key:'new',issue:draft});
    void saveDraft(request.requestId,draft).then(()=>reload()).catch(()=>showToast(tr('未能保存问题，请检查本机可用空间。')));
    onLogOpened?.(request.requestId);
  },[request,project,devices,reload,onLogOpened,showToast]);
  useEffect(()=>{
    let live=true,changed=false;
    const update=data=>{ if(live&&Array.isArray(data?.items))setJobs(data.items.filter(job=>['running','cancelling','failed'].includes(job.status))); };
    const api=window.electronAPI;
    const off=api?.onWorkbenchActivity?.(data=>{changed=true;update(data);});
    api?.workbenchActivityList?.().then(data=>{if(!changed)update(data);}).catch(()=>{});
    const refresh=()=>void reload();
    window.addEventListener('desk:changed',refresh);
    refresh();
    return ()=>{live=false;off?.();window.removeEventListener('desk:changed',refresh);};
  },[reload]);
  const remember=useCallback((key,value)=>{
    try {localStorage.setItem(key,value);}catch {showToast(tr('保存偏好失败'));}
  },[showToast]);
  const rememberIssue=useCallback(id=>{
    const saved=issueId(id);
    remember(openIssueKey,saved);
    if(saved)remember(selectedIssueKey,saved);
  },[remember]);
  const chooseProject=value=>{setProject(value);remember(projectKey,value);window.dispatchEvent(new Event('desk:project'));};
  const open=id=>{
    resume.current='';
    setReviewDraft(false);
    if(id==='new')setKey(crypto.randomUUID());
    preview(backups.find(row=>row.key===id)||null);
    setSelected(id);
    if(!issueId(id))rememberIssue('');
  };
  useEffect(()=>{
    if (!request?.id) return;
    resume.current='';
    setReviewDraft(false);
    if(!issueId(request.id))rememberIssue('');
    if (['overview','problems','monitor','extensions'].includes(request.id)) {
      setSelected('');setTab(request.id);
    } else setSelected(request.id);
  },[request,rememberIssue]);
  const restored=recovery?.key===selected?recovery:null;
  const active=restored?.issue||items.find(row=>row.id===selected);
  const candidates=backups.filter(row=>!project||row.issue.project===project);
  const visible=items.filter(item=>!project||item.project===project);
  const projects=[...new Set(items.map(item=>item.project).concat(project).filter(Boolean))];
  const ongoing=visible.filter(item=>item.phase!=='closed');
  const latest=ongoing.find(item=>item.id===preference(selectedIssueKey))||ongoing[0];
  const available=devices.filter(d=>d.status==='device');
  const chooseDevice=id=>run({destination:{kind:'device',id}});
  const importFile=async event=>{
    const [entry]=event.target.files;event.target.value='';
    if(!entry)return;
    try {
      if(entry.size>1024*1024)throw Error('size');
      open((await writeIssue(importIssue(await entry.text()))).id);
    } catch {showToast(tr('无法导入问题记录，请检查文件格式。'));}
  };
  const dark=isDarkTheme(theme);
  const pages=[['overview',tr('概览'),LayoutGrid],['problems',tr('问题工作区'),FolderKanban],['monitor',tr('应用性能'),Gauge]];
  return <div className="wb-desk" data-dark={dark}>
    {(!selected || (!active && selected !== 'new')) && <div className="desk-bar">
      <nav className="workbench-tabs" data-dark={dark} aria-label={tr('工作台')}>
        {pages.map(([id,name,icon])=>
          <button key={id} type="button" aria-pressed={!selected&&tab===id} onClick={()=>{open('');setTab(id);}}>
            {createElement(icon,{'aria-hidden':true})}{name}
          </button>)}
      </nav>
      <div className="desk-controls desk-home-actions">
        <button className="desk-open-ide" aria-label={tr('开发调试')} title={tr('开发调试工作区')}
          onClick={()=>window.dispatchEvent(new Event('workbench:ide'))}><CodeXml size={17}/><span>{tr('开发调试')}</span></button>
        <div className="desk-project-tools">
        <ChoiceMenu aria-label={tr('项目')} value={project} onChange={event=>{chooseProject(event.target.value);open('');setTab('problems');}}>
          <option value="">{tr('全部项目')}</option>
          {projects.map(p=><option key={p} value={p}>{p}</option>)}
        </ChoiceMenu>
        <details className="desk-prefs">
          <summary aria-label={tr('启动页面')} title={tr('启动页面')}><Settings2 size={16}/></summary>
          <div className="desk-paper">
            {Object.entries({recovery:tr('恢复中心'),extensions:tr('扩展')}).map(([id,label])=>
              <button key={id} onClick={e=>{open('');setTab(id);e.currentTarget.closest('details').open=false;}}>{label}</button>)}
            <strong>{tr('启动页面')}</strong>
            {[['',tr('上次页面')],['devices',tr('设备列表')],['home',tr('工作台')]].map(([id,label])=>
              <button key={id} aria-pressed={startup===id} onClick={e=>{setStartup(id);remember(startKey,id);e.currentTarget.closest('details').open=false;}}>{label}</button>)}
          </div>
        </details>
        </div>
        <button className="desk-primary" onClick={()=>open('new')}><CirclePlus size={15}/>{tr('新建问题')}</button>
      </div>
    </div>}
    {failure&&<button role="alert" onClick={reload}>{tr('无法读取本地问题，点击重试')}</button>}
    {selected ? (active||selected==='new'?<DeskIssue key={selected==='new'?newKey:selected} issue={active} restored={!!restored}
      draftKey={selected==='new'?newKey:selected.replace(/^draft:/,'')} devices={devices} project={project} applicationMemory={applicationMemory}
      activeId={activeDeviceId} packageName={packageName} run={run} capture={capture} showToast={showToast} records={records}
      onSaved={rememberIssue} onClose={()=>{open('');setTab('problems');}}/>:loaded&&<button onClick={()=>open('')}>{tr('问题记录已不存在')}</button>) :
      tab==='overview'?<>
        <section className="desk-focus">
          <div className="min-w-0">
            <h3>{latest?tr('继续上次排查'):tr('开始一次排查')}</h3>
            <strong>{latest?.title||tr('从设备或已有材料开始')}</strong>
            <p>{latest?.next || latest?.observed || (available.length?tr('选择在线设备复现问题，或导入已有证据。'):tr('连接设备后即可采集，离线也可以查看已有记录。'))}</p>
          </div>
          <button className="desk-primary" onClick={()=>latest?open(latest.id):run({action:'tab:devices'})}>{latest?tr('继续排查'):tr('设备列表')}<ArrowRight size={16}/></button>
        </section>
        <IdeOverview compact device={devices.find(row=>row.id===activeDeviceId)} currentPackage={packageName}/>
        <div className="desk-grid">
          <section className="desk-paper"><h3><Smartphone/>{tr('在线设备')} <small>{available.length} / {devices.length}</small></h3>
            {available.slice(0,4).map(device=><button className="desk-row" key={device.id} onClick={()=>chooseDevice(device.id)}>
              <span className="desk-dot"/><span>{device.assetName||names[device.id]||device.model||device.id}</span><small>{device.id}</small><ChevronRight/></button>)}
            {!available.length&&<button className="desk-row" onClick={()=>run({action:'tab:devices'})}>{tr('连接设备')}<ArrowRight/></button>}
            {available.length>4&&<button onClick={()=>run({action:'tab:devices'})}>{tr('查看全部')}</button>}
          </section>
          <section className="desk-paper"><h3><Gauge/>{tr('后台活动')} <small>{jobs.length}</small></h3>
            {jobs.slice(0,4).map(job=><button key={job.id} className="desk-row" onClick={()=>run({destination:{kind:'activity',target:job.target}})}>
              <span>{job.title}</span><small>{job.stage||job.detail}</small><ChevronRight/></button>)}
            {!jobs.length&&<p className="desk-empty">{tr('当前没有后台活动。')}</p>}
          </section>
          <section className="desk-paper"><h3><FolderKanban/>{tr('待验证')}<small>{ongoing.length}</small></h3>
            {candidates.filter(row=>row.key.startsWith('draft:')).slice(0,1).map(row=>
              <button className="desk-row" key={row.key} onClick={()=>open(row.key)}><History/><span>{row.issue.title||tr('草稿')}</span><small>{tr('继续编辑')}</small></button>)}
            {ongoing.slice(0,4).map(item=><button key={item.id} className="desk-row" onClick={()=>open(item.id)}>
              <span>{item.title}</span><small>{phaseLabel(item.phase)}</small><ChevronRight/></button>)}
            {!ongoing.length&&<button className="desk-row" onClick={()=>open('new')}>{tr('记录新问题')}<CirclePlus/></button>}
          </section>
          <section className="desk-paper"><h3><History/>{tr('最近使用')}</h3>
            {records.filter(row=>['history','reproduction','task','artifact','trace'].includes(row.destination.kind)).slice(0,4)
              .map(row=><button key={row.id} className="desk-row" onClick={()=>run(row)}><span>{row.title}</span><small>{row.group}</small><ChevronRight/></button>)}
            {(!records.length||error)&&<p className="desk-empty">{error||(loading?tr('加载中…'):tr('暂无记录'))}</p>}
          </section>
        </div>
      </>:tab==='problems'?<section className="desk-paper">
        <h3><FolderKanban/>{tr('问题工作区')}<small>{visible.length}</small>
          <button className="ml-auto" onClick={()=>file.current.click()}><FileUp size={15}/>{tr('导入问题')}</button>
          <input hidden ref={file} type="file" accept=".json" onChange={importFile}/>
        </h3>
        {!visible.length&&<p className="desk-empty">{tr('新建问题后，可在这里继续分析和复测。')}</p>}
        {!!candidates.length&&<details open={reviewDraft||undefined}>
          <summary><History/>{tr('草稿与恢复')} · {candidates.length}</summary>
          <WindowedDeviceList className="max-h-80 overflow-auto" items={candidates} itemHeight={44} itemKey={r=>r.key}>
            {row=><div className="desk-link" key={row.key}>
            <button className="desk-row" onClick={()=>open(row.key)}><span>{row.issue.title||tr('草稿')}</span>
              <small>{row.key.startsWith('draft:')?tr('草稿'):tr('上一版本')}</small><small>{formatDateTime(row.at)}</small></button>
            <button onClick={()=>forgetDraft(row.key).catch(()=>showToast(tr('删除失败')))}>{tr('移除')}</button>
            </div>}
          </WindowedDeviceList>
        </details>}
        <WindowedDeviceList className="max-h-80 overflow-auto" items={visible} itemHeight={44} itemKey={item=>item.id}>
          {item=><button className="desk-row" key={item.id} onClick={()=>open(item.id)}>
            <span>{item.title}</span><small>{item.project}</small><small>{phaseLabel(item.phase)}</small><small>{formatDateTime(item.updated)}</small><ChevronRight/></button>}
        </WindowedDeviceList>
      </section>:tab==='monitor'?<DeskMonitor/>:tab==='recovery'?<DeskRecovery restore={restore}/>:<DeskExtensions run={run}/>}
  </div>;
}
