const { tr } = require('./localization.cjs');
const { validateSnapshot } = require('./task-rerun.cjs');
const { createRunComparisonIdentity } = require('./task-run-manifest.cjs');
const { copyTransaction, loopIdentity, occurrence } = require('./task-protocol-review.cjs');
const { runEvidence } = require('./task-run-provenance.cjs');

const protocol = step => ['rs232Query', 'ipControlQuery'].includes(step.type);
const positive = n => Number.isSafeInteger(n) && n > 0;
const invalid = () => new Error(tr('未找到这一轮的完整记录，请核对轮次或重新打开运行结果。'));
const categories = ['timeout', 'mismatch', 'unverified', 'cancelled', 'other'];
const text = (s, n = 256) => typeof s === 'string' ? s.slice(0, n) : '';
const failed = s => s.status === 'failed' || s.status === 'cancelled';
const key = row => row.originalDeviceId || row.deviceId;

function selectTransactions(record, row) {
  return (row.transactions || record.protocolReview?.transactions || [])
    .filter(tx => tx.round === row.index && tx.targetIndex === row.targetIndex)
    .map(copyTransaction).filter(Boolean);
}

function retained(record, round) {
  return record.deviceRuns.flatMap((run, targetIndex) => {
    const stress = record.mode === 'stress';
    const rounds = new Map();
    if (stress) for (const row of run.stressRounds || []) {
      if (!round || row.index === round) rounds.set(row.index, { ...row, steps: [...row.steps] });
    }
    for (const step of run.steps || []) {
      const index = stress ? step.roundIndex : 1;
      if (!positive(index) || round && index !== round) continue;
      if (!rounds.has(index)) rounds.set(index, { index, status: stress ? null : run.status, steps: [] });
      const row = rounds.get(index);
      const at = row.steps.findIndex(s => s.id === step.id && occurrence(s) === occurrence(step));
      if (at < 0) row.steps.push(step);
      else row.steps[at] = step;
    }
    return [...rounds.values()].map(row => ({ ...row, targetIndex, deviceId:key(run) }));
  });
}

function classify(step, transactions = []) {
  if (step.status === 'cancelled') return 'cancelled';
  if (transactions.some(tx => tx.status === 'timeout' || tx.transactionStatus === 'timeout') || /timeout|timed out|超时/i.test(step.error)) return 'timeout';
  if (step.rs232Cases?.some(c => c.status === 'fail') || transactions.some(tx => tx.status === 'fail' || tx.caseStatus === 'fail')) return 'mismatch';
  if (['acknowledged','unverified'].includes(step.rs232Outcome) || transactions.some(tx => ['acknowledged','unverified'].includes(tx.status))) return 'unverified';
  return 'other';
}

function rowFailures(record, row, query, category) {
  const transactions = selectTransactions(record, row);
  const result = [];
  for (const [i, step] of row.steps.entries()) {
    if (!failed(step)) continue;
    const txs = transactions.filter(t => t.stepId === step.id && occurrence(t) === occurrence(step));
    const type = classify(step, txs);
    if (category && category !== type) continue;
    if (query && ![step.id,step.label,...txs.flatMap(t => [t.commandId,t.title])].some(value => text(value,1024).toLowerCase().includes(query))
      && !txs.some(t => t.tx?.toLowerCase().includes(query.replace(/\s/g,'')))) continue;
    const order = record.scriptSteps?.findIndex(s => s.id === step.id) ?? -1;
    result.push({ round:row.index, targetIndex:row.targetIndex, stepId:step.id, order:order < 0 ? i : order, category:type });
  }
  if (!query && !result.length && !row.steps.some(failed) && (row.warnings?.some(w => w.fail) || failed(row))) {
    const type = row.status === 'cancelled' ? 'cancelled' : 'other';
    if (!category || category === type) result.push({ round:row.index,targetIndex:row.targetIndex,stepId:'',order:-1,category:type });
  }
  return result;
}

