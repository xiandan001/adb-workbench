import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, FolderOpen, History, Loader2, RefreshCw, Sparkles, Square, Trash2 } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import SelectMenu from './SelectMenu.jsx';
import PerformanceTraceControls from './PerformanceTraceControls.jsx';
import PerformanceTraceProgress from './PerformanceTraceProgress.jsx';
import PerformanceTraceReport from './PerformanceTraceReport.jsx';
import TraceStudio from './TraceStudio.jsx';
import './PerformanceTrace.css';
import useTraceProbe from './useTraceProbe.js';
import useTraceUpgrade from './useTraceUpgrade.js';
import { needsTraceUpgrade } from '../../electron/lib/performance-trace-anomaly.mjs';
import AiContextButton from './AiContextButton.jsx';
import { performanceTraceContext } from '../shared/performanceTraceContext.js';
import { bringAiContext } from '../shared/aiHandoff.js';

const scenes=()=>({launch:tr('应用启动慢'),boot:tr('开机慢'),ui:tr('界面卡顿'),frames:tr('掉帧'),memory:tr('内存异常'),anr:tr('无响应')});
const states=()=>({preparing:tr('准备中'),recording:tr('追踪中'),'waiting-reboot':tr('等待手动重启'),processing:tr('本机分析中'),
  completed:tr('采集完成'),stopped:tr('已停止'),interrupted:tr('已中断'),unverified:tr('未验证')});
const errors=()=>({
  joint_failed:tr('复现录屏未能启动。'),
  import_invalid:tr('请选择有效的 Perfetto 二进制跟踪文件。'),
  import_failed:tr('导入失败，请检查文件和本机存储后重试。'),
  unsupported:tr('系统不支持'),permission:tr('权限不足或已有开机追踪'),sources:tr('缺少必要数据源'),
  storage:tr('本机或设备空间不足'),load:tr('负载过高或无法读取'),changed:tr('连接或证据已变化，请重新检查。'),
  consent:tr('未确认，未开始追踪。'),busy:tr('已有追踪任务'),waiting:tr('请等待原设备重启及采集结束。'),
  missing:tr('原文件缺失'),disconnected:tr('连接中断，已保留可取回的片段。'),start_failed:tr('设备未能启动 Perfetto'),
  unreadable_trace:tr('本机未能解析原始跟踪。请先重新解析；仍失败时，可定位原始跟踪并用 Perfetto 查看，或重新采集。'),
  no_events:tr('未识别到可分析的事件，请确认采集场景并在追踪期间复现问题。'),
  empty:tr('未采集到数据。请确认设备连接，在追踪期间复现问题后重试。'),limit:tr('已达到文件上限'),
  remove_failed:tr('清除失败，请检查文件占用或权限后重试。'),
  incomplete:tr('仅获取到部分跟踪数据'),interrupted:tr('追踪已中断')});
const activeState=status=>['recording','preparing','waiting-reboot','processing'].includes(status);
// Timestamp the existing state updates; do not start a second clock for capture progress.
function captureSnapshot(job) {
  if(job?.status!=='recording'||!Number.isFinite(job.startedAt)||!(job.seconds>0))return job;
  return {...job,elapsed:Math.min(job.seconds,Math.max(0,Math.floor((Date.now()-job.startedAt)/1000)))};
}

const message=code=>errors()[code]||tr('追踪不可用，请检查设备与本机存储。');
function reportStatus(item,state) {
  if(item.reason==='empty'||item.reason==='no_events')return tr('无可用数据');
  if(item.reason==='unreadable_trace')return tr('解析失败');
  if(item.reason==='incomplete'||item.summary?.clipped)return tr('部分可用');
  if(item.source==='import'&&item.status==='completed')return tr('解析完成');
  return state[item.status];
}

// Switching tabs unmounts this panel, not the main-process file operation.
// Keep only the in-flight request and bounded display data for the next mount.
let fileInFlight=null;
function beginFileTask(request,action,args,report,selection,history) {
  if(fileInFlight)return fileInFlight;
  const task={action,args,report,selection,history};
  fileInFlight=task;
  task.result=request(action,args)
    .then(data=>({data}),failure=>({error:failure.message}))
    .finally(()=>{fileInFlight=null;});
  return task;
}

