import {useState} from 'react';
import { Video, RotateCcw, Code2 } from 'lucide-react';
import {tr,useLocale} from '../shared/i18n.js';
import {startTraceRetest} from '../shared/traceRetest.js';

export default function TraceReplayLink({report,selection,disabled}) {
  useLocale();
  const [pending,busy]=useState(false),[error,fail]=useState(null);
  if(!report)return null;
  const {deviceId,id:traceId,reproductionId:sessionId}=report;
  const {startMs,endMs}=selection?.focus||selection||{};
  const open=()=>window.dispatchEvent(new CustomEvent('workbench:trace-replay',
    {detail:{deviceId,traceId,sessionId,startMs,endMs}}));
  const {trigger,triggerLoss}=report;
  const reasons={anr:'ANR',crash:tr('应用崩溃'),jank:tr('界面卡顿')};
  const repeat=async()=>{
    if(pending||disabled)return;
    busy(true);fail(null);
    try{await startTraceRetest(report);}
    catch(e){fail({id:traceId,message:e.message});}
    finally{busy(false);}
  };
  const ide=()=>window.dispatchEvent(new CustomEvent('workbench:ide',
    {detail:{deviceId,packageName:report.packageName,traceId,baselineId:sessionId}}));
  return <>
    {report.canRetest&&<>
      <button className="trace-link" type="button" onClick={repeat} disabled={pending||disabled}>
        <RotateCcw size={14}/>{tr('按原条件复测')}</button>
      {report.packageName&&<button className="trace-link" type="button" onClick={ide} disabled={pending||disabled}>
        <Code2 size={14}/>{tr('IDE 复测')}</button>}
    </>}
    {error?.id===traceId&&<span role="alert" className="trace-amber">{error.message}</span>}
    {trigger&&<span className="trace-amber">{tr('异常触发保存')} · {reasons[trigger.kind]} · +{((trigger.at-report.startedAt)/1000).toFixed(2)} s</span>}
    {triggerLoss&&<span className="trace-amber">{tr('部分日志不可用，可能漏掉触发信号。')}</span>}
    {sessionId&&<button type="button" className="trace-link" onClick={open}>
    <Video size={14}/>{report.jointPartial?tr('查看部分联合证据'):tr('同步回放')}
    </button>}
  </>;
}
