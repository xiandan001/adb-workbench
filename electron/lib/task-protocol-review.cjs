// Frozen observations for offline review. Never compile a command or re-evaluate a verdict here.
const MAX_TRANSACTIONS = 128, MAX_BYTES = 128 * 1024;
const pending = new WeakMap(), budgets = new WeakMap();
const localRounds = new WeakMap(), MAX_LOOP_BYTES = 2 * 1024 * 1024;
const text = (v, n = 256) => typeof v === 'string' ? v.slice(0, n) : null;
const integer = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
const hex = v => typeof v === 'string' && /^(?:[0-9a-f]{2})+$/i.test(v) ? v.slice(0, 1024).toUpperCase() : null;

function ruleSnapshot(check) {
  if (!check || !['exact','fields','range','payload'].includes(check.kind)) return null;
  const rule = { kind: check.kind };
  for (const k of ['expectedHex','expectedPattern','encoding']) if (typeof check[k] === 'string') rule[k] = text(check[k],1024);
  for (const k of ['min','max','minBytes','maxBytes','responseOpcode']) if (integer(check[k]) !== null) rule[k] = check[k];
  return rule;
}

function capture(command, evidence, status) {
  const row = evidence?.transaction, check = row?.replyCheck, rule = ruleSnapshot(check);
  const wire = key => hex(evidence?.[key]?.hex);
  const received = wire('rx'), ack = wire('ack'), completion = wire('completion');
  // A receipt-only TCL exchange may expose its completion-control record as rxRecord too.
  // Keep the control separately; a rejection/uncorrelated observation is not a final payload.
  const nonFinal = command.rawOnly || ['completed','acknowledged','rejected','transport-error','ambiguous','timeout','session-ended'].includes(row?.status);
  const control = received && (received === ack || received === completion);
  const rx = nonFinal || control ? null : received;
  const expected = rule?.expectedHex ?? rule?.expectedPattern ??
    (rule?.kind === 'range' ? `${rule.min}..${rule.max}` : rule?.kind === 'payload' ? `${rule.minBytes}..${rule.maxBytes} bytes (${rule.encoding})` : null);
  const actual = !rx ? null : integer(check?.actualValue) !== null ? String(check.actualValue)
    : rule?.kind === 'payload' && integer(check.actualBytes) !== null ? String(check.actualBytes) : rx;
  const protocol = row?.protocol === 'tcl' || command.hex?.startsWith('AA') ? 'tcl' :
    command.hex?.startsWith('FE') ? 'xbhcmd' : null;
  return { commandId:text(command.commandId,64), title:text(command.title), status:text(status,32), protocol,
    requestedHex: hex(command.hex), tx:wire('tx'), ack, completion, rx,
    observedRx:nonFinal && !control ? received : null, expected, actual, format:null, rule,
    actualValue: integer(check?.actualValue), actualBytes: integer(check?.actualBytes),
    writeState:text(row?.writeState,32), transactionStatus:text(row?.status,32), observedRxBytes:integer(row?.observedRxBytes),
    mismatchIndex:integer(check?.mismatchIndex), elapsedMs:integer(row?.elapsedMs),
    truncated: [command.hex,...['tx','ack','completion','rx'].map(k=>evidence?.[k]?.hex)].some(v=>typeof v === 'string' && v.length > 1024)
      || check?.actualHexTruncated === true || (check?.expectedPattern?.length || 0) > 1024 };
}

function plan(script, targetCount) {
  const perTarget = script?.mode !== 'stress' ? 1 : script.loop?.count > 0 ? script.loop.count : script.loop?.durationMs > 0 ? null : 1;
  return { version:1, plannedRounds: perTarget === null ? null : perTarget * targetCount,
    policy:script?.mode === 'stress' ? { failurePolicy: script.acceptance?.failurePolicy === 'min-rate' ? 'min-rate' : 'strict',
      minSuccessRate: Number.isFinite(script.acceptance?.minSuccessRate) ? script.acceptance.minSuccessRate : 100 } : null,
    transactions:[], truncated:false };
}

function append(review, entry) {
  const size = Buffer.byteLength(JSON.stringify(entry));
  const retained = review.transactions;
  let budget = budgets.get(review);
  if (!budget) {
    budget = { total:retained.reduce((n, r)=>n + Buffer.byteLength(JSON.stringify(r)), 0) };
    budgets.set(review,budget);
  }
  while (retained.length >= MAX_TRANSACTIONS || budget.total + size > MAX_BYTES) {
    review.truncated = true;
    const i = retained.findIndex(r => r.status === 'pass' && (!r.caseStatus || r.caseStatus === 'pass'));
    if (i < 0) return;
    budget.total -= Buffer.byteLength(JSON.stringify(retained[i])); retained.splice(i,1);
  }
  budget.total += size;
  retained.push(entry);
}

