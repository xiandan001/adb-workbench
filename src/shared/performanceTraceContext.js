import { tr } from './i18n.js';

// Do not forward untrusted trace labels, process names, paths or device identifiers.
const kinds=new Set(['frame','drop','launch','boot','memory','cpu-delay','main-wait','io','slice']);
const numeric=value=>Number.isFinite(value)?value:undefined;
function metric(row) {
  if(!kinds.has(row?.kind))return null;
  return {kind:row.kind,startMs:numeric(row.startMs),endMs:numeric(row.endMs),durationMs:numeric(row.durationMs),
    deltaKiB:numeric(row.deltaKiB),count:numeric(row.count),pid:numeric(row.pid),offset:numeric(row.offset)};
}

function timeRange(startMs,endMs,base) {
  if(!Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<startMs)return;
  const range={startMs,endMs};
  if(Number.isFinite(base)){
    range.relativeStartMs=Number((startMs-base).toFixed(3));
    range.relativeEndMs=Number((endMs-base).toFixed(3));
  }
  return range;
}

function bounds(summary,focus) {
  const trace=timeRange(summary?.startMs,summary?.endMs,summary?.startMs);
  if(!focus)return {trace,range:trace};
  const range=timeRange(Math.max(trace?.startMs??0,focus.startMs-100),
    Math.min(trace?.endMs??Infinity,focus.endMs+100),trace?.startMs);
  return {trace,range};
}

function statistics(summary) {
  if(!Array.isArray(summary?.stats))return [];
  return summary.stats.filter(item=>kinds.has(item?.kind)&&Number.isSafeInteger(item.count)&&item.count>0)
    .slice(0,kinds.size).map(item=>({kind:item.kind,count:item.count,peakMs:numeric(item.peakMs),
      peakDeltaKiB:numeric(item.peakDeltaKiB),offset:numeric(item.offset)}));
}

export function performanceTraceContext(report,selection,scene,status) {
  const {summary}=report;
  const focus=metric(selection?.focus);
  const data=focus?selection:summary;
  const {trace,range}=bounds(summary,focus);
  const events=(data?.events||[]).slice(0,80).map(metric).filter(Boolean)
    .filter(row=>!focus||!range||(row.startMs<=range.endMs&&row.endMs>=range.startMs))
    .map(row=>({...row,...timeRange(row.startMs,row.endMs,trace?.startMs)}));
  const clipped=Boolean(data?.clipped||summary?.clipped||report.reason==='incomplete');
  const title=['Perfetto',scene,focus?tr('事件上下文')+' ±100 ms':tr('整份跟踪摘要')].join(' · ');
  const stats=statistics(data);
  const info={
    scene,status,source:report.source==='import'?'import':'capture',requestedSeconds:numeric(report.seconds),bytes:numeric(report.bytes),
    reason:['incomplete','disconnected','unreadable_trace','no_events','empty','limit','changed','interrupted'].includes(report.reason)?report.reason:undefined,
    scope:focus?'focus ±100 ms':'summary',timeUnit:'ms',range,traceRange:trace,
    offsetUnit:'byte',offsetOrigin:'trace-file-start',offsetTarget:'packet',
    focus:focus?{...focus,...timeRange(focus.startMs,focus.endMs,trace?.startMs)}:undefined,
    clock:summary?.clock==='device-boot'?'device-boot':'unknown',alignedToHost:false,
    eventCount:numeric(data?.eventCount),included:events.length,clipped,limited:!!data?.limited,
    recoveredLineEndings:!!summary?.recoveredLineEndings,
    unverified:data?.unverified?.filter(kind=>kinds.has(kind))||[]
  };
  const question=events.length?[
    focus?tr('围绕 Perfetto 焦点事件和已给出的上下文起止时间，解释前后哪些事件重叠或先后发生，给出下一步验证方法。'):
      tr('分析整个 Perfetto 跟踪摘要，不需要选区。先给出最值得排查的现象及量化依据，再按优先级给出可执行的验证步骤。'),
    tr('优先用相对时间、指标、线程编号和偏移引用证据。区分观测和推测，不推断应用归属，不把未验证项视为正常，不跨缺口归因。')
  ].join(' '):tr('这份 Perfetto 记录没有可分析的事件。请解释采集或解析异常，给出恢复与重采步骤，不要推断设备性能。');
  const notes=events.length?[
    focus?tr('已选事件与相邻事件的交集按上下文范围判断，不能把跨边界事件的全部耗时算入区间。'):
      tr('这是完整摘要的分析范围，不存在用户选中区间，无需补充选区边界。'),
    trace&&tr('时间单位为毫秒，relativeStartMs 和 relativeEndMs 相对于跟踪的首个可读采样点。'),
    stats.length?tr('重点事件为筛选样本，不代表原始跟踪有缺口。分类统计覆盖此范围内已识别的事件；I/O 时长是聚合区间跨度，不是单次请求延迟。'):
      tr('旧记录没有完整分类统计，仅按所附事件分析，不外推总数或比例。'),
    clipped&&tr('原始跟踪有缺口，仅分析可读区间。')
  ].filter(Boolean):[];
  // A deliberately selected summary is not itself a truncated handoff.
  return {view:{origin:'perfetto',title,question,truncated:clipped,
    text:[title,JSON.stringify(info),...notes,...stats.map(item=>JSON.stringify({stat:item})),
      ...events.map(row=>JSON.stringify(row))].join('\n')}};
}
