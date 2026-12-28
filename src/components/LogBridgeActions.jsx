import { useEffect, useRef, useState } from 'react';
import { BookOpen, ClipboardPlus, FlaskConical } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { bridgeScope } from '../shared/logBridge.js';
import LogBridgeStack from './LogBridgeStack.jsx';

export default function LogBridgeActions(props) {
  const {rows,deviceId}=props;
  if(!rows?.length)return null;
  return <Actions key={JSON.stringify([deviceId,rows[0].id,rows.at(-1).id,props.sessionId,props.anchorIndex,props.question,props.notes])} {...props}/>;
}

function Actions(props) {
  useLocale();
  const busy=useRef(false);
  const [pending,setPending]=useState(false);
  const [error,warn]=useState('');
  const [items,setItems]=useState([]);
  const [compare,setCompare]=useState(null);
  const [scope]=useState(()=>bridgeScope(props));
  useEffect(()=>{
    let current=true;
    const timer=setTimeout(async()=>{
      try{
        const result=await window.electronAPI.logBridge({action:'matches',scope});
        if(current && result?.ok)setItems(result.items);
      }catch{/* Local suggestions are optional. */}
    },350);
    return ()=>{current=false;clearTimeout(timer);};
  },[scope]);
  async function open(action,reference,frame) {
    if(busy.current)return;
    busy.current=true;
    setPending(true);warn('');
    try{
      const reply=await window.electronAPI.logBridge({action,scope,reference,frame});
      if(!reply?.ok)throw Error();
      if(action==='compare') setCompare({...reply,reference});
    }catch{warn(tr('操作失败，请重试'));}
    finally{busy.current=false;setPending(false);}
  }
  return <div className={props.className || "min-w-0 space-y-2 py-1 text-xs"}>
    <div className="wb-actions wb-compact">
    <button type="button" className="wb-btn" data-action="issue" disabled={pending} onClick={()=>open('issue')}>
      <ClipboardPlus size={14}/>{tr('创建问题')}
    </button>
    <button type="button" className="wb-btn" data-action="retest" disabled={pending} onClick={()=>open('retest')}>
      <FlaskConical size={14}/>{tr('生成复测')}
    </button>
    </div>
    <LogBridgeStack scope={scope} pending={pending} send={open} fallback={props.onSource}/>
    {items.length>0&&<section className="space-y-1 rounded-lg border border-current/15 p-2">
      <strong>{tr('相似的已验证案例')}</strong>
      {items.map(item=><div key={item.id}>
        <button type="button" className="wb-btn wb-compact wb-ghost w-full" disabled={pending}
          aria-expanded={compare?.reference.id===item.id}
          onClick={()=>compare?.reference.id===item.id ? setCompare(null) : open('compare',{id:item.id,revision:item.revision})}>
          <BookOpen size={13}/><span className="truncate">{item.name}</span>
        </button>
        {compare?.reference.id===item.id&&<div className="space-y-2 break-words px-1 py-2">
          <p>{tr('本地文字匹配：{0}（不是根因置信度）',{0:[item.packageMatch&&scope.packageName,...item.matchTerms].filter(Boolean).join(' · ')})}</p>
          {[[tr('本次日志'),compare.current],[tr('历史问题'),compare.question],[tr('已确认原因'),compare.review.rootCause],
            [tr('实际处理方法'),compare.review.solution],[tr('人工验证依据'),compare.review.verification]]
            .map(([name,value])=>value&&<div key={name}><strong>{name}</strong>
              <p className="max-h-28 overflow-auto whitespace-pre-wrap leading-5">{value}</p></div>)}
          <div className="wb-actions wb-compact">
            <button type="button" className="wb-btn" disabled={pending} onClick={()=>open('case',compare.reference)}>{tr('查看历史证据')}</button>
            <button type="button" className="wb-btn" disabled={pending} onClick={()=>open('issue',compare.reference)}>{tr('复用验证步骤到问题单')}</button>
            <button type="button" className="wb-btn" disabled={pending} onClick={()=>open('retest',compare.reference)}>{tr('带入复测说明')}</button>
          </div>
        </div>}
      </div>)}
    </section>}
    {error&&<small role="alert">{error}</small>}
  </div>;
}