// Keep command parameters and custom loop names out of the identity. One step
// ID has one fixed ancestry; the round path and attempt identify its occurrence.
function loopIdentity(value) {
  const rounds = value?.loopRounds || (Array.isArray(value?.loopPath) && value.loopPath.map(part=>part?.round));
  if (!Array.isArray(rounds) || !rounds.length) return {};
  const { MAX_DEPTH, MAX_ROUNDS, MAX_RETRIES } = require('./task-loop-model.mjs');
  if (rounds.length > MAX_DEPTH || !rounds.every(n=>integer(n) && n <= MAX_ROUNDS) ||
      !integer(value.attempt) || value.attempt > MAX_RETRIES + 1) return {};
  return { loopRounds:[...rounds], attempt:value.attempt };
}

function occurrence(value) {
  const {loopRounds,attempt}=loopIdentity(value);
  return loopRounds ? loopRounds.join('.') + ':' + attempt : '';
}

function copyTransaction(t) {
  if (!t || !['rs232','ip-control'].includes(t.medium) || !['command','readback','action'].includes(t.role) ||
      integer(t.targetIndex) === null || !Number.isSafeInteger(t.round) || t.round < 1 || typeof t.stepId !== 'string') return null;
  const out = { targetIndex:t.targetIndex, round:t.round, stepId:text(t.stepId), ...loopIdentity(t), caseIndex:integer(t.caseIndex),
    role:t.role, medium:t.medium, protocol:['tcl','xbhcmd'].includes(t.protocol) ? t.protocol : null,
    commandId:text(t.commandId,64), title:text(t.title), status:text(t.status,32), caseStatus:text(t.caseStatus,32),
    expected:text(t.expected,1024), actual:text(t.actual,1024), format:text(t.format,32), rule:ruleSnapshot(t.rule),
    actualValue:integer(t.actualValue), actualBytes:integer(t.actualBytes), writeState:text(t.writeState,32),
    transactionStatus:text(t.transactionStatus,32), observedRxBytes:integer(t.observedRxBytes), mismatchIndex:integer(t.mismatchIndex),
    elapsedMs:integer(t.elapsedMs), truncated:t.truncated === true };
  for (const k of ['requestedHex','tx','ack','completion','rx','observedRx']) out[k]=hex(t[k]);
  return out;
}

function savedReview(value, targetCount) {
  if (!value || value.version !== 1 || !Array.isArray(value.transactions)) return null;
  const rawPolicy = value.policy;
  const result = { version:1, plannedRounds:integer(value.plannedRounds),
    policy:rawPolicy ? {failurePolicy:text(rawPolicy.failurePolicy,32),minSuccessRate:Number.isFinite(rawPolicy.minSuccessRate) ? rawPolicy.minSuccessRate : null} : null,
    transactions:[], truncated:value.truncated === true || value.transactions.length > MAX_TRANSACTIONS };
  for (const tx of value.transactions.slice(0,MAX_TRANSACTIONS)) {
    const row = copyTransaction(tx);
    if (row && row.targetIndex < targetCount) append(result,row); else result.truncated = true;
  }
  return result;
}

function retain(task, run, step, result) {
  if (!Array.isArray(result?.transactions) || !result.transactions.length) return;
  const review = task.protocolReview ||= plan(task.script, task.deviceRuns.length);
  const targetIndex = task.deviceRuns.indexOf(run);
  if (targetIndex < 0) return;
  const position = loopIdentity(step);
  const rows = result.transactions.map(tx => ({ ...tx, targetIndex, round:step.roundIndex || 1, stepId:step.id, ...position,
    caseIndex:tx.caseIndex ?? null, role:tx.role || 'command', medium: step.type === 'ipControlQuery' ? 'ip-control' : 'rs232' }));
  // Loop runs recycle their step preview. Keep each attempt separately up to
  // a shared byte budget, not one full readback table per retained iteration.
  if (step.roundIndex && step.attempt) {
    let batch = localRounds.get(run);
    if (batch?.round !== step.roundIndex) {
      batch = { round:step.roundIndex, rows:[], bytes:0, truncated:false };
      localRounds.set(run,batch);
    }
    for (const row of rows) {
      if (batch.truncated) break;
      const copied = copyTransaction(row);
      if (copied) batch.bytes += Buffer.byteLength(JSON.stringify(copied)) + 1;
      if (!copied || batch.bytes > MAX_LOOP_BYTES) batch.truncated = true;
      else batch.rows.push(copied);
    }
  } else if (step.roundIndex) pending.set(step, rows);
  for (const row of rows) append(review, row);
}

function takeRound(steps, run, round) {
  const batch = localRounds.get(run);
  if (batch && batch.round === round?.index) {
    localRounds.delete(run);
    if (batch.truncated) round.transactionTruncation = true;
    return batch.rows;
  }
  return steps.flatMap(step => {
    const rows = pending.get(step);
    pending.delete(step);
    return rows ? rows.map(copyTransaction).filter(Boolean) : [];
  });
}