function compare(a, b) {
  return a.round - b.round || a.targetIndex - b.targetIndex || a.order - b.order;
}

// Scan the journal as a stream, retaining only a cursor and its nearest match.
// Direct jumps and the initial summary anchor only read one round.
async function navigate(record, archive, input = {}) {
  const { round, direction = 'first', category = '', cursor } = input;
  const query = text(input.query,128).trim().toLowerCase();
  if (round != null && !positive(round) || category && !categories.includes(category) ||
      !['first','previous','next','jump'].includes(direction) || direction === 'jump' && !positive(round) ||
      ['previous','next'].includes(direction) && (!positive(cursor?.round) || !Number.isSafeInteger(cursor.targetIndex) || !Number.isSafeInteger(cursor.order))) throw invalid();
  let hit = null;
  const consider = row => {
    for (const match of rowFailures(record, row, query, category)) {
      if (direction === 'previous' && compare(match,cursor) >= 0 || direction === 'next' && compare(match,cursor) <= 0) continue;
      if (!hit || (direction === 'previous' ? compare(match,hit) > 0 : compare(match,hit) < 0)) hit = match;
    }
  };
  let rows;
  if (direction === 'jump') {
    rows = await archive.round(round);
    rows.forEach(consider);
  } else {
    for await (const row of archive.failures(direction === 'first' ? 1 : cursor.round,direction === 'previous')) {
      consider(row);
      if (hit && archive.indexed) break;
    }
    if (!hit) return { empty:true };
    rows = await archive.round(hit.round);
  }
  if (!rows.length || hit && !rows.some(row => row.targetIndex === hit.targetIndex && rowFailures(record,row,query,category)
    .some(match => match.stepId === hit.stepId && match.order === hit.order))) throw invalid();
  return { round:rows[0].index, hit, rows:rows.map(row => ({
    targetIndex:row.targetIndex, status:row.status, steps:row.steps,
    warnings:row.warnings?.filter(w => w.fail), transactions:selectTransactions(record,row),
  })) };
}

function archiveFor(root, record, checkpoint) {
  if (!record || !Array.isArray(record.deviceRuns) || !['success','failed','cancelled'].includes(record.status)) throw invalid();
  const index = record.mode === 'stress' && checkpoint.openReview?.(root,record);
  return {
    indexed:Boolean(index),
    async *failures(start = 1, reverse = false) {
      if (index) {
        while (start > 0 && start <= index.rounds) {
          const batch = index.failureRows(start,reverse);
          if (!batch.length) break;
          yield* batch;
          start = batch.at(-1).index + (reverse ? -1 : 1);
          await new Promise(resolve => setImmediate(resolve));
        }
        return;
      }
      let found = false;
      if (record.mode === 'stress') for await (const row of checkpoint.readRows(root,record)) {
        found = true;
        yield row;
      }
      if (!found) yield* retained(record);
    },
    async round(index) {
      if (!positive(index)) throw invalid();
      const rows = record.mode === 'stress' ? await checkpoint.readRound(root,record,index) : [];
      return rows.length ? rows : retained(record,index);
    },
  };
}

