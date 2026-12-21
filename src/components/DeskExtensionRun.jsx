import { useEffect, useRef, useState } from 'react';
import { Copy, Play, X } from 'lucide-react';
import { tr, useLocale, formatNumber } from '../shared/i18n.js';
import { evaluateExtension } from '../shared/deskExtensionRunner.js';
import { extensionReport } from '../shared/deskExtensionRuntime.js';

function totals(total,matched){
  return tr('命中 {0} 行，共 {1} 行',{0:formatNumber(matched),1:formatNumber(total)});
}

export default function DeskExtensionRun({row,index,action,close}){
  useLocale();
  const active=useRef(null),fileInput=useRef(null),resultRef=useRef(null);
  const [value,edit]=useState(''),[file,choose]=useState(null),[progress,advance]=useState(null);
  const [response,show]=useState(null),[error,fail]=useState(''),[copied,ack]=useState(false);
  const output=response?.index===index?response.result:null;
  const busy=progress!==null;
  useEffect(()=>{
    if(output&&resultRef.current?.getClientRects().length)resultRef.current.scrollIntoView({block:'nearest'});
  },[output]);
  useEffect(()=>()=>{active.current?.abort();},[index]);
  useEffect(()=>()=>{active.current=null;},[]);
  function reset(){show(null);fail('');ack(false);}
  async function run(){
    if(active.current)return;
    reset();
    const controller=active.current=new AbortController();
    advance(0);
    try{
      const result=await evaluateExtension(row,index,file||value,{signal:controller.signal,progress:advance});
      if(controller.signal.aborted)return;
      show({index,result});
    }catch(e){
      if(!controller.signal.aborted)fail(e.message==='lineLimit'?tr('单行过长，请拆分后重试。'):tr('规则运行失败，请检查 UTF-8 输入与扩展状态。'));
    }finally{
      if(active.current===controller){active.current=null;advance(null);}
    }
  }
  const labels={total:totals,counts:tr('规则计数与阈值'),observations:tr('命中示例'),recommendations:tr('建议的下一步')};
  const report=output&&action.kind==='report'?extensionReport(action,output,labels):null;
  return <section className="mt-3 space-y-3 rounded-xl border border-current/10 p-4">
    <header className="desk-bar"><strong>{action.title}</strong>
      <button onClick={close} aria-label={tr('关闭')}><X size={14}/></button></header>
    {action.description&&<p className="break-words text-xs">{action.description}</p>}
    <small>{tr('仅在本机处理本次输入，不保存内容。命中是线索，不等于确认故障。')}</small>
    {file?<p className="break-all">{file.name} · {formatNumber(file.size)} B
      <button className="wb-icon-btn wb-ghost wb-compact" disabled={busy} onClick={()=>{choose(null);reset();}} aria-label={tr('移除')}><X size={16}/></button></p>:
      <textarea rows={4} className="wb-field block w-full resize-y" disabled={busy}
        placeholder={tr('粘贴日志或选择 UTF-8 文本')} value={value}
        onChange={event=>{edit(event.target.value);reset();}}/>}
    <div className="desk-controls">
      <input hidden ref={fileInput} type="file" disabled={busy} accept=".txt,.log,.csv,.json,.jsonl"
        onChange={event=>{const [item]=event.target.files;if(item){choose(item);reset();}event.target.value='';}}/>
      <button disabled={busy} onClick={()=>fileInput.current.click()}>{tr('选择文本')}</button>
      {busy?<button onClick={()=>active.current?.abort()}>{tr('取消')} · {progress}%</button>:
        <button className="desk-primary" disabled={!(file?.size||!file&&value.trim())} onClick={run}><Play/>{tr('运行规则')}</button>}
    </div>
    {error&&<p role="alert">{error}</p>}
    {output&&<div ref={resultRef} className="scroll-mb-3 space-y-2">
      <p role="status" className="font-semibold">{totals(output.total,output.matched)}</p>
      {report?<><pre className="max-h-80 select-text overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--soft)] p-3 text-xs leading-5">{report}</pre>
        <button onClick={async()=>{try{await navigator.clipboard.writeText(report);ack(true);}catch{fail(tr('复制失败'));}}}>
          <Copy size={13}/>{copied?tr('已复制'):tr('复制报告')}</button></>:
        output.findings.map(item=><details key={item.label}>
          <summary className="flex-wrap break-words">{item.triggered&&<span className={item.severity==='error'?'text-red-500':item.severity==='warning'?'text-amber-600':'text-sky-500'}>
            {item.severity==='error'?tr('错误'):item.severity==='warning'?tr('警告'):tr('信息')}</span>}{item.label} · {formatNumber(item.count)} / {item.minimum}</summary>
          {item.triggered&&<p className="mb-1 break-all text-xs">{item.suggestion}</p>}
          {item.examples.map(entry=><p key={entry.line} className="select-text whitespace-pre-wrap break-all font-mono text-xs leading-5">{entry.line} · {entry.excerpt}{entry.shortened?'…':''}</p>)}
        </details>)}
    </div>}
  </section>;
}