function reviewRecord(record) {
  if (!record || !['success','failed','cancelled'].includes(record.status)) return null;
  const runs = Array.isArray(record.deviceRuns) ? record.deviceRuns : [];
  const targets = runs.map((r,targetIndex)=>({ targetIndex,label:text(r.originalDeviceId || r.deviceId,300) }));
  const indexFor = f => {
    if (integer(f.targetIndex) !== null && f.targetIndex < runs.length) return f.targetIndex;
    const indices = runs.flatMap((r,i) => [r.deviceId,r.originalDeviceId,...(r.previousDeviceIds || [])].includes(f.deviceId) ? [i] : []);
    return indices.length === 1 ? indices[0] : null;
  };
  const frozen = savedReview(record.protocolReview, targets.length), s = record.stressSummary || {};
  const copied = frozen || { transactions:[], truncated:true };
  const transactions = copied.transactions;
  const failures = [], seen = new Set();
  let failuresLimited = false;
  function add(targetIndex,round,stepId,label,status,reason,step) {
    const key = JSON.stringify([targetIndex,round,stepId,label,occurrence(step)]);
    if (seen.has(key)) return;
    if (failures.length >= 512) { failuresLimited = true; return; }
    seen.add(key); failures.push({targetIndex,round,stepId,label,status,reason,...loopIdentity(step)});
  }
  for (const [index,run] of runs.entries()) {
    for (const step of (run.steps || [])) {
      const round = integer(step.roundIndex) ?? (record.mode === 'stress' ? null : 1);
      if (['failed','cancelled'].includes(step.status)) {
        add(index,round,text(step.id),text(step.label),step.status,text(step.error,512),step);
      }
      if (!frozen && transactions.length < MAX_TRANSACTIONS && ['ipControlQuery','rs232Query'].includes(step.type)) {
        for (const obs of legacyObservations(step,index,round)) append(copied,obs);
      }
    }
    for (const round of (run.stressRounds || [])) {
      if (round.status === 'cancelled' && !failures.some(f=>f.targetIndex === index && f.round === round.index)) {
        add(index,integer(round.index),null,null,'cancelled',null);
      }
    }
  }
  for (const f of (Array.isArray(s.failures) ? s.failures : [])) {
    const target = indexFor(f), round = integer(f.round), label = text(f.step);
    if (!f.stepId && failures.some(v=>v.targetIndex === target && v.round === round && v.label === label && v.reason === text(f.error,512))) continue;
    add(target,round,text(f.stepId),label,'failed',text(f.error,512),f);
  }
  return { id:record.id, title:text(record.scriptName), mode:record.mode, status:record.status, interrupted:record.interrupted === true, plannedRounds:integer(frozen?.plannedRounds),
    targets, summary:{ totalRounds:integer(s.totalRounds), successRounds:integer(s.successRounds), failedRounds:integer(s.failedRounds),
      ...(record.mode==='stress' && {baseline:require('./task-run-comparison.mjs').baselineAudit(record,require('./localization.cjs').tr)}),
      cancelledRounds:integer(s.cancelledRounds), passed:typeof s.passed === 'boolean' ? s.passed : null,
      successRate:Number.isFinite(s.successRate) ? s.successRate : null, reason:text(s.reason || record.error,512),
      policy:frozen?.policy ?? null },
    failures, transactions, truncated:record.interrupted === true || copied.truncated || failuresLimited || (s.failures?.length || 0) >= 120 };
}

// Legacy traces were local display text. Read only strict wire lines written by a protocol step.
// Do not associate flattened multi-case output with a case or consult today's catalog.
function legacyObservations(step,targetIndex,round) {
  const medium = step.type === 'ipControlQuery' ? 'ip-control' : 'rs232';
  const base = {targetIndex,round,stepId:step.id,medium,legacy:true};
  if (Array.isArray(step.rs232Cases)) return step.rs232Cases.slice(0,50).map(c => ({
    ...base, ...capture({},null,text(c.readStatus,32)), role:'readback', caseIndex:integer(c.index), format:text(c.format),
    expected:text(c.expected,768), actual:text(c.actual,768), caseStatus:text(c.status,32) }));
  const lines = (text(step.output,12000) || '').split(/\r?\n/);
  if (step.output?.length > 12000) lines.pop(); // A clipped HEX string is not a complete frame.
  const match = lines[0]?.match(/^(?:lango-\d{3}|tcl-\d{3}|custom-[a-f0-9-]{36})$/);
  const evidence = {};
  for (const field of ['tx','rx','ack','completion']) {
    const rows = lines.filter(l=>l.startsWith(field.toUpperCase()+': '));
    if (rows.length === 1 && /^(?:[A-F\d]{2})+$/.test(rows[0].split(': ')[1])) evidence[field] = {hex:rows[0].split(': ')[1]};
  }
  return [{...base,...capture({commandId:match?.[0],rawOnly:!['pass','fail'].includes(step.rs232Outcome)},evidence,step.rs232Outcome || 'unverified'),
    caseIndex:null,role:'command',rule:null}];
}

module.exports = { capture, plan, retain, takeRound, append, copyTransaction, savedReview, reviewRecord, loopIdentity, occurrence };