async function roundEvidence(record, archive, ref) {
  if (!/^[1-9]\d*$/.test(ref.round) || !/^(0|[1-9]\d*)$/.test(ref.targetIndex)) throw invalid();
  const targetIndex = Number(ref.targetIndex), round = Number(ref.round);
  const run = record.deviceRuns[targetIndex];
  if (!run || !positive(round)) throw invalid();
  const row = (await archive.round(round)).find(item => item.targetIndex === targetIndex);
  if (!row) throw invalid();
  const selected = { id:record.id, status:row.status || 'unknown', serialTarget:record.serialTarget, ipTarget:record.ipTarget,
    scriptName:record.scriptName, deviceRuns:[{ deviceId:key(run), status:row.status, steps:row.steps.map(s => ({ ...s, roundIndex:round })) }] };
  const evidence = runEvidence(selected);
  evidence.title = tr('第 {0} 轮', {0:round}) + ' · ' + text(record.scriptName,150);
  const txs = selectTransactions(record,row);
  const lines = ['Round: ' + round, ...(row.warnings || []).filter(w => w.fail).map(w => text(w.detail || w.label,512))];
  for (const tx of txs.sort((a,b) => Number(a.status === 'pass') - Number(b.status === 'pass'))) {
    const { stepId, commandId, role, caseIndex, caseStatus, status, expected, actual, tx:TX, ack:ACK, rx:RX, truncated } = tx;
    lines.push(JSON.stringify({ stepId, ...loopIdentity(tx), commandId, role, caseIndex, caseStatus, status, expected, actual, TX, ACK, RX, truncated }));
  }
  const content = [...lines,evidence.text].join('\n');
  evidence.text = content.slice(0, 64000);
  evidence.truncated = content.length > 64000 || !!row.preview || !!row.transactionTruncation || txs.some(tx => tx.truncated);
  return evidence;
}

async function protocolDraft(record, archive, { scope, round, targetIndex, stepId }) {
  if (!record.rerunSnapshot?.script) throw new Error(tr('此运行没有可靠的原脚本快照，不能自动复跑；请在任务编辑器重新核对。'));
  const { script,runOptions } = validateSnapshot(record.rerunSnapshot);
  const identity = createRunComparisonIdentity(script,runOptions);
  if (!['failed','from','full'].includes(scope) || !script.steps.some(protocol) ||
      identity.scriptHash !== record.scriptHash || record.stressPolicyHash && identity.stressPolicyHash !== record.stressPolicyHash ||
      new Set(script.steps.map(s => s.id)).size !== script.steps.length) throw invalid();
  const failedRows = new Map();
  if (scope === 'failed') {
    for await (const row of archive.failures()) for (const step of row.steps) {
      if (step.status !== 'failed') continue;
      const source = script.steps.find(s => s.id === step.id);
      if (!source || !protocol(source)) continue;
      if (!source.rs232Readback) failedRows.set(step.id,null);
      else for (const c of step.rs232Cases || []) {
        if (c.status !== 'fail') continue;
        const original = source.rs232Readback.rows[c.index - 1];
        if (!positive(c.index) || !original || original.expected !== c.expected || source.rs232Readback.format !== c.format) throw invalid();
        if (!failedRows.has(step.id)) failedRows.set(step.id,new Set());
        failedRows.get(step.id).add(c.index);
      }
    }
    script.steps = script.steps.filter(s => failedRows.has(s.id));
    for (const step of script.steps) if (step.rs232Readback) {
      const table = step.rs232Readback;
      table.rows = table.rows.filter((_,i) => failedRows.get(step.id).has(i+1));
      step.rs232Command = table.rows[0].action;
    }
    if (!script.steps.length) throw new Error(tr('没有可确认失败的协议命令或参数行。'));
  } else if (scope === 'from') {
    const index = script.steps.findIndex(s => s.id === stepId);
    const rows = await archive.round(round);
    if (index < 0 || !rows.some(r => r.targetIndex === targetIndex && r.steps.some(s => s.id === stepId && s.status === 'failed'))) throw invalid();
    script.steps = script.steps.slice(index);
  }
  if (scope !== 'full') {
    // A partial diagnosis must not silently replay entire nested loops.
    for (const step of script.steps) delete step.loops;
    script.mode = 'replay';
    script.loop = { count:1,durationMs:0,intervalMs:0,continueOnError:false };
  }
  script.continueOnError = runOptions.continueOnError;
  script.name = tr('复测 · {0}', { 0:text(script.name,72) });
  return script;
}

module.exports = { archiveFor, navigate, protocolDraft, roundEvidence, classify };
