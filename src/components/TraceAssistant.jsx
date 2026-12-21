import {useEffect,useRef,useState} from 'react';
import {ArrowUp,ChevronRight,Crosshair,RotateCcw,Search,Sparkles,Square} from 'lucide-react';
import {tr,useLocale} from '../shared/i18n.js';
import {queryEvidence} from '../shared/traceAssistantEvidence.js';
import {askTrace,prepareTraceQuestion} from '../shared/traceAssistantChat.js';
import AiWorkspaceLive from './AiWorkspaceLive.jsx';
import TraceAssistantProject from './TraceAssistantProject.jsx';
import './TraceAssistant.css';

function Evidence({preview,onFocus}){
  const names={binder:'Binder',lock:tr('锁竞争'),memory:tr('内存'),gc:'GC',input:tr('输入延迟'),startup:tr('应用启动'),
    render:tr('渲染'),frames:tr('帧时间线'),states:tr('线程状态'),cpu:'CPU',io:'I/O',slices:tr('线程切片')};
  return <div className="trace-assistant-evidence">
    {preview.evidence.groups.map(group=><details key={group.kind}>
      <summary><span>{names[group.kind]}{group.hintOnly&&group.rows.length>0?' · '+tr('名称线索'):''}</span><small>{!group.available?tr('查询不可用'):
        group.rows.length?tr('{0} 条证据',{0:group.rows.length})+(group.limited?' +':''):tr('未找到证据')}</small></summary>
      {group.table&&<small>{group.table}</small>}
      {group.table==='android_input_events'&&group.rows.some(row=>row.numeric.speculative===1)&&
        <small>{tr('部分显示帧为推测匹配，端到端延迟仅供参考。')}</small>}
      {group.hintOnly&&group.rows.length>0&&<small>{tr('仅按名称匹配切片，不能确认完整调用或端到端延迟。')}</small>}
      {group.rows.map(({numeric,local})=>{
        const {id,startMs,endMs,pid,tid,durationMs,sample}=numeric;
        return <button type="button" key={[id,startMs,pid,tid].join(':')} disabled={!onFocus} onClick={()=>onFocus?.({startMs,endMs:endMs??startMs+1,pid,tid})}>
          <span><b>{local.label||local.thread||names[group.kind]}</b>
            <small>{startMs+' ms · PID '+(pid??'—')}{tid!=null?' / '+tid:''} · #{id}</small>
            {numeric.full_server_ms!=null&&<small>{tr('服务端执行')} · {numeric.full_server_ms} ms</small>}
            {numeric.full_handling_ms!=null&&<small>{tr('处理耗时')} · {numeric.full_handling_ms} ms</small>}
            {numeric.full_end_to_end_ms!=null&&<small>{tr('端到端延迟')} · {numeric.full_end_to_end_ms} ms</small>}
          </span>
          <span>{durationMs==null?sample:durationMs+' ms'}</span><Crosshair size={13}/>
        </button>;
      })}
      <details><summary>SQL</summary><pre>{group.sql}</pre></details>
    </details>)}
  </div>;
}

function Answer({turn,onFocus}){
  return <section className="trace-assistant-answer">
    <strong>{turn.preview.question}</strong>
    <p>{turn.result.summary}</p>
    {turn.result.findings?.map((finding,index)=><p key={index}>{[finding.title,finding.detail].filter(Boolean).join(' · ')}</p>)}
    {!!turn.result.nextSteps?.length&&<ol>{turn.result.nextSteps.map((item,index)=><li key={index}>{item}</li>)}</ol>}
    <Evidence preview={turn.preview} onFocus={onFocus}/>
  </section>;
}

