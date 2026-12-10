const { tr } = require('./localization.cjs');
const { tclRequestContract } = require('./serial-tcl-transactions.cjs');
const { resolveBuiltinTcl, builtinTclPayload } = require('./rs232-builtin-reply-rules.cjs');
const { parseCustomRs232Frame } = require('./rs232-custom-reply-rule.mjs');

const MAX_ROWS = 50;
const fields = (object, keys) => object && [Object.prototype, null].includes(Object.getPrototypeOf(object)) &&
  Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key));
function invalid() {
  throw Object.assign(new Error(tr('读回参数表无效，请核对每行的动作、只读查询和期望值。')), { code: 'TASK_RS232_READBACK' });
}
function expectedValue(format, text) {
  if (typeof text !== 'string' || !text.length || text.length > 768) return null;
  if (format === 'byte') return /^(0|[1-9]\d{0,2})$/.test(text) && +text <= 255 ? text : null;
  if (format === 'ascii') return /^[\x20-\x7e]{1,247}$/.test(text) ? text : null;
  if (format === 'hex' && /^(?:[\da-f]{2}[ \t]*)+$/i.test(text.trim())) {
    const hex = text.replace(/[ \t]/g, '').toUpperCase();
    return hex.length <= 494 ? hex : null;
  }
  return null;
}

function normalizeReadback(step) {
  const { compileQuery, compileTaskCommand } = require('./task-rs232.cjs');
  const value = step.rs232Readback;
  if (!fields(value, ['queryId', 'format', 'rows']) || !compileQuery(value.queryId) || !['byte', 'ascii', 'hex'].includes(value.format) ||
      !Array.isArray(value.rows) || value.rows.length < 1 || value.rows.length > MAX_ROWS) invalid();
  const base = compileTaskCommand(step);
  if (!base?.requiresConfirmation || base.singleOnly || base.rawOnly || base.transition || base.receiveOnly) invalid();
  const rows = Array.from(value.rows, row => {
    if (!fields(row, ['action', 'expected']) || row.action?.id !== step.rs232CommandId) invalid();
    const command = compileTaskCommand({ type: 'rs232Query', rs232CommandId: row.action.id, rs232Command: row.action });
    const expected = expectedValue(value.format, row.expected);
    if (!command?.requiresConfirmation || command.singleOnly || command.rawOnly || command.transition || command.receiveOnly || expected === null) invalid();
    return { action: command.snapshot, expected };
  });
  return { queryId: value.queryId, format: value.format, rows };
}

// IDs also bind the exact row to its main-process lease ticket. The planner rejects collisions with ordinary step IDs.
function pair(step, table, index) {
  const row = table.rows[index];
  if (!Number.isInteger(index) || !row) invalid();
  return [
    { type: 'rs232Query', id: `${step.id}:case:${index + 1}:write`, rs232CommandId: row.action.id, rs232Command: row.action },
    { type: 'rs232Query', id: `${step.id}:case:${index + 1}:read`, rs232CommandId: table.queryId },
  ];
}

function readbackCommands(step) {
  const { compileTaskCommand } = require('./task-rs232.cjs');
  const table = normalizeReadback(step);
  return table.rows.flatMap((row, index) => pair(step, table, index).map(part => ({ ...compileTaskCommand(part), stepId: part.id,
    parentStepId: step.id, caseNumber: index + 1, expected: row.expected, format: table.format, readbackId: table.queryId })));
}

function pendingCheckSteps(steps) {
  return steps.flatMap(step => {
    if (step.rs232Readback == null) return [step];
    // Preflight still reports malformed tables through validateSerialPlan, before any write.
    try {
      const table = normalizeReadback(step);
      return table.rows.flatMap((_, index) => pair(step, table, index));
    } catch { return []; }
  });
}

function payloadValue(query, rx, format) {
  if (!rx?.hex) return null;
  const request = Buffer.from(query.hex, 'hex');
  const payload = request[0] === 0xfe ? parseCustomRs232Frame(rx.hex)?.payload : (() => {
    const rule = resolveBuiltinTcl(query.commandId, tclRequestContract(request), request);
    return rule && builtinTclPayload(rule, Buffer.from(rx.hex, 'hex'));
  })();
  if (!payload) return null;
  const bytes = Buffer.from(payload);
  if (format === 'byte') return bytes.length === 1 ? String(bytes[0]) : null;
  if (format === 'ascii') return bytes.every(b => b >= 32 && b <= 126) ? bytes.toString('ascii') : null;
  return bytes.toString('hex').toUpperCase();
}

async function runReadbackCase(lease, step, index, signal) {
  const { runSerialQuery, compileQuery } = require('./task-rs232.cjs');
  const table = normalizeReadback(step), [writeStep, readStep] = pair(step, table, index), expected = table.rows[index].expected;
  const write = await runSerialQuery(lease, writeStep, signal);
  let read = null, actual = null, status;
  // A written XBH setter may take effect without its reply. A different XBH
  // transaction key can still verify current state; never retransmit the setter.
  // TCL ACKs have no opcode, so a timed-out TCL exchange cannot be bypassed.
  const actionHex = table.rows[index].action.hex, query = compileQuery(table.queryId);
  const independentRead = write.status === 'timeout' && lease.isCurrent() && !signal?.aborted &&
    actionHex.startsWith('FE') && query.hex.startsWith('FE') && actionHex.slice(16, 20) !== query.hex.slice(16, 20);
  if (write.ok || write.status === 'acknowledged' || independentRead) {
    read = await runSerialQuery(lease, readStep, signal, evidence => { actual = payloadValue(query, evidence?.rx, table.format); });
    status = read.status === 'fail' || read.ok && actual !== null && actual !== expected ? 'fail' : read.ok && actual === expected ? 'pass' : 'unverified';
  } else status = write.status === 'fail' ? 'fail' : 'unverified';
  const observation = { index: index + 1, format: table.format, actionHex: table.rows[index].action.hex, actionStatus: write.status,
    readStatus: read?.status || 'not-run', expected, actual, status };
  const summary = tr('第 {0} 行 · 期望 {1} · 实测 {2} · {3}', { 0: index + 1, 1: expected, 2: actual ?? '—', 3: status.toUpperCase() });
  const transactions = [
    ...(write.transactions || []).map(t=>({...t, role:'action', caseIndex:index+1, caseStatus:status})),
    ...(read?.transactions || [require('./task-protocol-review.cjs').capture(query,null,'not-run')])
      .map(t=>({...t, role:'readback', caseIndex:index+1, caseStatus:status, format:table.format,expected,actual})),
  ];
  return { ok: status === 'pass', status, transactions, stopRun: Boolean(write.stopRun || read?.stopRun || status === 'unverified'),
    error: status === 'pass' ? '' : [summary, read?.error || write.error].filter(Boolean).join(' · '),
    output: [summary, write.output, read?.output].filter(Boolean).join('\n'), observation };
}
module.exports = { normalizeReadback, readbackCommands, runReadbackCase, pendingCheckSteps, payloadValue };
