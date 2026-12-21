// The execution state remains fail-closed for flow control and old journals.
// Evidence and pass/fail statistics distinguish a missing verdict from a NACK.
const unknown=new Set(['acknowledged','unverified','ambiguous','session-ended','final-timeout']);
const count=value=>Number.isSafeInteger(value)&&value>=0?value:0;
export function stepOutcome(step){
  if(step?.status==='failed'&&unknown.has(step.rs232Outcome))return 'unverified';
  return step?.status;
}
export function roundOutcome(round){
  if(round.status!=='failed'||round.warnings?.some(w=>w.fail))return round.status;
  let unverified=false;
  for(const step of round.steps||[]){
    const result=stepOutcome(step);
    if(result==='failed')return 'failed';
    if(result==='unverified')unverified=true;
  }
  return unverified?'unverified':round.status;
}
export function countUnsuccessfulStep(task,step){
  const status=stepOutcome(step);
  const key=status==='cancelled'?'cancelledSteps':status==='unverified'?'unverifiedSteps':'failedSteps';
  task[key]=count(task[key])+1;
}
export function outcomeCounts(task){
  const s=task.stressSummary;
  const passed=count(s?s.successRounds:task.completedSteps);
  const failed=count(s?s.failedRounds:task.failedSteps);
  const unknown=count(s?s.unverifiedRounds:task.unverifiedSteps);
  const cancelled=count(s?s.cancelledRounds:task.cancelledSteps);
  const planned=count(s?s.plannedRounds:task.totalSteps);
  const notRun=Math.max(0,planned-passed-failed-unknown-cancelled);
  return {unit:s?'rounds':'steps',passed,failed,unknown,cancelled,notRun};
}
