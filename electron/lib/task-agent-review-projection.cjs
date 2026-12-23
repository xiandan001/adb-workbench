'use strict';
const { createHmac, randomBytes } = require('node:crypto');
const { redactWorkspaceText } = require('./ai-workspace-redaction.cjs');
const { loopIdentity, occurrence } = require('./task-protocol-review.cjs');

// References can be located again in this process; they are not network authorization.
const refKey = randomBytes(32);
const digest = fields => createHmac('sha256', refKey).update(JSON.stringify(fields)).digest('hex').slice(0, 24);
const integer = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
const flag = v => typeof v === 'boolean' ? v : null;
const token = v => typeof v === 'string' && /^[a-z0-9_-]{1,80}$/i.test(v) ? v : null;
const clean = (v, limit = 160) => typeof v === 'string' && v.length ? redactWorkspaceText(v.slice(0, 2048))
  .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, ' ').slice(0, limit) : null;
const wireKeys = ['requestedHex', 'tx', 'ack', 'completion', 'rx', 'observedRx'];
const hex = v => typeof v === 'string' && /^(?:[a-f\d]{2})+$/i.test(v) ? v.slice(0, 2048).toUpperCase() : null;
const scalar = v => (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'string' && /^-?\d{1,12}(?:\.\d{1,6})?$/.test(v) ? String(v) : null;
const recorded = v => typeof v === 'number' ? scalar(v) : clean(v, 744);
function reasonFor(t) {
  if (t.role === 'readback' && t.caseStatus === 'fail' && t.status === 'pass' && t.expected != null && t.actual != null && t.expected !== t.actual) return 'READBACK_VALUE_MISMATCH';
  if (t.status === 'fail') return 'RECORDED_VALIDATION_FAILURE';
  if (t.ack && !t.rx) return 'ACK_WITHOUT_FINAL_DATA';
  if (t.status === 'timeout' || t.status === 'final-timeout') return 'NO_MATCHED_FINAL_BEFORE_TIMEOUT';
  return null;
}
function projectRule(value, frames) {
  if (!value || !token(value.kind)) return null;
  const rule = { kind: value.kind };
  for (const k of ['min', 'max', 'minBytes', 'maxBytes', 'responseOpcode']) if (integer(value[k]) !== null) rule[k] = value[k];
  if (token(value.encoding)) rule.encoding = value.encoding;
  if (frames && value.expectedHex) rule.expectedHex = hex(value.expectedHex);
  if (frames && value.expectedPattern) rule.expectedPattern = clean(value.expectedPattern, 1024);
  return rule;
}

function freezeRunReview(run) {
  const targets = (run.targets || []).map(t => ({targetIndex:integer(t.targetIndex),label:clean(t.label)}));
  const scrub = value => {
    let text = clean(value, 320);
    if (!text) return null;
    for (const t of targets) if (t.label && t.label.length >= 3) text = text.split(t.label).join('[target]');
    return text.replace(/(?:[a-z]:\\|\\\\|\/(?:home|Users|sdcard|storage|data)\/)[^\s]*/gi, '[path]')
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[address]')
      .replace(/\b(?:[0-9a-f]{2}[ :-]){5,}[0-9a-f]{2}\b|\b[0-9a-f]{12,}\b/gi, '[data]');
  };
  const stepRef = id => typeof id === 'string' && id ? 's-' + digest([run.id,id]) : null;
  const archive = run.archive;
  const txKey = (t,index) => archive ? index.toString(16).padStart(8,'0') + digest([run.id,index,t]).slice(0,16) : digest([run.id,index,t]);
  function projectTransaction(t,index) {
    const key = txKey(t,index), base = {
      transactionRef:'t-'+key, evidenceRef:'e-'+key, targetIndex:integer(t.targetIndex), round:integer(t.round), stepId:stepRef(t.stepId),
      ...loopIdentity(t), caseIndex:integer(t.caseIndex), role:token(t.role), medium:token(t.medium), protocol:token(t.protocol),
      commandId:token(t.commandId), title:scrub(t.title), status:token(t.status) || 'unverified',
      caseStatus:token(t.caseStatus), reasonCode:reasonFor(t), legacy:t.legacy === true,
    };
    const values = {format:token(t.format), expected:recorded(t.expected), actual:recorded(t.actual)};
    for (const k of wireKeys) values[k] = hex(t[k]);
    const clipped = wireKeys.some(k => typeof t[k] === 'string' && t[k].length > 2048) ||
      ['expected','actual'].some(k => typeof t[k] === 'string' && t[k].length > 744);
    const missing = ['expected','actual',...wireKeys].filter(k => values[k] === null);
    if (!t.rule) missing.push('rule');
    function context(frames) {
      const result = { ...base, ...values, source:'stored-task-result', rule:projectRule(t.rule,frames), ruleVersion:token(t.ruleVersion),
        transactionStatus:token(t.transactionStatus), writeState:token(t.writeState), elapsedMs:integer(t.elapsedMs),
        mismatchIndex:integer(t.mismatchIndex), actualBytes:integer(t.actualBytes), actualValue:integer(t.actualValue),
        observedRxBytes:integer(t.observedRxBytes), truncated:clipped || t.truncated === true,
        missing, withheld:[] };
      if (!frames) {
        result.title = null; // A custom command title may contain pasted arguments or bytes.
        for (const k of wireKeys) if (result[k] !== null) { result[k] = null; result.withheld.push(k); }
        for (const k of ['expected','actual']) if (result[k] !== null && !(values.format === 'byte' && scalar(result[k]) !== null ||
          !values.format && k === 'actual' && (integer(t.actualValue) !== null || t.rule?.kind === 'payload' && integer(t.actualBytes) !== null) && scalar(result[k]) !== null)) {
          result[k] = null; result.withheld.push(k);
        }
        if (t.rule?.expectedHex || t.rule?.expectedPattern) result.withheld.push('ruleBytes');
        if (!values.format && result.rule?.kind === 'range' && integer(result.rule.min) !== null && integer(result.rule.max) !== null &&
            values.expected === `${result.rule.min}..${result.rule.max}`) {
          result.expected = values.expected;
          result.withheld = result.withheld.filter(k => k !== 'expected');
        }
      }
      return result;
    }
    function excerpt(frames) {
      const result = context(frames);
      // Only observed records are evidence. A planned frame is never listed as an actual TX.
      const records = wireKeys.slice(1).filter(k => values[k] !== null).map(kind=>({
        kind, hex:result[kind], retainedBytes:values[kind].length / 2, withheld:!frames,
      }));
      return {...result,records};
    }
    return {base,context,excerpt};
  }
  const txs = archive ? [] : (run.transactions || []).map(projectTransaction);
  const evidence = new Map(txs.map(t => [t.base.evidenceRef,t]));
  const transactions = new Map(txs.map(t => [t.base.transactionRef,t]));
  function projectFailure(f) {
    const targetIndex = integer(f.targetIndex), round = integer(f.round), stepId = stepRef(f.stepId);
    const matches = stepId && round !== null && targetIndex !== null ? txs.filter(t => t.base.targetIndex === targetIndex &&
      t.base.round === round && t.base.stepId === stepId && occurrence(t.base) === occurrence(f)) : [];
    return {targetIndex,round,stepId,...loopIdentity(f),status:token(f.status) || 'failed', label:scrub(f.label),
      transactionRefs:f.linked ? f.linked.map(t=>'t-'+txKey(t,t.ordinal)) : matches.map(t=>t.base.transactionRef)};
  }
  const failures = archive ? [] : (run.failures || []).map(projectFailure);
  const recordedSummary = run.summary || {}, policy = recordedSummary.policy || {};
  const summary = { passed:flag(recordedSummary.passed), policy:typeof recordedSummary.policy === 'string' ? token(recordedSummary.policy)
      : {failurePolicy:token(policy.failurePolicy),minSuccessRate:Number.isFinite(policy.minSuccessRate) ? policy.minSuccessRate : null},
    successRate:Number.isFinite(recordedSummary.successRate) ? recordedSummary.successRate : null, reason:scrub(recordedSummary.reason) };
  for (const k of ['totalRounds','successRounds','failedRounds','cancelledRounds']) summary[k] = integer(recordedSummary[k]);
  if (Array.isArray(recordedSummary.baseline?.issues)) summary.baseline={
    eligible:flag(recordedSummary.baseline.eligible),
    issues:recordedSummary.baseline.issues.slice(0,16).map(reason=>clean(reason))
  };
  const info = {mode:token(run.mode),status:token(run.status),interrupted:run.interrupted === true, plannedRounds:integer(run.plannedRounds),
    summary, failureCount:archive?.failureCount ?? failures.length, transactionCount:archive?.transactionCount ?? txs.length,
    truncated:archive ? Boolean(run.interrupted) : run.truncated === true};
  function resolve(ref,kind) {
    if (!archive) return (kind === 't' ? transactions : evidence).get(ref);
    if (!/^[et]-[a-f\d]{24}$/.test(ref) || ref[0] !== kind) return null;
    const index = parseInt(ref.slice(2,10),16);
    if (index >= archive.transactionCount) return null;
    const [entry] = archive.page({offset:index,limit:1,txOnly:true}).transactions;
    return entry && ref.slice(2) === txKey(entry,index) ? projectTransaction(entry,index) : null;
  }
  function windowRows(offset,limit,round,txOnly=false) {
    if (archive) {
      const page = archive.page({offset,limit,round,txOnly});
      return { transactions:page.transactions.map(t=>projectTransaction(t,t.ordinal)), failures:page.failures.map(projectFailure),
        failureCount:page.failureCount, transactionCount:page.transactionCount };
    }
    const rows = round ? txs.filter(t=>t.base.round===round) : txs;
    const issues = round ? failures.filter(f=>f.round===round) : failures;
    return {transactions:rows.slice(offset,offset+limit), failures:issues.slice(offset,offset+limit),
      transactionCount:rows.length, failureCount:issues.length};
  }
  function forScopes(scopes) {
    const protocol = scopes.includes('protocol'), frames = protocol && scopes.includes('frames');
    return {runId:run.id, review({offset=0,limit=20,round}={}) {
      const end = offset + limit;
      const page = windowRows(offset,limit,round);
      // Stop reasons and labels may embed free-text parameter values, even for non-protocol failures.
      return {...info, summary:{...summary,reason:frames ? summary.reason : null,reasonWithheld:!frames && !!summary.reason},
        targets:targets.map(({targetIndex})=>({targetIndex})), scopes:[...scopes],
        failures:page.failures.map(f=>({...f, label:frames ? f.label : null,transactionRefs:protocol ? f.transactionRefs : []})),
        transactions:protocol ? page.transactions.map(t=>({...t.base,title:frames ? t.base.title : null})) : [],
        nextOffset:end < Math.max(page.failureCount,protocol ? page.transactionCount : 0) ? end : null };
    }, transaction:ref=>protocol ? resolve(ref,'t')?.context(frames) ?? null : null,
      evidence:ref=>protocol ? resolve(ref,'e')?.excerpt(frames) ?? null : null };
  }
  function previewPage({offset=0,limit=5,round}={}) {
    const page = windowRows(offset,limit,round,true);
    return {run:{...info, targets},transactions:page.transactions.map(t=>t.base),total:page.transactionCount,
      nextOffset:offset+limit < page.transactionCount ? offset+limit : null};
  }
  return {get preview(){ return archive ? previewPage() : {run:{...info, targets},transactions:txs.map(t=>t.base)}; },
    previewPage, forScopes, locate:ref=>resolve(ref,ref?.[0]==='e'?'e':'t')?.excerpt(true) || null};
}
module.exports = { freezeRunReview };