export default function PerformanceTrace({deviceId,deviceSelector,connection,online,theme,isDark,panel,setPanel}) {
  const locale=useLocale();
  const {scene,seconds}=panel;
  const [fileTask,setFileTask]=useState(()=>fileInFlight);
  const [job,setJob]=useState(),[history,setHistory]=useState(()=>fileTask?.history||[]);
  const [stateRetry,setStateRetry]=useState(0);
  const [report,setReport]=useState(()=>fileTask?.report||null),[selection,setSelection]=useState(()=>fileTask?.selection||null);
  const [captureAction,setPending]=useState(''),[error,setError]=useState('');
  const viewed=useRef(null);
  useEffect(()=>{
    const previous=viewed.current;
    viewed.current=report?.id;
    if(previous&&previous!==report?.id)void window.electronAPI.perfTrace({action:'cancelDeep',id:previous}).catch(()=>{});
  },[report?.id]);
  const preparingAi=useRef(false);
  const [aiBusy,setAiBusy]=useState(false);
  const pending=fileTask?.action||captureAction;
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>setNotice(''),2000);
    return ()=>clearTimeout(timer);
  },[notice]);
  useEffect(()=>{
    const start=({detail})=>{
      if(!detail?.job)return;
      setReport(null);setSelection(null);setJob(captureSnapshot(detail.job));setStateRetry(v=>v+1);
    };
    window.addEventListener('workbench:trace-started',start);
    return ()=>window.removeEventListener('workbench:trace-started',start);
  },[]);
  const active=activeState(job?.status);
  const button='wb-btn';
  const android=!!deviceId&&!deviceId.startsWith('hdc:');
  const scenario=scenes(),state=states(),summary=report?.summary;
  const request=useCallback(async(action,args={})=>{
    const result=await window.electronAPI.perfTrace({action,...args});
    if(!result?.ok){
      const missing=['anomalies','reparse','reveal','remove','detail'].includes(action)&&['changed','missing'].includes(result?.code);
      throw Error(missing?tr('跟踪文件缺失或已变化，请重新采集。'):message(result?.code));
    }
    return result.result;
  },[]);
  const capacity=useTraceProbe({request,deviceId,connection,scene,seconds,options:panel.capture,
    enabled:android&&online&&job!==undefined&&!active});
  const upgrade=useTraceUpgrade(report,Boolean(pending||active||selection),request,setReport,setHistory);
  const updating=upgrade==='updating';
  const changingRecords=['start','stop','recover','reparse','import','remove'].includes(pending);
  useEffect(()=>{
    const id = panel.openTrace, dropToken=panel.dropToken;
    if ((!id&&!dropToken) || job === undefined || active || pending || fileTask) return;
    setPanel(value=>({ ...value, openTrace: null,dropToken:null,logOffsetMs:null }));
    const task=beginFileTask(request,dropToken?'import':'detail',dropToken?{scene,dropToken}:{id},report,selection,history);
    if(dropToken && task.args.dropToken===dropToken && Number.isFinite(panel.logOffsetMs))task.logOffsetMs=panel.logOffsetMs;
    setFileTask(task);
  },[panel.openTrace,panel.dropToken,panel.logOffsetMs,job,active,pending,fileTask,request,report,selection,history,setPanel,scene]);
  useEffect(()=>{
    if(!fileTask)return;
    let live=true;
    const {action,args}=fileTask;
    fileTask.result.then(({data,error})=>{
      if(!live)return;
      setFileTask(null);
      if(error){setError(error);return;}
      if(data?.cancelled)return;
      if(action==='import'||action==='reparse'){
        setReport(data);setSelection(null);
        setNotice(action==='import'?tr('导入成功'):tr('解析完成'));
        if(action==='import')setHistory(items=>[data,...items.filter(item=>item.id!==data.id)]);
        if(action==='import' && Number.isFinite(fileTask.logOffsetMs)) {
          setPanel(previous=>({...previous,focus:{id:data.id,startMs:fileTask.logOffsetMs,source:'log'}}));
        }
      }
      if(action==='detail'){
        if(args.event==null&&args.anomalyIndex==null){setReport(data);setSelection(null);}
        else setSelection({focus:data.focus||fileTask.report.summary.events[args.event],events:data.events,
          stats:data.stats,anomalyCounts:data.anomalyCounts,eventCount:data.eventCount,limited:data.limited,clipped:data.clipped,unverified:data.unverified});
      }
      if(action==='remove'&&data.removed){
        setReport(null);setSelection(null);setNotice(tr('已移到回收站'));
        setHistory(records=>records.filter(item=>item.id!==args.id));
      }
    });
    return ()=>{live=false;};
  },[fileTask,setPanel]);
  useEffect(()=>{
    let live=true,timer;
    async function refresh(){
      try {
        const next=await request('state');
        if(!live)return;
        setJob(captureSnapshot(next??null));
        if (activeState(next?.status)) timer=setTimeout(refresh,1200);
        else {
          const records=await request('list');
          if(live){setHistory(records);if(next)setReport(previous=>previous||next);}
        }
      } catch(failure){if(live)setError(failure.message);}
    }
    if (!changingRecords) void refresh();
    return ()=>{live=false;clearTimeout(timer);};
  },[request,changingRecords,deviceId,stateRetry]);
  function retryCheck() {
    setError('');
    if(job===undefined)setStateRetry(value=>value+1);
    else capacity.refresh();
  }
  async function act(action,args) {
    if(pending)return;
    setError('');setNotice('');
    if(['import','reparse','detail','reveal','remove'].includes(action)){
      setFileTask(beginFileTask(request,action,args,report,selection,history));
      return;
    }
    setPending(action);
    let consumed=false;
    try{
      if(action==='start'){
        const token=await capacity.startToken();
        if(!token)return;
        args={token};
        consumed=true;
      }
      const data=await request(action,args);
      setJob(captureSnapshot(data));setSelection(null);
      setReport(activeState(data.status)?null:data);
    } catch(failure){setError(failure.message);}
    finally{if(consumed)capacity.refresh();setPending('');}
  }
  const imported=report?.source==='import';
  const anomalyCount=Object.values(summary?.anomalyCounts||{}).reduce((sum,n)=>sum+(Number.isSafeInteger(n)&&n>0?n:0),0);
  const canAnalyzeAll=!!report?.digest&&anomalyCount>0;
  async function analyzeAll() {
    if(preparingAi.current||pending||!canAnalyzeAll)return;
    preparingAi.current=true;
    setAiBusy(true);setError('');setNotice('');
    try {
      await bringAiContext({reference:{kind:'perfetto',id:report.id,digest:report.digest}});
    } catch(failure) {setError(failure.message);}
    finally {preparingAi.current=false;setAiBusy(false);}
  }
  const importHelp=tr('仅在本机解析，保留源文件。支持 .pftrace、.perfetto-trace、.perfetto、.trace 和 .gz，请预留磁盘空间。');
  const recordLabel=item=>[
    item.source==='import'?tr('离线导入'):tr('设备采集'),
    item.source==='import'?item.fileName:item.deviceId,
    scenario[item.scene], new Date(item.startedAt).toLocaleString(locale),
    item.id===report?.id?'':reportStatus(item,state)
  ].filter(Boolean).join(' · ');
  const openEvent=(index,filter)=>{
    if(filter!==undefined)return act('detail',{id:report.id,anomalyIndex:index,kind:filter});
    const {kind,offset,startMs,pid}=summary.events[index];
    return act('detail',{id:report.id,event:index,...(needsTraceUpgrade(report)&&{anchor:{kind,offset,startMs,pid}})});
  };
  return <div className="diagnostic-workspace trace-workspace" data-dark={isDark} data-report={!!report}>
    {active?<section className={`trace-live diagnostic-header rounded-xl border ${theme.card}`}>
      <div className="trace-heading">
        <span><Activity size={22}/></span>
        <div role="status">
          <h3>{scenario[job.scene]} · {state[job.status]}</h3>
          <p className="trace-muted">{job.deviceId} · {job.elapsed!=null&&job.elapsed+' / '}{job.seconds} s{job.bytes>0&&' · '+(job.bytes/1024).toFixed(1)+' KiB'}</p>
          {job.status==='recording'&&<p className="trace-green">{tr('后台追踪中，切换页面不会中断采集。')}</p>}
        </div>
      </div>
      <div className="trace-actions">
        {job.status==='waiting-reboot'&&<>
          {deviceId!==job.deviceId&&deviceSelector}
          <button type="button" className="wb-btn wb-primary" disabled={!!pending||deviceId!==job.deviceId||!online} onClick={()=>act('recover',{id:job.id})}>{tr('取回开机跟踪')}</button>
        </>}
        <button type="button" className="wb-btn wb-danger" disabled={!!pending||job.status==='processing'||job.status==='preparing'} onClick={()=>act('stop',{id:job.id})}><Square size={14}/>{tr('停止追踪')}</button>
      </div>
      {job.status!=='waiting-reboot'&&<progress className="wb-meter" aria-label={state[job.status]}
        value={job.elapsed} max={job.seconds||1}/>}
    </section>:<PerformanceTraceControls condensed={!!report} {...{panel,setPanel,theme,isDark,deviceId,deviceSelector,android,online,pending,active,
      scenario,capacity,retryCheck,act,setError,message,importHelp}}/>}
    {fileTask&&<PerformanceTraceProgress request={request} task={fileTask}/>}
    {error&&<p role="alert" className="trace-caution">{error}</p>}
    {notice&&<p role="status" className="trace-green">{notice}</p>}
    {(history.length>0||report)&&<section className={`trace-library rounded-xl border ${theme.card}`}>
      <div className="trace-library-tools">
        <div className="trace-history">
          <History size={16} aria-hidden="true"/>
          <SelectMenu compact ariaLabel={tr('本机跟踪记录')} value={report?.id||''} placeholder={tr('本机跟踪记录')} isDark={isDark}
            className="min-w-0 flex-1" disabled={!!pending||active||aiBusy} onChange={id=>act('detail',{id})}
            options={history.map(item=>({value:item.id,label:recordLabel(item)}))}/>
          {report&&<button type="button" title={tr('查看详情')} className={'trace-badge '+(report.status==='completed'?'trace-green':'trace-amber')}
            onClick={()=>window.dispatchEvent(new CustomEvent('workbench:link',{detail:{group:'Perfetto',title:recordLabel(report),
              destination:{kind:'trace',id:report.id},description:selection?.focus?[selection.focus.kind,selection.focus.startMs+' ms',selection.focus.pid?'PID '+selection.focus.pid:''].filter(Boolean).join(' · '):reportStatus(report,state)}}))}>
            {reportStatus(report,state)}</button>}
        </div>
        {report&&<div className="trace-report-actions">
          {canAnalyzeAll&&<button type="button" data-trace-ai-all disabled={!!pending||aiBusy}
            title={tr('将全部 {0} 条异常带入 AI 中心，核对后分批发送。',{0:anomalyCount.toLocaleString(locale)})}
            className="wb-btn wb-primary" onClick={analyzeAll}>
            {aiBusy?<Loader2 size={14} className="animate-spin"/>:<Sparkles size={14}/>}
            {aiBusy?tr('正在准备全部异常…'):tr('AI 分析全部异常')}
          </button>}
          {!summary?.nativeOnly&&<AiContextButton className={canAnalyzeAll?'wb-btn wb-outline':'wb-btn wb-primary'} primary={!canAnalyzeAll} label={selection?tr('AI 分析选中事件'):tr('AI 分析摘要')} disabled={!!pending||aiBusy}
            context={()=>performanceTraceContext(report,selection,scenario[report.scene],reportStatus(report,state))}/>}
          {!!report.bytes&&<>
            <button type="button" className={button} disabled={!!pending||active||updating} title={updating?tr('正在后台更新跟踪分析…'):tr('重新解析')} aria-label={tr('重新解析')}
              onClick={()=>act('reparse',{id:report.id})}><RefreshCw size={14} className={pending==='reparse'||updating?'animate-spin':''}/><span>{tr('重新解析')}</span></button>
            <button type="button" className={button} disabled={!!pending} onClick={()=>act('reveal',{id:report.id})}
              title={imported?tr('查看副本'):tr('定位原始跟踪')} aria-label={imported?tr('查看副本'):tr('定位原始跟踪')}>
              <FolderOpen size={14}/><span>{imported?tr('查看副本'):tr('定位原始跟踪')}</span></button>
          </>}
          <button type="button" className={button+' trace-remove'} disabled={!!pending||active} onClick={()=>act('remove',{id:report.id})}
            title={tr('清除记录')} aria-label={tr('清除记录')}><Trash2 size={14}/><span>{tr('清除记录')}</span></button>
        </div>}
      </div>
      {report&&<>
        {updating&&<p role="status" className={summary?'sr-only':'trace-muted'}>{tr('正在后台更新跟踪分析…')}</p>}
        {upgrade==='failed'&&<p role="status" className="trace-muted">{tr('自动更新未完成，已保留原记录。')}</p>}
        {report.reason&&report.reason!=='incomplete'&&!(needsTraceUpgrade(report)&&upgrade!=='failed'&&
          ['unreadable_trace','no_events'].includes(report.reason))&&<p className="trace-caution">{message(report.reason)}</p>}
        {summary?.recoveredLineEndings&&<p className="trace-muted">{tr('已兼容旧版换行格式，原文件未修改。')}</p>}
        {(summary?.clipped||report.reason==='incomplete')&&<p className="trace-caution">
          {tr('仅恢复了部分数据，请结合原始跟踪核对；如需完整结果，请重新采集。')}</p>}
        <TraceStudio key={report.id+report.digest} {...{report,history,recordLabel,theme,isDark,panel,setPanel}} legacyFocus={selection?.focus}>
        {summary&&!summary.nativeOnly&&<PerformanceTraceReport key={report.id} isDark={isDark} report={report} request={request} selection={selection} disabled={!!pending}
          onOpen={openEvent} onBack={()=>setSelection(null)}/>}
        </TraceStudio>
      </>}
    </section>}
  </div>;
}
