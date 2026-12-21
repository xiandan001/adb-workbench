'use strict';
const {monitorEventLoopDelay,performance}=require('node:perf_hooks');

// Native histogram, no per-sample JS callbacks or extra renderer polling.
// The reported delay excludes the histogram's own sampling interval.
function createDesktopHealth(){
  const resolution=100;
  const delays=monitorEventLoopDelay({resolution});
  let last=performance.eventLoopUtilization();
  delays.enable();
  function sample(){
    const next=performance.eventLoopUtilization();
    const usage=performance.eventLoopUtilization(next,last);
    last=next;
    const peakMs=delays.count?Math.max(0,Math.round(delays.max/1e6-resolution)):null;
    delays.reset();
    return {peakMs,busyPercent:Number.isFinite(usage.utilization)?Math.round(usage.utilization*100):null};
  }
  return {sample,close:()=>delays.disable()};
}
module.exports={createDesktopHealth};
