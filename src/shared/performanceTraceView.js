import { durationLimits, ioBurstCount, ioWindowMs, rssGrowthKiB, traceAnomaly } from '../../electron/lib/performance-trace-anomaly.mjs';
import { tr } from './i18n.js';

export function traceReason(event) {
  const code=traceAnomaly(event.kind,event.durationMs,event);
  if(!code)return '';
  const values={0:event.durationMs,1:durationLimits[code]};
  switch(code){
    case 'drop':return tr('FrameTimeline 记录了掉帧，该帧未呈现。');
    case 'late':return tr('FrameTimeline 标记该帧晚于预计时间呈现。');
    case 'appDeadline':return tr('FrameTimeline 标记应用未按时完成该帧。');
    case 'sfCpuDeadline':return tr('FrameTimeline 标记系统合成器的 CPU 工作未按时完成。');
    case 'sfGpuDeadline':return tr('FrameTimeline 标记系统合成器的 GPU 工作未按时完成。');
    case 'sfScheduling':return tr('FrameTimeline 标记系统合成调度异常。');
    case 'prediction':return tr('FrameTimeline 标记帧时间预测偏差。');
    case 'displayHal':return tr('FrameTimeline 标记显示硬件抽象层异常。');
    case 'buffer':return tr('FrameTimeline 标记应用缓冲区积压。');
    case 'sfBuffer':return tr('FrameTimeline 标记系统合成缓冲区积压。');
    case 'jank':return tr('FrameTimeline 记录了卡顿，未提供具体原因。');
    case 'frame':return tr('单帧耗时 {0} ms，达到慢帧阈值 {1} ms。',values);
    case 'launch':return tr('应用启动片段耗时 {0} ms，达到阈值 {1} ms。',values);
    case 'boot':return tr('开机阶段片段耗时 {0} ms，达到阈值 {1} ms。',values);
    case 'main-wait':return tr('主线程等待 {0} ms，达到阈值 {1} ms。等待也可能是空闲休眠。',values);
    case 'cpu-delay':return tr('线程已就绪，等待 CPU 调度 {0} ms，达到阈值 {1} ms。',values);
    case 'slice':return tr('单个跟踪片段持续 {0} ms，达到阈值 {1} ms。',values);
    case 'memory':return tr('常驻内存净增 {0}，达到阈值 {1} MiB。仅凭增长不能判断泄漏。',
      {0:traceSize(event.deltaKiB*1024),1:rssGrowthKiB/1024});
    case 'io':return tr('I/O 请求密集：{0} ms 内发起 {1} 次，达到 {2} ms 内 {3} 次的阈值。该跨度不是单次延迟。',
      {0:event.durationMs,1:event.count,2:ioWindowMs,3:ioBurstCount});
  }
}

export function traceRuleNote() {
  return tr('本地排查阈值：单帧 {0} ms，应用启动或开机片段 {1} ms，主线程等待 {2} ms，CPU 调度等待 {3} ms，耗时区间 {4} ms，常驻内存净增 {5} MiB，{6} ms 内发起 {7} 次 I/O 请求。',{
    0:durationLimits.frame,1:durationLimits.launch,2:durationLimits['main-wait'],3:durationLimits['cpu-delay'],
    4:durationLimits.slice,5:rssGrowthKiB/1024,6:ioWindowMs,7:ioBurstCount
  });
}

// Keep the parser's event index: "detail" addresses the unfiltered summary.
export function traceLayout(summary, selection, locale) {
  const events=selection?.events ?? summary.events;
  const rows=events.map((event,index)=>({event,index,reason:traceReason(event)}));
  const lanes=new Map();
  for(const row of rows){
    const kind=row.event.kind;
    if(!lanes.has(kind))lanes.set(kind,[]);
    lanes.get(kind).push(row);
  }
  const first=Number.isFinite(summary.startMs)?summary.startMs:Math.min(...events.map(row=>row.startMs));
  const last=Number.isFinite(summary.endMs)?summary.endMs:Math.max(...events.map(row=>row.endMs));
  const start=selection?Math.max(first,selection.focus.startMs-100):first;
  const end=selection?Math.min(last,selection.focus.endMs+100):last;
  const scope=selection||summary;
  const shown=rows.filter(row=>row.reason).length;
  const counts=scope.anomalyCounts;
  const sampled=!counts&&(scope.eventCount>rows.length||!!scope.limited);
  let total=0;
  for(const [kind,items] of lanes){
    const count=counts?.[kind];
    total+=Number.isSafeInteger(count)&&count>=0?count:items.filter(row=>row.reason).length;
  }
  return {rows,lanes,first,start,end,span:Math.max(end-start,0),shown,total,totalLabel:total.toLocaleString(locale),sampled};
}

export function traceBar(event,{start,span}) {
  if(!span)return {left:'0%',width:'0%'};
  const position=ms=>Math.min(100,Math.max(0,(ms-start)/span*100));
  const left=position(event.startMs);
  return {left:left+'%',width:Math.max(0,position(event.endMs)-left)+'%'};
}

export function traceHighlight(events,scene) {
  const frame=events.filter(row=>(row.kind==='frame'||row.kind==='drop')&&Number.isFinite(row.durationMs));
  const memory=events.filter(row=>row.kind==='memory'&&Number.isFinite(row.deltaKiB));
  const timed=events.filter(row=>row.kind!=='memory'&&Number.isFinite(row.durationMs));
  if(memory.length&&(scene==='memory'||!timed.length)){
    const peak=memory.reduce((a,b)=>Math.abs(a.deltaKiB)>=Math.abs(b.deltaKiB)?a:b);
    return {type:'memory',value:peak.deltaKiB};
  }
  if(!timed.length)return null;
  const useFrame=frame.length>0&&['frames','ui'].includes(scene);
  return {type:useFrame?'frame':'duration',value:Math.max(...(useFrame?frame:timed).map(row=>row.durationMs))};
}

const round=value=>Number(value.toFixed(3));
export function traceTime(ms) {
  return !Number.isFinite(ms)?'—':Math.abs(ms)>=1000?round(ms/1000)+' s':round(ms)+' ms';
}
export function traceSize(bytes) {
  if(!Number.isFinite(bytes))return '—';
  const sign=bytes<0?'−':'';
  const value=Math.abs(bytes);
  if(value<1024)return sign+value+' B';
  if(value<1048576)return sign+(value/1024).toFixed(1)+' KiB';
  if(value>=1073741824)return sign+(value/1073741824).toFixed(2)+' GiB';
  return sign+(value/1048576).toFixed(2)+' MiB';
}
