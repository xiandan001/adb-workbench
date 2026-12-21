import {useEffect,useMemo,useState} from 'react';
import {BookOpen,Bookmark} from 'lucide-react';
import {tr,useLocale} from '../shared/i18n.js';
import {issues} from '../shared/deskBook.js';
import {readSymbols,recognizeSymbols,relatedIssues,rememberSymbol} from '../shared/traceAssistantKnowledge.js';

function Knowledge({context,project,packageName}){
  const scope=project?.root||packageName?JSON.stringify([project?.root||'',packageName]):'';
  const [known,setKnown]=useState(()=>readSymbols(window.localStorage));
  const [history,setHistory]=useState(null),[failed,fail]=useState(false);
  const symbols=useMemo(()=>recognizeSymbols(context,packageName,scope,known),[context,packageName,scope,known]);
  useEffect(()=>{
    let current=true;
    const load=async()=>{
      const [local,cases]=await Promise.all([
        issues().catch(()=>[]),
        packageName?window.electronAPI.aiWorkspaceCasebookList?.({packageName,status:'verified'}).catch(()=>null):null,
      ]);
      if(current)setHistory({local,cases:cases?.items||[]});
    };
    void load();
    return ()=>{current=false;};
  },[packageName]);
  const related=useMemo(()=>history?relatedIssues(history.local,history.cases,project?.name,packageName,symbols):[],
    [history,project?.name,packageName,symbols]);
  function toggle(item){
    try{setKnown(rememberSymbol(window.localStorage,scope,item));fail(false);}
    catch{fail(true);}
  }
  return <>
    <small>{tr('仅在本机匹配。确认后记入当前项目，历史问题仅供参考。')}</small>
    {symbols.map(item=>{
      const label=item.kind==='system'?tr('系统组件'):item.kind==='interface'?
        item.confirmed||item.owned?tr('项目接口'):tr('接口候选'):item.confirmed||item.owned?tr('项目服务'):tr('服务候选');
      const action=item.confirmed?tr('移除匹配'):tr('确认归属');
      return <div className="trace-symbol" key={item.name}>
        <small>{label}</small><code>{item.name}</code>
        {scope&&item.kind!=='system'&&<button type="button" title={action} aria-label={action+' · '+item.name}
          aria-pressed={item.confirmed} onClick={()=>toggle(item)}><Bookmark size={13} fill={item.confirmed?'currentColor':'none'}/></button>}
      </div>;
    })}
    {failed&&<small role="alert">{tr('无法保存本机记录。')}</small>}
    {related.map(row=><details key={row.id}>
      <summary>{row.verified?tr('已验证案例'):tr('历史问题')} · {row.title}</summary>
      <p>{row.summary}</p>
    </details>)}
    {history&&!symbols.length&&!related.length&&<small>{tr('没有匹配的组件或历史问题。')}</small>}
  </>;
}

export default function TraceAssistantKnowledge(props){
  useLocale();
  const [open,setOpen]=useState(false);
  return <details className="trace-assistant-project" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary><BookOpen size={14}/> {tr('项目知识库')}</summary>
    {open&&<Knowledge key={props.packageName} {...props}/>}
  </details>;
}
