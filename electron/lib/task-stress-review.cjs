'use strict';
const { readRows } = require('./task-stress-checkpoint.cjs');
const { classify } = require('./task-round-actions.cjs');
const { copyTransaction } = require('./task-protocol-review.cjs');
const { matchDevices, runDuration } = require('./task-run-comparison.mjs');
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
  let rows=0,failed=0,cancelled=0,success=0,steps=0,transactions=0,latencies=0,sum=0,partial=false;
  for await (const row of observations(root,record)) {
    rows++;
    if (row.status==='success') success++;
    if (row.status==='failed') failed++;
    if (row.status==='cancelled') cancelled++;
    partial ||= Boolean(row.preview || row.transactionTruncation);
    const linked=new Map();
    for (const tx of row.transactions) {
      transactions++;
      if (!linked.has(tx.stepId)) linked.set(tx.stepId,[]);
      linked.get(tx.stepId).push(tx);
      if (tx.truncated) partial=true;
      // A timeout or ACK is not an observed final response time.
      if (!tx.rx || !Number.isSafeInteger(tx.elapsedMs) || tx.elapsedMs<0) continue;
      latencies++; sum+=tx.elapsedMs;
      histogram.set(tx.elapsedMs,(histogram.get(tx.elapsedMs)||0)+1);
    }
    const errors=new Set(), items=[];
    for (const step of row.steps) {
      steps++;
      const txs=linked.get(step.id)||[];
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
  const complete=!partial && rows===s.totalRounds && success===s.successRounds && failed===s.failedRounds && cancelled===(s.cancelledRounds||0)
    && (!record.protocolReview?.journal || record.protocolReview.journal.transactions===transactions);
  const interrupted=record.interrupted===true || record.status==='cancelled' || Boolean(s.cancelledRounds);
  const firmware=[...new Set(record.deviceRuns.map(run=>run.firmwareBuild).filter(Boolean))];
  return {id:record.id,name:record.scriptName,startedAt:record.startedAt,status:record.status,elapsed:runDuration(record),firmware,
    total:s.totalRounds,success:s.successRounds,failed:s.failedRounds,cancelled:s.cancelledRounds||0,
    rate:s.totalRounds ? round2(s.successRounds/s.totalRounds*100) : null,rows,steps,transactions,complete,interrupted,
    reasons,latencies,...durationStats(histogram,latencies,sum)};
}
function difference(before,after) {
  const result={};
  for (const key of ['total','success','failed','cancelled','rate','elapsed','latencies','mean','p95']) {
    result[key]=[after[key],before[key]].every(Number.isFinite)?round2(after[key]-before[key]):null;
  }
  result.reasons=Object.fromEntries(Object.keys(after.reasons).map(k=>[k,after.reasons[k]-before.reasons[k]]));
  return result;
}
async function compare(root,a,b) {
  if (!a || !b || a.id===b.id || [a,b].some(r=>r.mode!=='stress' || !r.stressSummary)) throw Error(tr('运行记录无效。'));
  const before=await metrics(root,a), after=await metrics(root,b);
  const issues=[];
  if (!a.scriptId || a.scriptId!==b.scriptId || !a.scriptHash || a.scriptHash!==b.scriptHash ||
      (a.targetPlatform||'android')!==(b.targetPlatform||'android')) issues.push(tr('脚本或运行参数不同'));
  if (!a.stressPolicyHash || a.stressPolicyHash!==b.stressPolicyHash ||
      !a.inputHash || a.inputHash!==b.inputHash) issues.push(tr('压测设置或输入文件不同，或缺少快照'));
  if (!matchDevices(a.deviceRuns,b.deviceRuns,false)) issues.push(tr('设备身份不同或无法确认'));
  if (!before.complete || !after.complete || !before.total || !after.total) issues.push(tr('逐轮证据不完整'));
  if (before.interrupted || after.interrupted || [a,b].some(r=>r.protocolReview?.plannedRounds>r.stressSummary.totalRounds)) issues.push(tr('任务中断或提前结束'));
  return {before,after,issues,comparable:!issues.length,delta:difference(before,after)};
}
module.exports={metrics,compare};
