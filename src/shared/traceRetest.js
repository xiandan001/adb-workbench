import {tr} from './i18n.js';

export function traceCandidate(report,device,application){
  return Boolean(report?.canRetest&&report.digest&&report.deviceId===device?.id&&application&&
    report.packageName===application&&device.status==='device'&&!report.deviceId.startsWith('hdc:'));
}

export async function startTraceRetest(report,binding) {
  const {id,digest,deviceId,packageName}=report;
  const reply=await window.electronAPI.perfTrace({action:'retest',id,digest,deviceId,packageName,binding});
  if(!reply?.ok){
    if(reply?.code==='consent')return;
    if(reply?.code==='busy')throw Error(tr('已有追踪任务'));
    throw Error(tr('设备或采集条件已变化，请重新核对。'));
  }
  const job=reply.result;
  if(job?.baselineId!==id||job.deviceId!==deviceId||job.packageName!==packageName)throw Error(tr('设备或采集条件已变化，请重新核对。'));
  window.dispatchEvent(new CustomEvent('workbench:trace-started',{detail:{job,baselineId:id}}));
  return job;
}
