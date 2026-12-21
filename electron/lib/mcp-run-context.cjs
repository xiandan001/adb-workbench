'use strict';
const { hasTaskStepScreenshot } = require('./task-step-evidence.cjs');

// Read only the selected archived round. Callers never supply a device string
// or file path. Screenshots are represented by task/round/step coordinates.
async function readAgentRoundSupport(record, archive, round, targetIndex) {
  const run=record.deviceRuns?.[targetIndex];
  if (!run) return null;
  const row=(await archive.round(round)).find(item=>item.targetIndex===targetIndex);
  if (!row) return null;
  const deviceId=run.originalDeviceId||run.deviceId;
  const roundIndex=record.mode==='stress'?round:null;
  const logs=[],screenshots=[];
  function add(value) {
    if (typeof value!=='string'||!value.trim()||logs.length>=8) return;
    const safe=deviceId ? value.slice(0,2048).split(deviceId).join('[target]') : value.slice(0,2048);
    logs.push(safe);
  }
  for (const warning of row.warnings||[]) if (warning.fail) add(warning.detail||warning.label);
  for (const step of row.steps||[]) {
    if (step.status==='failed'||step.status==='cancelled') add(step.error);
    if (!(step.screenshotArtifact||step.type==='screenshot'&&step.artifact) || screenshots.length>=4) continue;
    const stepIndex=step.index??record.scriptSteps?.findIndex(entry=>entry.id===step.id);
    if (await hasTaskStepScreenshot(record,{taskId:record.id,deviceId,roundIndex,stepId:step.id,stepIndex})) {
      screenshots.push({targetIndex,round,stepIndex});
    }
  }
  for (const line of record.logs||[]) if (line.deviceId===deviceId && (line.roundIndex??null)===roundIndex &&
    /失败|异常|错误|超时|error|failed|exception|timeout/i.test(line.message)) add(line.message);
  return {logs,screenshots,truncated:logs.length===8||screenshots.length===4};
}
module.exports={readAgentRoundSupport};
