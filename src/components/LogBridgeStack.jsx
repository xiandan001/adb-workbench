import { useEffect, useMemo, useRef, useState } from 'react';
import { FileCode2, FileUp, Loader2 } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { frameLabel, parseStack } from '../shared/logStack.js';

const ready=row=>Boolean(row?.file&&row.line>0);
function errorMessage(code){
  if(code==='BUILD_ID')return tr('符号文件的 Build ID 不匹配或日志缺少 Build ID，未还原。');
  if(code==='NO_MATCH')return tr('未匹配到可用符号，请核对构建版本。');
  return tr('文件解析失败，请选择当前版本的 mapping.txt 或符号文件。');
}

export default function LogBridgeStack({scope,pending,send,fallback}){
  useLocale();
  const initial=useMemo(()=>parseStack(scope.text,scope.packageName),[scope]);
  const [restored,set]=useState(null),[busy,wait]=useState(false),[error,warn]=useState('');
  const worker=useRef(null),picker=useRef(null);
  useEffect(()=>()=>worker.current?.terminate(),[]);
  function cancel(){
    worker.current?.terminate();worker.current=null;
    wait(false);
  }
  function load(event){
    const file=event.target.files?.[0];event.target.value='';
    if(!file||busy)return;
    warn('');wait(true);
    try{
      const current=worker.current=new Worker(new URL('../workers/log-symbol-worker.js',import.meta.url),{type:'module'});
      current.onmessage=({data})=>{
        if(worker.current!==current)return;
        if(data.ok)set(data.result);
        else warn(data.code||'FORMAT');
        cancel();
      };
      current.onerror=()=>{if(worker.current===current){warn('FORMAT');cancel();}};
      current.postMessage({file,text:scope.text,pkg:scope.packageName});
    }catch{warn('FORMAT');cancel();}
  }
  const stack=restored||initial;
  if(!stack.frames.length)return fallback?<button type="button" className="wb-btn" onClick={fallback}>
    <FileCode2 size={13}/>{tr('定位源码')}</button>:null;
  const jump=(row,label)=>(
    <button type="button" className="wb-btn wb-compact" data-log-source="" title={frameLabel(row)}
      disabled={pending||busy} onClick={()=>send('source',undefined,{file:row.file,line:row.line,className:row.className||''})}>
      <FileCode2 size={14}/><span className="truncate">{label}</span>
    </button>
  );
  return <section className="w-full min-w-0 space-y-1 rounded-lg border border-current/15 p-2">
    {stack.cause&&<p className="truncate" title={stack.cause}>{tr('异常链')} · {stack.cause}</p>}
    <div className="wb-actions wb-compact">
      {ready(stack.primary)&&!stack.primary.ambiguous?
        jump(stack.primary,stack.primary.file+':'+stack.primary.line):<span className="min-w-0 max-w-full truncate">{frameLabel(stack.primary)}</span>}
      <input ref={picker} type="file" hidden accept=".txt,.so,.dbg,.sym,.elf" onChange={load}/>
      <button type="button" className="wb-btn wb-ghost" disabled={pending} onClick={()=>busy?cancel():picker.current.click()}>
        {busy?<Loader2 size={14} className="animate-spin"/>:<FileUp size={14}/>}{busy?tr('取消'):tr('还原堆栈')}
      </button>
      {restored&&<button type="button" className="wb-btn wb-ghost" disabled={busy} onClick={()=>{set(null);warn('');}}>{tr('查看原文')}</button>}
    </div>
    {error&&<p role="alert">{errorMessage(error)}</p>}
    <details className="space-y-2">
      <summary className="cursor-pointer">{tr('调用栈')} · {stack.frames.length}</summary>
      <p>{tr('选择同版本的 mapping.txt、ELF 或 Breakpad 符号，仅在本机处理。点击文件行号可定位项目源码。')}</p>
      <ol className="max-h-56 space-y-1 overflow-y-auto">
        {stack.frames.map((row,index)=><li key={index} className="break-all border-t border-current/10 py-1">
          {row.original&&<div className="opacity-75">{frameLabel(row.original)} →</div>}
          {row===stack.primary&&<strong>{tr('优先排查')} · </strong>}
          <span>{frameLabel(row)}</span>
          {row.ambiguous&&<small> · {tr('多个候选，请核对')}</small>}
          {row.inferred&&<small> · {tr('推测文件名')}</small>}
          {ready(row)&&<div>{jump(row,tr('定位源码'))}</div>}
        </li>)}
      </ol>
    </details>
  </section>;
}
