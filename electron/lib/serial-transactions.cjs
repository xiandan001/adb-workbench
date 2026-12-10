const { performance } = require('node:perf_hooks');
const { tclRequestContract, tclResponse, matchTclResult } = require('./serial-tcl-transactions.cjs');
const { evaluateCustomReply } = require('./rs232-custom-reply-rule.mjs');
const { resolveRs232ReplyCheck, resolveCustomRs232ReplyCheck, parseRs232Reply, parseCustomRs232Reply, checkedRequestsIn, includesUncheckedTclRequest, rs232ReplyKey } = require('./rs232-reply-check.cjs');
const { resolveBuiltinXbh, observeBuiltinXbhRequest, resolveBuiltinTcl, builtinTclPayload, evaluateBuiltinReply } = require('./rs232-builtin-reply-rules.cjs');

const MAX_TRANSACTIONS = 200, RESPONSE_TIMEOUT_MS = 5000;
const TCL_AFTER_ACK_TIMEOUT_MS = 500;
const contracts = new Map([[0x08, { commandId: 'lango-005', valueKind: 'power' }], [0x03, { commandId: 'lango-043', valueKind: 'volume' }], [0x12, { commandId: 'lango-040', valueKind: 'mute' }]]);
function queryContract(bytes) {
  if (!bytes || bytes.length !== 11 || bytes[0] !== 0xfe || bytes[1] !== 8 || bytes[8] !== 2 || bytes[10] !== 0xcf
    || [0x58, 0x42, 0x48, 0x43, 0x4d, 0x44].some((byte, index) => bytes[index + 2] !== byte)) return null;
  return contracts.has(bytes[9]) ? { group: 2, opcode: bytes[9], ...contracts.get(bytes[9]) } : null;
}

