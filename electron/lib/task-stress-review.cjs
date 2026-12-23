'use strict';
const {roundOutcome}=require('./rs232-task-outcomes.mjs');
const { readRows } = require('./task-stress-checkpoint.cjs');
const { classify } = require('./task-round-actions.cjs');
const { copyTransaction, occurrence } = require('./task-protocol-review.cjs');
const { stressDifferences, runDuration, baselineAudit } = require('./task-run-comparison.mjs');
const { newEvidence, observeRound } = require('./comparable-baseline.mjs');
const { tr } = require('./localization.cjs');

async function* observations(root,record) {
  let any=false;
  for await (const row of readRows(root,record)) {
    any=true;
    yield row;
  }
  if (any) return;
  // Never read an absolute path from imported history. Older summaries contain
  // only a bounded preview; label it rather than inventing missing passes.
  const preview=(record.protocolReview?.transactions || []).map(copyTransaction).filter(Boolean);
  for (const [targetIndex,run] of record.deviceRuns.entries()) {
    for (const row of run.stressRounds || []) {
      yield {...row,preview:true,targetIndex,deviceId:run.deviceId,
        transactions:preview.filter(t=>t.targetIndex===targetIndex && t.round===row.index)};
    }
  }
}
const round2=n=>Math.round(n*100)/100;
function durationStats(histogram,count,sum) {
  if (!count) return {mean:null,p95:null};
  let rank=Math.ceil(count*0.95);
  for (const ms of [...histogram.keys()].sort((a,b)=>a-b)) {
    rank-=histogram.get(ms);
    if (rank<=0) return {mean:round2(sum/count),p95:ms};
  }
}

async function metrics(root,record,visitor) {
  const s=record.stressSummary;
  const reasons={timeout:0,mismatch:0,unverified:0,cancelled:0,other:0};
  const histogram=new Map();
  const evidence=newEvidence();
  let rows=0,failed=0,unverified=0,cancelled=0,success=0,steps=0,transactions=0,latencies=0,sum=0,partial=false;
  for await (const row of observations(root,record)) {
    observeRound(evidence,row,record.scriptSteps);
    rows++;
    if (row.status==='success') success++;
    if (roundOutcome(row)==='unverified') unverified++;
    else if (row.status==='failed') failed++;
    if (row.status==='cancelled') cancelled++;
    partial ||= Boolean(row.preview || row.transactionTruncation);
    const linked=new Map();
    for (const tx of row.transactions) {
      transactions++;
      const key = JSON.stringify([tx.stepId,occurrence(tx)]);
      if (!linked.has(key)) linked.set(key,[]);
      linked.get(key).push(tx);
      if (tx.truncated) partial=true;
      // A timeout or ACK is not an observed final response time.
      if (!tx.rx || tx.transactionStatus==='timeout' || tx.status==='timeout' || !Number.isSafeInteger(tx.elapsedMs) || tx.elapsedMs<0) continue;
      latencies++; sum+=tx.elapsedMs;
      histogram.set(tx.elapsedMs,(histogram.get(tx.elapsedMs)||0)+1);
    }
    const errors=new Set(), items=[];
    for (const step of row.steps) {
      steps++;
      const txs=linked.get(JSON.stringify([step.id,occurrence(step)]))||[];
      const type=['failed','cancelled'].includes(step.status) ? classify(step,txs) : '';
      if (type) errors.add(type);
      if (txs.some(t=>t.transactionStatus==='timeout' || t.status==='timeout')) errors.add('timeout');
      if (txs.some(t=>t.status==='fail' || t.caseStatus==='fail')) errors.add('mismatch');
      items.push({step,type,txs});
    }
    if ((row.warnings || []).some(w=>w.fail)) errors.add('other');
    if (row.status==='cancelled') errors.add('cancelled');
    if (row.status==='failed' && !errors.size) errors.add('other');
    for (const type of errors) reasons[type]++;
    if (visitor) await visitor(row,items,errors);
  }
  const complete=!partial && rows===s.totalRounds && success===s.successRounds && failed===s.failedRounds && unverified===(s.unverifiedRounds||0) && cancelled===(s.cancelledRounds||0)
    && (!record.protocolReview?.journal || record.protocolReview.journal.transactions===transactions);
  const interrupted=record.interrupted===true || record.status==='cancelled' || Boolean(s.cancelledRounds);
  const firmware=[...new Set([...record.deviceRuns.map(run=>run.firmwareBuild),record.comparisonContext?.firmware].filter(Boolean))];
  if (!complete) evidence.issues.push('partial');
  const original=baselineAudit(record,tr);
  const checked=baselineAudit({...record,stressSummary:{...s,evidence}},tr);
  const baselineIssues=[...new Set([...original.issues,...checked.issues])];
  return {id:record.id,name:record.scriptName,startedAt:record.startedAt,status:record.status,elapsed:runDuration(record),firmware,
    total:s.totalRounds,success:s.successRounds,failed:complete?failed:s.failedRounds,unverified:complete?unverified:s.unverifiedRounds||0,notRun:s.notRunRounds||0,cancelled:s.cancelledRounds||0,
    rate:s.totalRounds ? round2(s.successRounds/s.totalRounds*100) : null,rows,steps,transactions,complete,interrupted,
    reasons,latencies,baselineIssues,...durationStats(histogram,latencies,sum)};
}
function difference(before,after) {
  const result={};
  for (const key of ['total','success','failed','cancelled','rate','elapsed','latencies','mean','p95']) {
    result[key]=[after[key],before[key]].every(Number.isFinite)?round2(after[key]-before[key]):null;
  }
  result.reasons=Object.fromEntries(Object.keys(after.reasons).map(k=>[k,after.reasons[k]-before.reasons[k]]));
  return result;
}
async function compare(root,a,b,{firmwareOnly=false}={}) {
  if (!a || !b || a.id===b.id || [a,b].some(r=>r.mode!=='stress' || !r.stressSummary)) throw Error(tr('运行记录无效。'));
  const before=await metrics(root,a), after=await metrics(root,b);
  const issues=[...new Set([...stressDifferences(a,b,{firmwareOnly,tr}),...before.baselineIssues,...after.baselineIssues])];
  if (!(Date.parse(a.startedAt)<Date.parse(b.startedAt) && Date.parse(a.endedAt)<=Date.parse(b.startedAt))) issues.push(tr('基准必须先于本次开始并已结束'));
  return {before,after,issues,firmwareOnly,comparable:!issues.length,delta:issues.length?null:difference(before,after)};
}
module.exports={metrics,compare};
