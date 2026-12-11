const { tr } = require('./localization.cjs');
const { redactText } = require('./feedback-policy.cjs');
const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
function safeText(value, max) {
  if (typeof value !== 'string') return '';
  const bounded = value.slice(0, Math.max(max, 12000))
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/g, '[REDACTED]')
    .replace(/^[\s\S]*?-----END [^-\n]*PRIVATE KEY-----/, '[REDACTED]');
  const safe = redactText(bounded).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').slice(0, max);
  return /[\uD800-\uDBFF]$/.test(safe) ? safe.slice(0, -1) : safe;
}

function normalizeTaskOrigin(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = { question: safeText(value.question, 4000), summary: safeText(value.summary, 4000) };
  for (const key of ['caseId', 'turnId', 'casebookId', 'historyId']) if (UUID.test(value[key] || '')) result[key] = value[key];
  if (Number.isInteger(value.findingIndex) && value.findingIndex >= 0 && value.findingIndex < 12) result.findingIndex = value.findingIndex;
  if (value.finding && typeof value.finding === 'object') result.finding = { title: safeText(value.finding.title, 200), detail: safeText(value.finding.detail, 4000) };
  return result.question || result.summary || result.finding ? result : null;
}

function stressEvidence(record, archive) {
  const s = record.stressSummary;
  if (!s) return [];
  const lines = [JSON.stringify({ scope:'all-rounds', totalRounds:s.totalRounds, successRounds:s.successRounds,
    failedRounds:s.failedRounds, cancelledRounds:s.cancelledRounds, successRate:s.successRate, passed:s.passed,
    interrupted:record.interrupted === true, reason:safeText(s.reason,512) })];
  const groups = s.failureGroups?.length ? s.failureGroups : s.failures || [];
  const representative = groups.slice(0,32);
  for (const group of representative) {
    lines.push(JSON.stringify({ targetIndex:group.targetIndex, step:safeText(group.step || group.label,200),
      roundIndex:group.round, lastRound:group.lastRound, occurrences:group.count || 1, error:safeText(group.error,512) }));
  }
  if (groups.length > representative.length || s.ungroupedFailures || (!s.failureGroups && groups.length >= 120)) {
    lines.push('Additional failures omitted from this bounded sample; consult the local run journal.');
  }
  // Only representative failed transactions enter the reviewable handoff. Never attach the journal itself.
  let left = 12;
  for (const group of representative) {
    if (!group.stepId || !Number.isSafeInteger(group.targetIndex) || !left) continue;
    for (const round of new Set([group.round, group.lastRound])) {
      if (!Number.isSafeInteger(round) || !left) continue;
      left--;
      let txs;
      if (archive && group.targetIndex === 0) {
        try { txs = archive.sample(round,group.stepId); } catch { /* Use only the matching retained observation. */ }
      }
      txs ??= (record.protocolReview?.transactions || []).filter(t=>t.round === round && t.targetIndex === group.targetIndex && t.stepId === group.stepId);
      const chosen = txs.find(t=>t.role === 'readback' && t.caseStatus === 'fail') || txs.find(t=>t.status !== 'pass');
      if (!chosen) continue;
      const action = chosen.role === 'readback' && txs.find(t=>t.role === 'action' && t.caseIndex === chosen.caseIndex);
      for (const tx of [action,chosen].filter(Boolean)) {
        const hex = v => typeof v === 'string' && /^(?:[a-f\d]{2})+$/i.test(v) ? v.slice(0,512) : null;
        lines.push(JSON.stringify({roundIndex:round,targetIndex:group.targetIndex,step:safeText(group.step,200),
          commandId:safeText(tx.commandId,64), role:tx.role, caseIndex:tx.caseIndex, status:tx.status, caseStatus:tx.caseStatus,
          expected:safeText(tx.expected,320), actual:safeText(tx.actual,320), TX:hex(tx.tx), ACK:hex(tx.ack), RX:hex(tx.rx),
          truncated:Boolean(tx.truncated || [tx.tx,tx.ack,tx.rx].some(v=>v?.length>512) || tx.expected?.length>320 || tx.actual?.length>320) }));
      }
    }
  }
  return lines;
}

function runEvidence(record, archive) {
  const deviceRuns = Array.isArray(record.deviceRuns) ? record.deviceRuns.slice(0, 32) : [];
  const devices = [...new Set(deviceRuns.map(run => run.deviceId).filter(id => typeof id === 'string' && id))];
  const protocolOnly = record.serialTarget?.serialOnly === true || record.ipTarget?.protocolOnly === true;
  // A protocol-only run has a display label, not a selectable device ID. Older records may lack the target flags.
  const deviceId = !protocolOnly && devices.length === 1 && devices[0].length <= 160 && !/[\s\x00-\x1f\x7f]/u.test(devices[0]) ? devices[0] : '';
  const origin = normalizeTaskOrigin(record.analysisOrigin);
  const sections = [tr('任务运行结果：{0}', { 0: safeText(record.scriptName, 200) }),
    tr('仅包含有界的运行摘要；完整记录请查看原运行产物。'), `Run: ${record.id}`, `Status: ${record.status}`];
  if (origin) sections.push(tr('原分析上下文（不是已验证结论）：'), JSON.stringify(origin));
  if (record.error) sections.push(safeText(record.error, 4000));
  sections.push(...stressEvidence(record, archive));
  let chars = sections.join('\n').length;
  for (const run of deviceRuns) {
    if (chars > 100000) break;
    sections.push(`Device: ${run.deviceId}\nStatus: ${run.status}`);
    const steps = Array.isArray(run.steps) ? run.steps : [];
    const failed = steps.filter(step => step.status === 'failed' || step.error);
    const other = steps.filter(step => step.status !== 'failed' && !step.error);
    const seen = new Set();
    const chosen = record.stressSummary
      ? [...failed.filter(step=>{
        const key = JSON.stringify([step.id,step.error]);
        if (seen.has(key) || seen.size >= 16) return false;
        seen.add(key); return true;
      }), ...other.slice(-2)]
      : [...failed, ...other].slice(0,100);
    for (const step of chosen) {
      if (chars > 100000) break;
      const part = JSON.stringify({ index: step.index, roundIndex:step.roundIndex, type: step.type, label: safeText(step.label, 200), status: step.status,
        error: safeText(step.error, 2000), output: safeText(step.output, 2000), startedAt: step.startedAt, endedAt: step.endedAt });
      chars += part.length; sections.push(part);
    }
  }
  const raw = sections.join('\n');
  const bytes = Buffer.from(raw.slice(0, 200000));
  let end = Math.min(bytes.length, 256 * 1024);
  while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
  return { origin: 'task-run', deviceId, title: safeText(record.scriptName, 200),
    question: origin?.question || tr('请分析这次任务运行中的失败与未验证项，不要把完成步骤视为问题已修复。'),
    text: bytes.subarray(0, end).toString('utf8'), ...(origin ? { originSnapshot: origin } : {}) };
}

module.exports = { normalizeTaskOrigin, runEvidence };