function couldBeEmbeddedEcho(sentHex, receivedHex) {
  const frame = receivedHex.toUpperCase();
  for (let offset = sentHex.indexOf(frame); offset !== -1; offset = sentHex.indexOf(frame, offset + 1)) {
    if (offset % 2 === 0) return true;
  }
  return false;
}
function createSerialTransactions({ now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout, onChange = () => {}, allowCustomReplyChecks = false } = {}) {
  const rows = [], dirty = new Map(), uncertain = new Set(), observingRaw = new Set(); let sequence = 0, disposed = false;
  let revision = 0;
  // TCL's ACK and completion codes carry no request id or opcode.
  const key = row => JSON.stringify([row.sessionId, row.protocol === 'tcl' ? 'tcl' : rs232ReplyKey(row.group, row.opcode)]);
  const pending = row => ['writing', 'waiting', 'reply-before-write', 'accepted'].includes(row.status);
  const mark = row => {
    revision++;
    dirty.set(row.id, row);
    if (row.rxStart !== undefined && pending(row) && !row.completedStatus) observingRaw.add(row);
    else observingRaw.delete(row);
  };
  function rawReceived(sessionId, total) {
    if (!observingRaw.size) return;
    const received = now();
    for (const row of observingRaw) if (row.sessionId === sessionId && received <= row.deadline && total >= row.rxStart) {
      row.observedRxBytes = total - row.rxStart;
    }
  }
  const stopTimer = row => { if (row.timer) clearTimer(row.timer); row.timer = null; };
  const ambiguous = row => { row.status = 'ambiguous'; uncertain.add(row.matchKey); stopTimer(row); mark(row); };
  function waitFor(row, duration) {
    stopTimer(row);
    row.deadline = now() + duration;
    const timer = setTimer(() => {
      if (disposed || row.timer !== timer || !pending(row) || row.rxRecord) return;
      if (row.taskReceiptRequestHex && row.ackRecord) {
        // The command only promises ACK; completion is optional. End the
        // observation after the duplicate-ACK grace, without a PASS verdict.
        finishReply(row, null, 'acknowledged');
      } else {
        row.status = 'timeout'; uncertain.add(row.matchKey); mark(row);
      }
      try { onChange(); } catch { /* Observation cannot alter the original serial operation. */ }
    }, duration);
    row.timer = timer;
    timer?.unref?.();
  }
  function project(row) {
    return { id: row.id, sessionId: row.sessionId, commandId: row.commandId, valueKind: row.valueKind, opcode: row.opcode,
      status: row.status, writeState: row.writeState, requestAt: row.requestAt,
      txRecordId: row.txRecord?.id || 0, rxRecordId: row.rxRecord?.id || 0,
      ...(row.rxStart !== undefined ? { observedRxBytes: row.observedRxBytes } : {}),
      ...(row.commandName ? { commandName: row.commandName } : {}),
      ...(row.protocol === 'tcl' ? { protocol: 'tcl', ackRecordId: row.ackRecord?.id || 0,
        completionRecordId: row.completionRecord?.id || 0, ...(row.result ? { resultBytes: row.result.bytes,
          resultPreview: row.result.preview } : {}) } : {}),
      ...(row.check ? { replyCheck: projectReplyCheck(row) } : {}),
      ...(row.value !== undefined ? { value: row.value } : {}), ...(row.elapsedMs !== undefined ? { elapsedMs: row.elapsedMs } : {}) };
  }
  function projectReplyCheck(row) {
    const check = row.check;
    const resultStatus = row.protocol === 'tcl' ? 'result' : 'matched';
    if (row.status !== resultStatus || row.writeState !== 'written' || !row.replyObservation) {
      return { ...check, status: pending(row) ? 'pending' : 'unverified' };
    }
    if (row.customIdentity || row.builtin) return { ...check, ...row.replyObservation };
    const { payload, hex } = row.replyObservation;
    if (check.kind === 'exact') return { ...check, status: hex === check.expectedHex ? 'pass' : 'fail', actualHex: hex };
    if (check.kind === 'range' && payload.length === 1) {
      const actualValue = payload[0];
      return { ...check, status: actualValue >= check.min && actualValue <= check.max ? 'pass' : 'fail', actualHex: hex, actualValue };
    }
    const actualBytes = payload.length;
    const pass = check.kind === 'payload' && actualBytes >= check.minBytes && actualBytes <= check.maxBytes
      && (check.encoding !== 'ascii' || payload.every(byte => byte >= 0x20 && byte <= 0x7e));
    return { ...check, status: pass ? 'pass' : 'fail', actualHex: hex, actualBytes };
  }
  function begin({ sessionId, bytes, cursor, time, protocolCommandId, customReplyCheck, taskReceiptOnly = false, rxStart }) {
    if (disposed || typeof sessionId !== 'string' || !sessionId || !Number.isSafeInteger(cursor)) return null;
    const rule = resolveRs232ReplyCheck(protocolCommandId, bytes);
    const custom = allowCustomReplyChecks && !protocolCommandId ? resolveCustomRs232ReplyCheck(customReplyCheck, bytes) : null;
    const xbh = allowCustomReplyChecks && !rule ? resolveBuiltinXbh(protocolCommandId, bytes) : null;
    const legacy = queryContract(bytes);
    const observedXbh = allowCustomReplyChecks && !protocolCommandId && !customReplyCheck && !legacy ? observeBuiltinXbhRequest(bytes) : null;
    const contract = custom ? { ...legacy, commandId: custom.commandId, commandName: custom.commandName, opcode: custom.identity.opcode,
      ...(custom.identity.protocol === 'tcl' ? { protocol: 'tcl' } : { group: custom.identity.group }) }
      : legacy || ((rule || xbh) && { commandId: protocolCommandId, group: (rule || xbh).group, opcode: (rule || xbh).opcode }) || observedXbh || tclRequestContract(bytes);
    const trackedCode = contract && rs232ReplyKey(contract.group, contract.opcode);
    const checkedCodes = contract?.protocol === 'tcl' ? [] : checkedRequestsIn(bytes, allowCustomReplyChecks);
    for (const code of checkedCodes) {
      if (code === trackedCode) continue;
      const matchKey = JSON.stringify([sessionId, code]);
      uncertain.add(matchKey);
      rows.filter(item => item.matchKey === matchKey && pending(item)).forEach(ambiguous);
    }
    const untrackedTcl = allowCustomReplyChecks && contract?.protocol !== 'tcl' && includesUncheckedTclRequest(bytes);
    if (!contract?.commandId || untrackedTcl) {
      const peers = rows.filter(item => item.sessionId === sessionId && item.protocol === 'tcl' && pending(item));
      if (peers.length || bytes?.[0] === 0xaa || untrackedTcl) {
        peers.forEach(ambiguous);
        uncertain.add(key({ sessionId, protocol: 'tcl' }));
      }
      if (!contract?.commandId) return null;
    }
    const builtin = xbh || (allowCustomReplyChecks && contract.protocol === 'tcl' && resolveBuiltinTcl(protocolCommandId, contract, bytes));
    const check = custom?.check ?? rule?.check ?? builtin?.check;
    const row = { id: ++sequence, sessionId, ...contract, ...(check ? { check } : {}), ...(custom ? { customIdentity: custom.identity } : {}),
      ...(builtin ? { builtin } : {}),
      ...(taskReceiptOnly && contract.protocol === 'tcl' ? { taskReceiptRequestHex: Buffer.from(bytes).toString('hex').toUpperCase() } : {}),
      ...(Number.isSafeInteger(rxStart) && rxStart >= 0 ? { rxStart, observedRxBytes: 0 } : {}),
      cursor, requestAt: time, started: now(), status: 'writing', writeState: 'writing' };
    row.matchKey = key(row);
    const peers = rows.filter(item => item.matchKey === row.matchKey && pending(item));
    rows.push(row); mark(row);
    if (peers.length || uncertain.has(row.matchKey)) { peers.forEach(ambiguous); ambiguous(row); }
    else waitFor(row, RESPONSE_TIMEOUT_MS);
    while (rows.length > MAX_TRANSACTIONS) { const removed = rows.shift(); if (pending(removed)) uncertain.add(removed.matchKey); stopTimer(removed); dirty.delete(removed.id); observingRaw.delete(removed); }
    return row.id;
  }
  function finishReply(row, entry, status) {
    row.rxRecord = entry;
    const elapsed = now() - row.started; if (elapsed >= 0) row.elapsedMs = Math.round(elapsed);
    row.completedStatus = status;
    row.status = row.writeState === 'written' ? status : 'reply-before-write'; stopTimer(row); mark(row);
  }
  function receiveTcl(row, entry, parsed) {
    const custom = row.customIdentity?.protocol === 'tcl';
    const checked = custom || row.builtin;
    const checkedRequest = custom ? row.customIdentity.hex : row.builtin?.requestHex || row.taskReceiptRequestHex;
    if (checkedRequest && (!Number.isSafeInteger(entry.id) || entry.id <= 0 || (row.ackRecord &&
      entry._order <= (row.ackRecord._endOrder ?? row.ackRecord._order)))) return;
    // A reflected AA request can contain bytes that frame as a valid AB reply.
    // Such a subframe is not independently attributable to the device.
    if (checkedRequest && couldBeEmbeddedEcho(checkedRequest, entry.hex)) return;
    if (parsed.control === 'ack') {
      if (row.ackRecord) { ambiguous(row); return; }
      row.ackRecord = entry;
      row.status = 'accepted';
      waitFor(row, checked || row.response?.offset === 4 ? RESPONSE_TIMEOUT_MS : TCL_AFTER_ACK_TIMEOUT_MS);
      mark(row);
    } else if (parsed.control === 'rejected' || parsed.control === 'transport-error') {
      uncertain.add(row.matchKey);
      finishReply(row, entry, parsed.control);
    } else if (row.ackRecord && parsed.control === 'completion') {
      if (row.completionRecord) { ambiguous(row); return; }
      row.completionRecord = entry;
      if (!checked && !row.response) finishReply(row, entry, 'completed');
      else mark(row); // A query or a custom rule waits for its own final reply.
    } else if (row.ackRecord) {
      if (custom) {
        const verdict = evaluateCustomReply(row.check, row.customIdentity, entry.hex);
        if (verdict.status !== 'pass' && verdict.status !== 'fail') return;
        row.replyObservation = verdict;
        row.result = { bytes: verdict.actualBytes, preview: parsed.bytes.subarray(3, -2).subarray(0, 8).toString('hex') };
        finishReply(row, entry, 'result');
        return;
      }
      if (row.builtin) {
        const payload = builtinTclPayload(row.builtin, parsed.bytes);
        if (!payload) return;
        row.replyObservation = evaluateBuiltinReply(row.builtin, payload, entry.hex.toUpperCase());
        row.result = { bytes: payload.length, preview: payload.subarray(0, 8).toString('hex') };
        finishReply(row, entry, 'result');
        return;
      }
      const result = matchTclResult(row.response, parsed.bytes);
      if (result) { row.result = result; finishReply(row, entry, 'result'); }
    }
  }
  function receive(entry) {
    if (disposed || !Number.isSafeInteger(entry._order)) return;
    const standard = parseRs232Reply(entry) || tclResponse(entry);
    const parsed = standard || (allowCustomReplyChecks && parseCustomRs232Reply(entry, true));
    if (!parsed) return;
    const responseKey = key(parsed.opcode === undefined ? { sessionId: entry.sessionId, protocol: 'tcl' } : { sessionId: entry.sessionId, group: parsed.group, opcode: parsed.opcode });
    const received = now();
    const candidates = rows.filter(row => row.matchKey === responseKey && pending(row) && !row.rxRecord &&
      entry._order >= row.cursor && received <= row.deadline &&
      (row.builtin || (row.observedRequestHex && parsed.payload.length) || (row.customIdentity && (row.protocol === 'tcl' || parsed.payload.length)) ||
        (standard && (row.protocol === 'tcl' || row.check || parsed.payload.length === 1))));
    if (candidates.length !== 1 || uncertain.has(responseKey)) { candidates.forEach(ambiguous); return; }
    const row = candidates[0];
    if (row.protocol === 'tcl') receiveTcl(row, entry, parsed);
    else {
      if ((row.check || row.observedRequestHex) && (!Number.isSafeInteger(entry.id) || entry.id <= 0)) return;
      if (row.observedRequestHex && couldBeEmbeddedEcho(row.observedRequestHex, parsed.hex)) return;
      if (row.customIdentity) {
        const verdict = evaluateCustomReply(row.check, row.customIdentity, parsed.hex);
        if (verdict.status !== 'pass' && verdict.status !== 'fail') return;
        row.replyObservation = verdict;
      } else if (row.builtin) {
        if (couldBeEmbeddedEcho(row.builtin.requestHex, parsed.hex)) return;
        row.replyObservation = evaluateBuiltinReply(row.builtin, parsed.payload, parsed.hex);
      } else if (row.check) row.replyObservation = { hex: parsed.hex, payload: parsed.payload };
      if (row.valueKind && parsed.payload.length === 1) row.value = parsed.payload[0];
      finishReply(row, entry, 'matched');
    }
  }
  function written(id, record, failed = false) {
    const row = rows.find(item => item.id === id); if (!row || disposed) return;
    row.writeState = failed ? 'failed' : 'written';
    if (failed) { row.status = 'write-failed'; uncertain.add(row.matchKey); stopTimer(row); }
    else {
      row.txRecord = record;
      if (row.status === 'writing') row.status = 'waiting';
      else if (row.status === 'reply-before-write') row.status = row.completedStatus;
    }
    mark(row);
  }
  function endSession(sessionId) {
    for (const row of rows) if (row.sessionId === sessionId && pending(row)) { row.status = 'session-ended'; stopTimer(row); mark(row); }
    for (const item of uncertain) if (JSON.parse(item)[0] === sessionId) uncertain.delete(item);
  }
  function checkedMatchKey({ sessionId, bytes, protocolCommandId, customReplyCheck, taskReceiptOnly }) {
    if (!protocolCommandId && allowCustomReplyChecks && customReplyCheck) {
      const custom = resolveCustomRs232ReplyCheck(customReplyCheck, bytes);
      return custom ? key({ sessionId, ...custom.identity }) : null;
    }
    const xbh = resolveRs232ReplyCheck(protocolCommandId, bytes) || resolveBuiltinXbh(protocolCommandId, bytes);
    const contract = !xbh && tclRequestContract(bytes);
    const tcl = contract && (resolveBuiltinTcl(protocolCommandId, contract, bytes) || taskReceiptOnly && contract.commandId === protocolCommandId);
    if (!xbh && !tcl) return null;
    return key(xbh ? { sessionId, group: xbh.group, opcode: xbh.opcode } : { sessionId, protocol: 'tcl' });
  }
  function canBeginChecked(command) {
    const matchKey = checkedMatchKey(command);
    return Boolean(matchKey && !uncertain.has(matchKey) && !rows.some(row => row.matchKey === matchKey && pending(row)));
  }
  function quarantineUnverifiedWrite(sessionId, bytes) {
    const rejected = [...checkedRequestsIn(bytes, allowCustomReplyChecks)].map(code => JSON.stringify([sessionId, code]));
    // Short and extended TCL host frames can both produce an unaddressed ACK.
    if (bytes[0] === 0xaa || includesUncheckedTclRequest(bytes)) rejected.push(key({ sessionId, protocol: 'tcl' }));
    for (const matchKey of rejected) {
      uncertain.add(matchKey);
      rows.filter(row => row.matchKey === matchKey && pending(row)).forEach(ambiguous);
    }
  }
  function evidence(id) {
    const row = rows.find(item => item.id === id);
    if (!row) return null;
    const record = value => value && { id: value.id, hex: value.hex, time: value.time };
    return { transaction: project(row), tx: record(row.txRecord), rx: record(row.rxRecord),
      ack: record(row.ackRecord), completion: record(row.completionRecord) };
  }
  const metadata = () => ({ firstTransactionId: rows[0]?.id || 0, lastTransactionId: rows.at(-1)?.id || 0 });
  function reviewEvidence(limit, id, session) {
    const selected = [];
    for (let i = rows.length - 1; i >= 0 && selected.length < limit; i--) {
      const row = rows[i];
      if ((!session || row.sessionId === session) && (id === undefined || row.id === id)) selected.push(evidence(row.id));
    }
    return selected;
  }
  const snapshot = () => rows.map(project);
  const drainChanges = (reset = false) => { const output = reset ? snapshot() : [...dirty.values()].sort((a, b) => a.id - b.id).map(project); dirty.clear(); return output; };
  const clear = () => { for (const row of rows) { if (pending(row)) uncertain.add(row.matchKey); stopTimer(row); } rows.length = 0; dirty.clear(); observingRaw.clear(); revision++; };
  return { begin, receive, rawReceived, written, endSession, metadata, snapshot, drainChanges, canBeginChecked, quarantineUnverifiedWrite, evidence, reviewEvidence, getRevision: () => revision,
    isCheckedKeyQuarantined: command => uncertain.has(checkedMatchKey(command)),
    hasPending: () => rows.some(pending), clear, dispose() { disposed = true; clear(); uncertain.clear(); } };
}
module.exports = { createSerialTransactions, MAX_TRANSACTIONS, RESPONSE_TIMEOUT_MS };
