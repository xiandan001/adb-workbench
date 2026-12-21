import ChoiceMenu from './ChoiceMenu.jsx';
import { checkpoint } from '../shared/deskRecovery.js';
import { useState,useEffect,useRef } from 'react';
import { ExternalLink,PanelLeft,PanelRight,X,RotateCcw } from 'lucide-react';
import { tr,useLocale } from '../shared/i18n.js';
import { issues,phaseLabel } from '../shared/deskBook.js';
import './WorkbenchHome.css';

import { useLayoutEffect } from 'react';
import { validTab, splitTab, widthFor } from '../shared/deskLayout.js';
import { openPanelWindow } from '../shared/panelWindow.js';
function PageSlot({page,active,detach,onSplit,onReturn}){
  const host=useRef(null);
  useLayoutEffect(()=>{
    const node=detach?.document.body.querySelector('main')||host.current;
    if(!node)return;
    onSplit({page,host:node});
    return ()=>onSplit(null);
  },[page,onSplit,detach]);
  useEffect(()=>{
    if(!detach)return;
    const back=()=>onReturn(null);
    detach.addEventListener('pagehide',back);
    return ()=>{detach.removeEventListener('pagehide',back);if(!detach.closed)detach.close();onReturn(null);};
  },[detach,onReturn]);
  return <div hidden={!!detach} ref={host} data-split-tab={page} data-active={active} className="desk-live-page"/>;
}

