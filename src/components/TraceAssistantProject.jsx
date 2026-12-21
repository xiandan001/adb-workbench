import {useEffect,useMemo,useState} from 'react';
import {FileCode2,Search} from 'lucide-react';
import {tr,useLocale} from '../shared/i18n.js';
import {projectMatch,sourceHints,traceLabels,tracePackage} from '../shared/traceAssistantProject.js';
import ChoiceMenu from './ChoiceMenu.jsx';
import TraceAssistantKnowledge from './TraceAssistantKnowledge.jsx';
import TraceAssistantIssue from './TraceAssistantIssue.jsx';

function SourceLinks({project,hints}){
  const [result,display]=useState(null),[message,notify]=useState('');
  const [busy,setBusy]=useState(false);
  const api=window.electronAPI;
  async function open(token,editor){
    setBusy(true);notify('');
    try{
      const response=await api.deskIde({action:'traceOpen',token,editor});
      if(!response?.ok)throw Error();
    }catch{notify(tr('请检查编辑器配置，或重新定位源码。'));}
    finally{setBusy(false);}
  }
  async function search(){
    setBusy(true);notify('');
    try{
      const next=await api.deskIde({action:'traceFind',root:project.root,text:hints.text});
      if(!next?.ok)throw Error();
      display(next);
    }catch{notify(tr('请检查项目或稍后重试。'));}
    finally{setBusy(false);}
  }
  if(!hints.text)return <small>{tr('没有可定位的堆栈或类名。')}</small>;
  return <>
    <button type="button" disabled={busy} onClick={search}><Search size={13}/>{busy?tr('处理中…'):tr('定位源码')}</button>
    {message&&<small role="alert">{message}</small>}
    {result&&(!result.matches.length?<small>{tr('没有找到匹配的源码。')}</small>:<>
      {!hints.exact&&<small>{tr('按类名匹配，未确定具体行号。')}</small>}
      {result.matches.map(row=><div key={row.token}>
        <code>{row.file}{hints.exact?':'+row.line:''}</code>
        <div className="trace-inline">{['studio','code'].map(editor=><button type="button" key={editor}
          disabled={busy} onClick={()=>open(row.token,editor)}>{editor==='studio'?'Android Studio':'VS Code'}</button>)}</div>
      </div>)}
      {result.partial&&<small>{tr('仅显示部分匹配结果。')}</small>}
    </>)}
  </>;
}

export default function TraceAssistantProject({report,analysis,selection,preview,turn}){
  useLocale();
  const evidence=preview?.evidence;
  const [projects,load]=useState(null),[root,choose]=useState('');
  const context=useMemo(()=>traceLabels(analysis,selection,evidence),[analysis,selection,evidence]);
  const packageName=tracePackage(report,analysis,context);
  const auto=projectMatch(projects||[],packageName);
  const project=projects?.find(item=>item.root===root)||auto;
  const hints=useMemo(()=>sourceHints(context.labels),[context]);
  useEffect(()=>{
    let live=true;
    const timer=setTimeout(()=>{
      void window.electronAPI.deskIde({action:'overview'}).then(data=>{
        if(live)load((data?.projects||[]).filter(item=>!item.unavailable));
      }).catch(()=>{if(live)load([]);});
    },250);
    return ()=>{live=false;clearTimeout(timer);};
  },[]);
  return <><details className="trace-assistant-project">
    <summary><FileCode2 size={14}/> {tr('源码项目')} · {project?.name||packageName||'—'}</summary>
    {projects?.length?<ChoiceMenu aria-label={tr('源码项目')} value={project?.root||''} onChange={event=>choose(event.target.value)}>
      <option value="">{tr('选择源码项目')}</option>
      {projects.map(row=><option key={row.root} value={row.root}>{row.name}</option>)}
    </ChoiceMenu>:<button type="button" onClick={()=>window.dispatchEvent(new CustomEvent('workbench:ide',{detail:{text:hints.text}}))}>
      {tr('开发调试工作区')}</button>}
    {project&&<SourceLinks key={project.root+'|'+hints.text} project={project} hints={hints}/>}
  </details>
  <TraceAssistantKnowledge {...{project,packageName,context}}/>
  <TraceAssistantIssue {...{project,packageName,report,analysis,selection,turn,preview}}
    key={JSON.stringify([project?.root,selection?.startMs,selection?.endMs,turn?.id,preview?.question])}/></>;
}
