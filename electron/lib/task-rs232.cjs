const { setTimeout: wait } = require('node:timers/promises');
const { tr } = require('./localization.cjs');
const allowedIds = require('./task-rs232-queries.json');
const policy = require('./task-rs232-policy.json');
const singleEntries = require('./task-rs232-single.json');
const { validateSingleFrame } = require('./task-rs232-single.cjs');
const xbh = require('./rs232-protocol-catalog.json').commands;
const tcl = require('./rs232-protocol-tcl.json').commands;
const xbhCoverage = require('./rs232-xbh-reply-rules.json');
const tclCoverage = require('./rs232-tcl-reply-rules.json');
const { rs232ReplyTemplateIdentity, parseCustomRs232Frame, parseCustomTclShortFrame } = require('./rs232-custom-reply-rule.mjs');
const { resolveRs232ReplyCheck, resolveCustomRs232ReplyCheck } = require('./rs232-reply-check.cjs');
const { tclRequestContract } = require('./serial-tcl-transactions.cjs');
const { resolveBuiltinXbh, resolveBuiltinTcl } = require('./rs232-builtin-reply-rules.cjs');
const { serialTimeoutKind } = require('./serial-response-observation.mjs');
const protocolReview = require('./task-protocol-review.cjs');
const { stressPlan, protocolAttempts } = require('./task-stress-loop.cjs');

const COMMANDS = new Map([...xbh, ...tcl].map(item => [item.id, item]));
const CUSTOM_ID = /^custom-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_REVIEWED_WIRE_CHARS = 32768;
const MAX_REPORT_WAIT_MS = 25000;
const ACTIVE_STATES = new Set(['writing', 'waiting', 'accepted', 'reply-before-write']);

function taskSerialError(code, message) { return Object.assign(new Error(message), { code }); }

function compileQuery(commandId) {
  const item = allowedIds.includes(commandId) && policy[commandId] === 'read' && COMMANDS.get(commandId);
  if (!item || item.referenceOnly || item.needsReview || item.hazardous) return null;
  // Main software version is the only allowed parameterized read. No task input can alter its bytes.
  const template = commandId === 'tcl-015' ? item.template.replace('{XX}', '00') : item.template;
  const identity = rs232ReplyTemplateIdentity(template);
  if (!identity?.hex) return null;
  const buffer = Buffer.from(identity.hex, 'hex');
  const contract = identity.protocol === 'tcl'
    ? resolveBuiltinTcl(commandId, tclRequestContract(buffer), buffer)
    : identity.group === 2 && resolveRs232ReplyCheck(commandId, buffer);
  return contract ? { commandId, hex: identity.hex, title: item.name } : null;
}

function octet(token) {
  return /^[0-9a-f]{2}$/i.test(token) ? Number.parseInt(token, 16) : null;
}

const blockedXbh = new Set(xbh.filter(item => policy[item.id] === 'manual').map(item => item.template.split(/\s+/).slice(8, 10).join('').toUpperCase()));
const tclIdentity = tcl.map(item => {
  const tokens = item.template.split(/\s+/);
  const offset = tokens[1] === 'FE' ? 4 : 2;
  return { id: item.id, opcode: octet(tokens[offset]), subcommand: octet(tokens[offset + 1]) };
});
const blockedTcl = tclIdentity.filter(item => policy[item.id] === 'manual' && item.opcode !== null).map(item => ({
  opcode: item.opcode,
  // TCL multiplexes commands such as 9F on the first payload byte.
  subcommand: tclIdentity.filter(candidate => candidate.opcode === item.opcode).length > 1 ? item.subcommand : null,
}));

function taskRequestFrame(hex) {
  if (hex.startsWith('FE')) return parseCustomRs232Frame(hex);
  return hex.startsWith('AA') ? parseCustomTclShortFrame(hex) : null;
}

function blockedIdentity(frame) {
  if (frame.protocol !== 'tcl') return blockedXbh.has(frame.hex.slice(16, 20));
  return blockedTcl.some(item => item.opcode === frame.opcode && (item.subcommand === null || frame.payload[0] === item.subcommand));
}

function containsRestrictedNestedRequest(hex) {
  // A custom or reviewed payload must not smuggle a second, restricted request recognizable by another parser.
  for (let offset = 2; offset + 10 <= hex.length; offset += 2) {
    const header = hex.slice(offset, offset + 2);
    if (header !== 'FE' && header !== 'AA') continue;
    const size = Number.parseInt(hex.slice(offset + 2, offset + 4), 16) + (header === 'FE' ? 3 : 0);
    const end = offset + 2 * size;
    if (size < (header === 'FE' ? 11 : 5) || end > hex.length) continue;
    const nested = taskRequestFrame(hex.slice(offset, end));
    if (nested && blockedIdentity(nested)) return true;
  }
  return false;
}