const defaults={side:'right',width:336,tab:'devices',open:false};
const clamp=widthFor;
const projectName=()=>{try{return localStorage.getItem('workbench.active-project')||'';}catch{return '';}};
function layout(project){
  try{
    const row=JSON.parse(localStorage.getItem('desk.layout:'+project));
    if(['left','right'].includes(row?.side)&&Number.isFinite(row.width)&&validTab(row.tab))
      return {...row,width:clamp(row.width)};
  }catch{/* Local storage may be disabled. */}
  return defaults;
}
export default function WorkbenchDock({devices,names,dark,run,active,onSplit}){
  useLocale();
  const [project,choose]=useState(projectName);
  const [view,set]=useState(()=>layout(project));
  const [popped,pop]=useState(false);
  const [jobs,setJobs]=useState([]),[notes,setNotes]=useState([]);
  const drag=useRef(null);
  const change=patch=>set(row=>({...row,...patch}));
  useEffect(()=>{
    try{localStorage.setItem('desk.layout:'+project,JSON.stringify(view));}catch{/* Keep the in-memory layout. */}
  },[view,project]);
  useEffect(()=>{
    const toggle=()=>set(row=>({...row,open:!row.open}));
    const switchProject=()=>{const name=projectName();choose(name);set(layout(name));};
    const back=()=>pop(false);
    const recover=event=>{
      const {project:name,layout:next}=event.detail;
      if(!validTab(next?.tab)||!['left','right'].includes(next.side))return;
      localStorage.setItem('workbench.active-project',name);
      choose(name);set({...next,width:widthFor(next.width),open:true});
    };
    window.addEventListener('desk:recover-layout',recover);
    const off=window.electronAPI?.onDeskReturned?.(back);
    window.addEventListener('desk:project',switchProject);
    window.addEventListener('desk:toggle',toggle);
    return ()=>{off?.();window.removeEventListener('desk:toggle',toggle);window.removeEventListener('desk:project',switchProject);window.removeEventListener('desk:recover-layout',recover);};
  },[]);
  useEffect(()=>{
    if(!view.open||view.tab==='devices')return;
    let live=true;
    if(view.tab==='issues'){
      const refresh=()=>issues().then(list=>{if(live)setNotes(list);}).catch(()=>{if(live)setNotes([]);});
      refresh();window.addEventListener('desk:changed',refresh);
      return ()=>{live=false;window.removeEventListener('desk:changed',refresh);};
    }
    const api=window.electronAPI;
    let changed=false;
    const apply=data=>{if(live&&Array.isArray(data?.items))setJobs(data.items);};
    const off=api?.onWorkbenchActivity?.(data=>{changed=true;apply(data);});
    api?.workbenchActivityList?.().then(data=>{if(!changed)apply(data);}).catch(()=>{});
    return ()=>{live=false;off?.();};
  },[view.open,view.tab]);
  const pages={home:tr('工作台'),devices:tr('设备列表'),serial:tr('串口 / RS232'),firmware:tr('固件刷机'),
    ssh:tr('SSH 工作区'),history:tr('连接历史'),quality:tr('质量'),tasks:tr('任务中心'),artifacts:tr('产物中心'),
    performance:tr('性能监控'),perfetto:tr('Android 深度追踪 · Perfetto'),troubleshoot:tr('问题排查'),
    'ai-workspace':tr('AI 工作区'),'ai-tools':tr('工具管理'),settings:tr('偏好设置'),member:tr('会员中心')};
  const split=splitTab(view.tab,active);
  const labels={devices:tr('在线设备'),jobs:tr('后台活动'),issues:tr('待验证'),
    ...Object.fromEntries(Object.entries(pages).map(([key,name])=>['page:'+key,name]))};
  const [detached,detach]=useState(null);
  function separate(){
    if(!split){pop(true);return;}
    const pane=openPanelWindow({project,title:pages[split],dark});
    if(pane)detach(pane);
  }
  const rows=view.tab==='devices'?devices.map(d=>[names[d.id]||d.model||d.id,d.id,{kind:'device',id:d.id}]):
    view.tab==='jobs'?jobs.map(job=>[job.title,job.stage||job.detail,{kind:'activity',target:job.target}]):
    notes.filter(n=>n.phase!=='closed'&&(!project||n.project===project)).map(n=>[n.title,phaseLabel(n.phase),{kind:'issue',id:n.id}]);
  const snapshot=popped?JSON.stringify({title:labels[view.tab],project,dark,rows:rows.slice(0,50).map(([title,detail])=>[title,detail])}):'';
  useEffect(()=>{
    if(!popped)return;
    const api=window.electronAPI;
    if(!api?.deskPanel)return;
    if(!view.open){void api.deskPanel(null).finally(()=>pop(false));return;}
    const timer=setTimeout(()=>{api.deskPanel(JSON.parse(snapshot)).then(ok=>{if(!ok)pop(false);}).catch(()=>pop(false));},80);
    return ()=>clearTimeout(timer);
  },[snapshot,popped,view.open]);
  useEffect(()=>{
    if(!view.open)return;
    const key=e=>{if(e.key==='Escape'&&!document.querySelector('dialog[open],[role="dialog"]'))change({open:false});};
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  },[view.open]);
  if(!view.open||popped)return null;
  const left=view.side==='left';
  const at=x=>clamp(view.width+Math.round((x-drag.current)*(left?1:-1)));
  const swap=left?tr('停靠右侧'):tr('停靠左侧');
  return <aside hidden={!!detached&&!!split} className="desk-dock" data-business={!!split} data-side={view.side} data-dark={dark} style={{width:split?Math.max(460,view.width):view.width}} aria-label={tr('组合工作区')}>
    <div className="wb-desk desk-rail" data-dark={dark}>
      <ChoiceMenu value={view.tab} aria-label={tr('切换面板')} onChange={e=>change({tab:e.target.value})}>
        {Object.entries(labels).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </ChoiceMenu>
      <button title={swap} aria-label={swap} onClick={()=>change({side:left?'right':'left'})}>{left?<PanelRight/>:<PanelLeft/>}</button>
      <button disabled={!window.electronAPI?.deskPanel} title={tr('独立窗口')} aria-label={tr('独立窗口')} onClick={separate}><ExternalLink/></button>
      <button title={tr('恢复默认')} aria-label={tr('恢复默认')} onClick={()=>{
        checkpoint('layout',project||tr('全部项目'),{project,layout:view},project||'default');
        set({...defaults,open:true});
      }}><RotateCcw/></button>
      <button aria-label={tr('关闭')} onClick={()=>change({open:false})}><X/></button>
    </div>
    {split?<PageSlot key={project} {...{page:split,active,onSplit,detach:detached,onReturn:detach}}/>:
      view.tab.startsWith('page:')?<p className="p-4 text-sm opacity-70">{tr('当前页面已在主区打开')}</p>:
    <div className="wb-desk desk-dock-content" data-dark={dark}>
      {rows.map(([name,detail,destination],i)=><button className="desk-row" key={i} onClick={()=>{
        run({destination});if(window.matchMedia('(max-width: 1150px)').matches)change({open:false});
      }}><span>{name}</span><small>{detail}</small></button>)}
      {!rows.length&&<p className="desk-empty">{tr('暂无记录')}</p>}
    </div>
    }
    <div role="separator" tabIndex={0} aria-label={tr('面板宽度')} aria-orientation="vertical" aria-valuemin={285} aria-valuemax={1024} aria-valuenow={view.width}
      className="desk-dock-handle" onPointerDown={event=>{
        if(event.button!==0)return;
        drag.current=event.clientX;event.currentTarget.setPointerCapture(event.pointerId);
      }} onPointerMove={event=>{
        if(drag.current!==null)event.currentTarget.style.transform='translateX('+((at(event.clientX)-view.width)*(left?1:-1))+'px)';
      }} onPointerUp={event=>{
        if(drag.current!==null)change({width:at(event.clientX)});
      }} onLostPointerCapture={event=>{drag.current=null;event.currentTarget.style.transform='';}}
      onKeyDown={event=>{
        if(['ArrowRight','ArrowLeft'].includes(event.key)){
          event.preventDefault();change({width:clamp(view.width+((event.key==='ArrowRight')===left?20:-20))});
        }
      }}/>
  </aside>;
}
