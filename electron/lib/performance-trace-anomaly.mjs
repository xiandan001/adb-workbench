// Local screening thresholds, not Android verdicts. Both the worker (all
// events) and the renderer (including previous reports) use the same rules.
export const durationLimits = Object.freeze({
  frame:34, launch:1000, boot:1000, 'main-wait':500, 'cpu-delay':50, slice:200
});
export const rssGrowthKiB = 32 * 1024;
export const ioBurstCount = 64;
export const ioWindowMs = 1000;
export const anomalyPageSize = 100;

// An empty count map is a completed analysis, not a legacy report.
export function needsTraceUpgrade(report) {
  return !!report?.bytes && !!report.digest && (!report.summary?.anomalyCounts ||
    report.reason==='no_events'&&!report.summary?.nativeChecked&&!report.summary?.nativeOnly&&
      !report.summary?.clipped&&!report.summary?.recoveredLineEndings);
}

export function traceAnomaly(kind,durationMs,meta) {
  if(kind==='drop')return 'drop';
  if(kind==='memory')return Number.isFinite(meta.deltaKiB)&&meta.deltaKiB>=rssGrowthKiB?'memory':'';
  if(kind==='frame'){
    // ActualSurfaceFrameStart.jank_type is a bit mask. Prefer a recorded
    // deadline miss over a generic late presentation or duration heuristic.
    const flags=Number.isSafeInteger(meta.jankType)&&meta.jankType>0?meta.jankType:0;
    if(flags&1024)return 'drop';
    if(flags&64)return 'appDeadline';
    if(flags&16)return 'sfCpuDeadline';
    if(flags&32)return 'sfGpuDeadline';
    if(flags&2)return 'sfScheduling';
    if(flags&4)return 'prediction';
    if(flags&8)return 'displayHal';
    if(flags&128)return 'buffer';
    if(flags&512)return 'sfBuffer';
    if(meta.late===true)return 'late';
    if(flags&256)return 'jank';
  }
  if(!Number.isFinite(durationMs)||durationMs<0)return '';
  if(kind==='io')return durationMs<=ioWindowMs&&Number.isSafeInteger(meta.count)&&meta.count>=ioBurstCount?'io':'';
  return Object.hasOwn(durationLimits,kind)&&durationMs>=durationLimits[kind]?kind:'';
}