function Conversation({report,analysis,selection,onFocus,theme,active:visible=true}){
  useLocale();
  const api=window.electronAPI;
  const [caseId,changeCase]=useState(()=>crypto.randomUUID());
  const [turns,updateTurns]=useState([]);
  const [question,edit]=useState('');
  const [draft,preview]=useState(null),[busy,setBusy]=useState(''),[stream,setStream]=useState(null),[error,warn]=useState('');
  const active=useRef(null);
  const last=turns.at(-1);
  const scopeKey=JSON.stringify([selection?.startMs,selection?.endMs,selection?.pid,selection?.tid]);
  const pending=draft?.scopeKey===scopeKey?draft:null;
  const selected=Number.isFinite(selection?.startMs)&&Number.isFinite(selection?.endMs);
  const hints=[tr('主线程在等什么？'),tr('哪些 Binder 调用最慢？'),tr('哪里出现了掉帧？')];
  useEffect(()=>()=>{
    active.current?.abort();
    active.current=null;
    void api.aiWorkspaceClose({caseId}).catch(()=>{});
  },[api,caseId]);

  async function run(send=false,input=question){
    if(active.current||!input.trim()||send&&!pending?.count)return;
    const control=active.current=new AbortController();
    const {signal}=control;
    warn('');setBusy(send?'send':'query');
    try{
      if(send){
        const turn=await askTrace(api,{caseId,preview:pending,prior:last,signal,onStream:setStream});
        if(signal.aborted||!turn)return;
        updateTurns(old=>[...old.slice(-7),turn]);
        preview(null);edit('');
      }else{
        edit(input);preview(null);
        const previous=last?.preview.evidence.groups.map(group=>group.kind);
        const evidence=await queryEvidence(api,{report,selection,question:input,previous,signal});
        if(!signal.aborted)preview({...prepareTraceQuestion(input,evidence,analysis),scopeKey});
      }
    }catch(failure){
      if(!signal.aborted)warn(send&&failure.message!=='AI'?failure.message:
        send?tr('AI 请求未完成，请稍后手动重试。'):tr('无法读取原始跟踪，请检查文件或重新选择区间。'));
    }finally{
      if(active.current===control){active.current=null;setBusy('');setStream(null);}
    }
  }
  function reset(){
    changeCase(crypto.randomUUID());updateTurns([]);preview(null);edit('');warn('');
  }
  function cancel(){
    active.current?.abort();
    active.current=null;setBusy('');setStream(null);
  }
  if(!visible)return null;
  return <section className="trace-assistant" data-private="" aria-label={tr('追踪助手')}>
    <header>
      <Sparkles size={16}/><h4>{tr('追踪助手')}</h4>
      <small>{selected?tr('选区 {0} ms',{0:Number((selection.endMs-selection.startMs).toFixed(2))}):tr('整份跟踪')}</small>
      {last&&<button disabled={!!busy} onClick={reset} title={tr('新对话')} aria-label={tr('新对话')}><RotateCcw size={14}/></button>}
    </header>
    {!last&&<div className="trace-assistant-hints">
      {hints.map(hint=><button type="button" key={hint} disabled={!!busy} onClick={()=>run(false,hint)}>{hint}<ChevronRight size={12}/></button>)}
    </div>}
    {turns.slice(0,-1).map(turn=><details key={turn.id}>
      <summary>{turn.preview.question}</summary><Answer turn={turn} onFocus={onFocus}/>
    </details>)}
    {last&&<Answer turn={last} onFocus={onFocus}/>}
    {stream&&<AiWorkspaceLive stream={stream} question={question} theme={theme} label={tr('正在进行 AI 分析…')}/>}
    <form onSubmit={event=>{event.preventDefault();void run();}}>
      <textarea value={question} rows={2} maxLength={2000} disabled={!!busy} aria-label={tr('询问 AI')}
        placeholder={last?tr('继续追问'):tr('输入问题，先在本机查询原始跟踪')}
        onChange={event=>{edit(event.target.value);preview(null);warn('');}}
        onKeyDown={event=>{
          if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();void run();}
        }}/>
      <footer>
        <small>{busy==='query'?tr('正在查询原始跟踪…'):tr('确认前不会发送')}</small>
        {busy?<button type="button" onClick={cancel}><Square size={12}/>{tr('取消')}</button>:
          <button disabled={!question.trim()} type="submit"><Search size={13}/>{tr('检索证据')}</button>}
      </footer>
    </form>
    {error&&<p className="trace-caution" role="alert">{error}</p>}
    {pending&&!stream&&<>
      <Evidence preview={pending} onFocus={onFocus}/>
      {pending.count?<div className="trace-assistant-review">
        <details><summary>{tr('核对本次证据')}</summary><pre>{pending.text}</pre></details>
        <small>{last?tr('追问会带入本次对话的历史证据。'):tr('仅发送问题和数值证据，不发送原文件或源码。')}</small>
        <button type="button" className="trace-assistant-send" disabled={!!busy} onClick={()=>run(true)}>
          <ArrowUp size={14}/>{tr('预览并发送')}</button>
      </div>:<p className="trace-caution">{tr('未取得相关证据，请调整问题或选区。')}</p>}
    </>}
    <TraceAssistantProject {...{report,analysis,selection}} preview={pending||(last?.preview.scopeKey===scopeKey?last.preview:null)}
      turn={!pending&&last?.preview.scopeKey===scopeKey?last:null}/>
  </section>;
}

export default function TraceAssistant(props){
  return <Conversation key={props.report.id+':'+props.report.digest} {...props}/>;
}
