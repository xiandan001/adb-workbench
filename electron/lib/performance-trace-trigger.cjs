'use strict';
const {openAutomaticLogs}=require('./reproduction-auto-logs.cjs');

function triggerSignal({kind,text}) {
  if(kind==='crash'||kind==='anr')return kind;
  const skip=/^\d\d-\d\d\s+[\d:.]+\s+\d+\s+\d+\s+[IWE]\s+Choreographer\s*:\s*Skipped (\d+) frames!/.exec(text);
  if(skip&&Number(skip[1])>=30)return 'jank';
}

// Only store the kind and host receipt time, never device log messages. The
// reader is transport-bound and owned by this one detached Perfetto session.
function watchTrigger(job,fire,open=openAutomaticLogs) {
  const lost=()=>{job.triggerLoss=true;};
  return open(job.deviceId,{onLoss:lost,onEnd:lost,onLog:entry=>{
    const reason=triggerSignal(entry);
    if(reason)fire(reason);
  }},job.ref,{triggerOnly:true});
}
module.exports={watchTrigger,triggerSignal};
