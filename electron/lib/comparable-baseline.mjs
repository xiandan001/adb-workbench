// Shared by the live recorder, offline reader and renderer. Evidence summaries
// are bounded by target count, not by the number of rows or transactions.
export const newEvidence = () => ({ version:1, rows:0, byTarget:[], issues:[] });

export function observeRound(evidence,row,definitions) {
  const flag = code => { if (!evidence.issues.includes(code)) evidence.issues.push(code); };
  const target=row.targetIndex;
  evidence.rows++;
  const expected=(evidence.byTarget[target] || 0)+1;
  if (row.index!==expected) flag('sequence');
  evidence.byTarget[target]=expected;
  if (row.status==='cancelled') flag('interrupted');
  if (row.preview || row.transactionTruncation || row.transactions?.some(tx=>tx.truncated)) flag('partial');
  if (row.warnings?.some(w=>w.fail && ['collection','deviceRebind'].includes(w.type))) flag('partial');
  const observed=new Map(), replies=new Map(), seen=new Set();
  const key=(id,entry)=>JSON.stringify([id,entry.loopRounds,entry.attempt]);
  for (const tx of row.transactions || []) {
    const k=key(tx.stepId,tx);
    if (!replies.has(k)) replies.set(k,[]);
    replies.get(k).push(tx);
  }
  for (const step of row.steps) {
    const k=JSON.stringify([step.id,step.loopRounds]);
    if (seen.has(k) || observed.has(step.id) && (!row.stepTotals || !step.loopRounds?.length)) flag('sequence');
    seen.add(k);
    if (!observed.has(step.id)) observed.set(step.id,[]);
    observed.get(step.id).push(step);
  }
  for (const definition of definitions || []) {
    const items=observed.get(definition.id);
    if (!items) { flag('partial'); continue; }
    for (const step of items) {
      if (!['success','failed'].includes(step.status) || step.type && step.type!==definition.type) {
        flag('partial'); continue;
      }
      if (definition.type!=='rs232Query' && definition.type!=='ipControlQuery') continue;
      // A final reply from another iteration or a failed attempt cannot prove this step.
      const txs=replies.get(key(step.id,step)) || [];
      const finals=txs.filter(tx=>tx.role!=='action' && tx.rx);
      if (!txs.length) flag('partial');
      if (step.status==='success' && (!finals.length || (step.rs232Cases || []).some(c=>
        c.status!=='pass' || !finals.some(tx=>tx.caseIndex===c.index && tx.role==='readback')))) flag('ack');
      if (step.status==='failed' && !finals.length && txs.some(tx=>tx.ack)) flag('ack');
    }
  }
}

export function evidenceIssues(record,tr=s=>s,proof=record?.stressSummary?.evidence) {
  const summary=record?.stressSummary || {}, ctx=record?.comparisonContext;
  const issues=[];
  if (record?.simulated===true || record?.source==='simulated' || ctx?.simulated===true || ctx?.source==='simulated' ||
      record?.protocolReview?.transactions?.some?.(row=>row.simulated===true)) issues.push(tr('模拟记录不参与实机准入'));
  if (!ctx || ctx.version!==1 || proof?.version!==1) issues.push(tr('旧记录缺少可比性快照'));
  const codes=Array.isArray(proof?.issues) ? proof.issues : [];
  if (codes.includes('ack') || summary.unverifiedRounds || record.unverifiedSteps) issues.push(tr('只有 ACK 或缺少最终读回'));
  if (codes.includes('sequence')) issues.push(tr('逐轮记录重复或不连续'));
  const completed=summary.totalRounds;
  const counts=proof?.byTarget;
  if (!Number.isSafeInteger(completed) || completed<=0 || completed!==summary.successRounds+summary.failedRounds+(summary.unverifiedRounds || 0)+(summary.cancelledRounds || 0) ||
      !Array.isArray(counts) || counts.length!==record.deviceRuns?.length || counts.reduce((n,c)=>n+c,0)!==completed ||
      proof.rows!==completed || codes.includes('partial') || (ctx?.planned && counts.some(count=>count!==ctx.planned)) ||
      record.protocolReview?.plannedRounds>completed) issues.push(tr('逐轮证据不完整'));
  if (!['success','failed'].includes(record.status) || summary.cancelledRounds || record.interrupted ||
      codes.includes('interrupted') || summary.stoppedEarly) issues.push(tr('任务中断或提前结束'));
  return issues;
}

export function verifiedBoard(ctx) {
  return ctx?.source==='board-label' && /^[a-f0-9]{64}$/.test(ctx.asset) && !!ctx.stationId &&
    Number.isSafeInteger(ctx.revision) && ctx.revision>0 && Number.isFinite(Date.parse(ctx.verifiedAt));
}

export function conditionDifferences(before,after,{firmwareOnly=false,tr=s=>s}={}) {
  const a=before.comparisonContext || {}, b=after.comparisonContext || {};
  const issues=[];
  if (!before.scriptId || before.scriptId!==after.scriptId || !before.scriptHash || before.scriptHash!==after.scriptHash ||
      (before.targetPlatform||'android')!==(after.targetPlatform||'android')) issues.push(tr('脚本或运行参数不同'));
  if (!before.inputHash || before.inputHash!==after.inputHash) issues.push(tr('输入文件不同或缺少摘要'));
  if (before.mode==='stress' && (!before.stressPolicyHash || before.stressPolicyHash!==after.stressPolicyHash)) issues.push(tr('压测策略不同或缺少快照'));
  if (!a.parameters || a.parameters!==b.parameters) issues.push(tr('参数表不同或缺少快照'));
  if (!a.rules || a.rules!==b.rules || a.protocol!==b.protocol || a.ruleVersion!==b.ruleVersion) issues.push(tr('协议或验收规则不同'));
  if (a.policy!==b.policy || JSON.stringify(a.serial)!==JSON.stringify(b.serial) ||
      a.ipMode!==b.ipMode || (!!a.stationId || !!b.stationId) && !a.policy) issues.push(tr('工位配置未证明等价'));
  if (a.protocolOnly || b.protocolOnly || a.asset || b.asset) {
    if (!verifiedBoard(a) || !verifiedBoard(b) || a.asset!==b.asset || a.protocolOnly!==b.protocolOnly) {
      issues.push(tr('板号不同或未经本次核验'));
    }
    if (!a.firmware || !b.firmware || !firmwareOnly && a.firmware!==b.firmware) issues.push(tr('固件不同或未记录'));
  }
  return issues;
}