function customBlocked(hex) {
  const frame = taskRequestFrame(hex);
  return !frame || blockedIdentity(frame) || containsRestrictedNestedRequest(hex);
}

function normalizeTaskRs232Snapshot(value) {
  if (!value || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return null;
  const fields = Object.getOwnPropertyDescriptors(value);
  if (!Object.hasOwn(fields, 'id') || !Object.hasOwn(fields, 'hex')) return null;
  const id = fields.id.value, source = fields.hex.value;
  if (typeof id !== 'string' || id.length > 43 || typeof source !== 'string') return null;
  const single = policy[id] === 'manual' && Object.hasOwn(singleEntries, id) ? singleEntries[id] : null;
  const custom = CUSTOM_ID.test(id);
  const reviewed = single?.kind === 'review';
  const permitted = custom ? ['id', 'hex', 'name', 'replyCheck'] : reviewed ? ['id', 'hex', 'reviewed'] : ['id', 'hex'];
  if (Reflect.ownKeys(fields).length !== permitted.length || permitted.some(key => !fields[key]?.enumerable || !Object.hasOwn(fields[key], 'value'))) return null;
  if (single?.kind === 'receive') return source === '' ? { id, hex: '' } : null;
  if (reviewed && fields.reviewed.value !== true) return null;
  if (source.length > (reviewed ? 49152 : 1024) || !/^(?:\s*[0-9a-f]{2})+\s*$/i.test(source)) return null;
  const hex = source.replace(/\s/g, '').toUpperCase();
  if (hex.length > (reviewed ? MAX_REVIEWED_WIRE_CHARS : 516)) return null;
  if (single) return validateSingleFrame(id, hex, { reviewed }) && !containsRestrictedNestedRequest(hex)
    ? { id, hex, ...(reviewed ? { reviewed: true } : {}) } : null;
  if (!custom) return COMMANDS.has(id) ? { id, hex } : null;
  if (customBlocked(hex)) return null;
  const result = resolveCustomRs232ReplyCheck({ commandId: id, commandName: fields.name.value, rule: fields.replyCheck.value }, Buffer.from(hex, 'hex'));
  return result ? { id, hex, name: result.commandName, replyCheck: result.check } : null;
}

function compileTaskCommand(input) {
  const step = typeof input === 'string' ? { type: 'rs232Query', rs232CommandId: input } : input;
  if (step?.type !== 'rs232Query') return null;
  if (!Object.hasOwn(step, 'rs232Command')) {
    const legacy = compileQuery(step.rs232CommandId);
    return legacy && { ...legacy, requiresConfirmation: false, finalCheck: true };
  }
  const snapshot = normalizeTaskRs232Snapshot(step.rs232Command);
  if (!snapshot || snapshot.id !== step.rs232CommandId) return null;
  const { id: commandId, hex } = snapshot;
  if (CUSTOM_ID.test(commandId)) {
    return { commandId, hex, title: snapshot.name, requiresConfirmation: true, finalCheck: true, snapshot,
      customReplyCheck: { commandId, commandName: snapshot.name, rule: snapshot.replyCheck } };
  }
  const item = COMMANDS.get(commandId), effect = policy[commandId];
  const single = effect === 'manual' && Object.hasOwn(singleEntries, commandId) ? singleEntries[commandId] : null;
  if (!item || (!single && (item.hazardous || item.needsReview || item.referenceOnly || !['read', 'write'].includes(effect)))) return null;
  const manualScope = single ? { singleOnly: single.repeatable !== true, transition: Boolean(single.transition) } : {};
  if (single?.kind === 'receive') {
    const timeout = Number.isFinite(step.timeoutMs) ? Math.max(1000, Math.min(MAX_REPORT_WAIT_MS, Math.floor(step.timeoutMs))) : 5000;
    return { commandId, hex, title: item.name, requiresConfirmation: false, finalCheck: true, receiveOnly: true, timeoutMs: timeout, snapshot, ...manualScope };
  }
  if (single?.kind === 'raw' || single?.kind === 'review') {
    return { commandId, hex, title: item.name, requiresConfirmation: true, finalCheck: false, rawOnly: true, snapshot, ...manualScope };
  }
  const isTcl = commandId.startsWith('tcl-'), coverage = (isTcl ? tclCoverage : xbhCoverage)[commandId]?.status;
  const bytes = Buffer.from(hex, 'hex');
  const contract = isTcl ? tclRequestContract(bytes) : null;
  const finalCheck = coverage === 'automatic' && Boolean(isTcl ? resolveBuiltinTcl(commandId, contract, bytes) :
    resolveRs232ReplyCheck(commandId, bytes) || resolveBuiltinXbh(commandId, bytes));
  if (!finalCheck && !(coverage === 'ack-only' && contract?.commandId === commandId)) return null;
  return { commandId, hex, title: item.name, requiresConfirmation: Boolean(single) || effect === 'write', finalCheck, snapshot, ...manualScope };
}

function serialPlan(script) {
  const steps = Array.isArray(script?.steps) ? script.steps : [];
  const queries = steps.filter(step => step?.type === 'rs232Query');
  const serialOnly = queries.length > 0 && steps.every(step => step?.type === 'rs232Query' || step?.type === 'delay');
  return { active: Boolean(queries.length), serialOnly, queries };
}

function validateSerialPlan(script) {
  const plan = serialPlan(script);
  if (!plan.active) return { ...plan, commands: [] };
  require('./task-loop-model.mjs').validateStepLoops(script.steps);
  const ids = plan.queries.map(step => step.id);
  if (ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) {
    throw taskSerialError('TASK_RS232_STEP_IDS', tr('RS232 步骤标识重复，请删除重复步骤后重新添加。'));
  }
  const commands = plan.queries.flatMap(step => {
    if (step.rs232Readback == null) return [{ ...compileTaskCommand(step), stepId: step.id }];
    try { return require('./task-rs232-readback.cjs').readbackCommands(step); }
    catch (error) { throw Object.assign(error, { stepIndex: script.steps.indexOf(step) }); }
  });
  if (new Set(commands.map(command => command.stepId)).size !== commands.length) throw taskSerialError('TASK_RS232_STEP_IDS', tr('RS232 步骤标识重复，请删除重复步骤后重新添加。'));
  const indexById = new Map(script.steps.map((step, index) => [step.id, index]));
  const sourceIndex = command => indexById.get(command.parentStepId || command.stepId);
  const invalid = commands.findIndex(command => !command.commandId);
  if (invalid >= 0) {
    throw Object.assign(taskSerialError('TASK_RS232_QUERY', tr('这条 RS232 命令不可用于自动任务，请重新选择并核对参数或回包规则。')),
      { stepIndex: sourceIndex(commands[invalid]) });
  }
  const schedule = stressPlan(script);
  if (!schedule) throw taskSerialError('TASK_RS232_LIMIT', tr('请核对压测轮数、最长时长和轮次间隔。'));
  const reviewed = commands.map(command => {
    const stepIndex = sourceIndex(command);
    const step = script.steps[stepIndex];
    if (command.singleOnly && (schedule.stress || step.loops?.length)) {
      throw Object.assign(taskSerialError('TASK_RS232_SINGLE_ONLY', tr('该 RS232 步骤仅允许单次任务，不能加入循环压测。')), { stepIndex });
    }
    const attempts = protocolAttempts(step, schedule, stepIndex);
    if (step.loops?.length && (command.requiresConfirmation || command.parentStepId) &&
        (attempts === null || step.loops.some(loop => loop.retries > 0))) {
      throw Object.assign(taskSerialError('TASK_RS232_LOOP_WRITE', tr('RS232 写入和读回循环必须限定次数，不能自动重试。')), { stepIndex });
    }
    return { ...command, attempts };
  });
  return { ...plan, commands: reviewed };
}

function resultStatus(evidence, command) {
  const row = evidence?.transaction;
  if (!row || !row.txRecordId || !evidence.tx || row.writeState !== 'written') return 'unverified';
  if (row.replyCheck?.status === 'pass' && evidence.rx) return 'pass';
  if (row.replyCheck?.status === 'fail' && evidence.rx) return 'fail';
  if (!command.finalCheck && evidence.ack && ['completed', 'acknowledged'].includes(row.status)) return 'acknowledged';
  if (row.status === 'timeout') return evidence.ack ? 'final-timeout' : 'timeout';
  if (row.status === 'ambiguous' || row.status === 'session-ended') return row.status;
  return 'unverified';
}

function wireLines(evidence) {
  return ['tx', 'ack', 'completion', 'rx'].flatMap(key => evidence?.[key]?.hex ? [`${key.toUpperCase()}: ${evidence[key].hex.toUpperCase()}`] : []);
}

function timeoutMessage(item) {
  return ({
    empty: `${tr('未收到数据（0 B）')} · ${tr('请核对设备 TX 到转接器 RX 的回程；不能确定设备是否发出回包。')}`,
    unmatched: `${tr('收到数据，未匹配回包')} · ${tr('请查看原始 RX，并核对串口参数和协议。')}`,
    final: tr('已接收（ACK），未收到最终回包'),
    unknown: tr('回包超时 · 无接收统计'),
  })[serialTimeoutKind(item)];
}

function report(evidence, status) {
  const message = status === 'timeout' ? timeoutMessage(evidence?.transaction) : {
    pass: 'PASS', fail: 'FAIL', 'final-timeout': tr('已接收（ACK），未收到最终回包'),
    ambiguous: tr('回包无法唯一关联；请核对连接并重新连接串口。'), 'session-ended': tr('串口连接已变化，未继续发送。'),
    cancelled: tr('用户取消'), acknowledged: tr('设备已接收，最终结果未验证。'), unverified: tr('未确认设备返回最终结果。') }[status];
  return { ok: status === 'pass', status, stopRun: !['pass', 'fail', 'acknowledged'].includes(status), error: status === 'pass' ? '' : message,
    output: [message, ...(Number.isSafeInteger(evidence?.transaction?.observedRxBytes)
      ? [tr('等待窗口内接收 {0} B', { 0: evidence.transaction.observedRxBytes })] : []), ...wireLines(evidence)].join('\n') };
}

function singleOutcome(command, result) {
  return { ...result, output: `${command.commandId}\n${result.output}` };
}

function reportObserved(command, result) {
  if (command.receiveOnly && result.status === 'pass') return singleOutcome(command, report(result, 'pass'));
  if (command.receiveOnly && result.status === 'timeout') {
    const error = tr('等待设备主动上报超时，没有发送指令。');
    return singleOutcome(command, { ...report(null, 'timeout'), error, output: error });
  }
  if (command.rawOnly && result.status === 'sent') {
    const error = tr('指令已发送，最终结果未验证。');
    const lines = [error, ...wireLines({ tx: result.tx })];
    if (result.rx) lines.push(tr('仅观察到接收数据，不作为回包校验。'), ...wireLines({ rx: result.rx }));
    return singleOutcome(command, { ok: false, status: 'unverified', stopRun: Boolean(command.transition), error, output: lines.join('\n') });
  }
  return singleOutcome(command, report(result, result.status));
}

function transitionUnverified(command, evidence) {
  const error = tr('设备电源或通信状态未验证，已停止后续发送。');
  const timeout = evidence?.transaction?.status === 'timeout' ? timeoutMessage(evidence.transaction) : '';
  return singleOutcome(command, { ok: false, status: 'unverified', stopRun: true, error, output: [error, timeout, ...wireLines(evidence)].filter(Boolean).join('\n') });
}

async function runSerialQuery(lease, step, signal, observeFinal) {
  const command = compileTaskCommand(step);
  if (!command) throw taskSerialError('TASK_RS232_QUERY', tr('这条 RS232 命令不可用于自动任务，请重新选择并核对参数或回包规则。'));
  const freeze = (result, evidence) => ({ ...result, transactions:[protocolReview.capture(command, evidence, result.status)] });
  if (signal?.aborted) return freeze(report(null, 'cancelled'));
  if (!lease.isCurrent()) return freeze(command.transition ? transitionUnverified(command) : report(null, 'session-ended'));
  let transactionId;
  try {
    const planned = { ...command, stepId: step?.id };
    if (command.receiveOnly) {
      const observed = await lease.waitForReport(planned, signal);
      return freeze(reportObserved(command, observed), observed);
    }
    transactionId = await lease.send(planned, signal);
    if (command.rawOnly) return freeze(command.transition && transactionId.status === 'session-ended'
      ? transitionUnverified(command, transactionId) : reportObserved(command, transactionId), transactionId);
  }
  catch (error) {
    if (signal?.aborted) return freeze(report(null, 'cancelled'));
    if (error.code === 'SERIAL_REPLY_UNCERTAIN') return freeze(report(null, 'ambiguous'));
    if (command.transition && !lease.isCurrent()) return freeze(transitionUnverified(command));
    return freeze({ ...report(null, lease.isCurrent() ? 'unverified' : 'session-ended'), error: error.message });
  }
  const last = await waitForSerialEvidence(lease, transactionId, signal);
  if (signal?.aborted) return freeze(report(last, 'cancelled'), last);
  let status = resultStatus(last, command);
  if (['pass', 'fail'].includes(status)) observeFinal?.(last);
  if (!lease.isCurrent() && (status === 'acknowledged' || ACTIVE_STATES.has(last?.transaction?.status))) status = 'session-ended';
  if (command.transition && ['timeout', 'final-timeout', 'session-ended', 'unverified'].includes(status)) return freeze(transitionUnverified(command, last), last);
  return freeze(singleOutcome(command, report(last, status)), last);
}

async function waitForSerialEvidence(lease, transactionId, signal) {
  let last = lease.read(transactionId);
  for (let polls = 0; lease.isCurrent() && ACTIVE_STATES.has(last?.transaction?.status) && polls < 325; polls++) {
    try { await wait(40, undefined, { signal }); }
    catch (error) { if (signal?.aborted) break; throw error; }
    last = lease.read(transactionId);
  }
  return last;
}

module.exports = { compileQuery, compileTaskCommand, normalizeTaskRs232Snapshot, serialPlan, validateSerialPlan, runSerialQuery, waitForSerialEvidence };
