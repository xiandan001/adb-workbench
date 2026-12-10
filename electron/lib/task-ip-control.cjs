const { compileQuery } = require('./task-rs232.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const { tr } = require('./localization.cjs');

const ipStep = step => step?.type === 'ipControlQuery';
const protocolOnly = steps => steps.some(s => ipStep(s) || s.type === 'rs232Query') &&
  steps.every(s => ipStep(s) || ['rs232Query', 'delay'].includes(s.type));
const error = (code, message) => Object.assign(new Error(message), { code });
const invalid = () => error('TASK_IP_QUERY', tr('请选择内置的 IP Control 只读查询。'));
const changed = () => error('TASK_IP_CHANGED', tr('IP Control 连接或对端已改变，请重新核对。'));
const udpConflict = () => error('TASK_IP_UDP_AMBIGUOUS', tr('UDP 无法区分同码迟到回包。请更换本地端口，重复压测请使用 TCP。'));
const wireKey = cmd => cmd.commandId.startsWith('tcl-') ? 'tcl' : cmd.hex.slice(16,20);
function validateIpPlan(script) {
  const steps = Array.isArray(script?.steps) ? script.steps : [];
  const queries = steps.filter(ipStep);
  if (!queries.length) return [];
  const count = script.mode === 'stress' ? Number(script.loop?.count ?? 1) : 1;
  const interval = Number(script.loop?.intervalMs ?? 1000);
  if (!Number.isSafeInteger(count) || count < 1 || count * queries.length > 100 ||
      script.mode === 'stress' && (Number(script.loop?.durationMs || 0) !== 0 ||
      count > 1 && (!Number.isInteger(interval) || interval < 1000 || interval > 60000))) {
    throw error('TASK_IP_LIMIT', tr('协议任务最多发送 100 条，压测需要固定轮数，多轮间隔为 1–60 秒。'));
  }
  return queries.map(step => {
    const cmd = compileQuery(step.ipCommandId);
    if (!cmd || typeof step.id !== 'string' || !step.id || steps.filter(s => s.id === step.id).length !== 1) throw invalid();
    return { ...cmd, stepId: step.id, attempts: count };
  });
}
function checkIpTarget(target, commands) {
  if (!target?.sessionId || (target.mode === 'udp' ? target.status !== 'ready' : target.status !== 'connected') ||
      target.mode === 'tcp-server' && !target.peerId) throw changed();
  if (target.busy) throw error('TASK_IP_BUSY', tr('IP Control 正忙，请等待当前收发完成。'));
  if (target.mode === 'udp') {
    const seen = new Set(target.usedKeys || []);
    for (const cmd of commands) {
      const key = wireKey(cmd);
      if (target.reused || seen.has('*') || seen.has(key) || cmd.attempts > 1) throw udpConflict();
      seen.add(key);
    }
  }
  return target;
}
const binding = t => t && JSON.stringify([t.sessionId,t.mode,t.host,t.port,t.localPort,t.peerId || '',t.peerHost || '',t.peerPort || 0]);
function stationMatches(expected, actual) {
  if (!expected || !actual || actual.mode !== expected.mode || actual.port !== expected.port) return false;
  const host = value => value.includes(':') && !value.includes('%') ? new URL('http://[' + value + ']').hostname.toLowerCase() : value.toLowerCase();
  return host(expected.host) === host(actual.host) && (expected.mode !== 'udp' || !expected.localPort || expected.localPort === actual.localPort);
}
async function runIpQuery(lease, step, signal) {
  const command = compileQuery(step.ipCommandId);
  const snapshot = (e, status) => [require('./task-protocol-review.cjs').capture(command || {commandId:step.ipCommandId},e,status)];
  const abort = () => ({ ok:false, stopRun:true, status:'unverified', transactions:snapshot(null,'unverified'), error:tr('IP Control 连接或对端已改变，请重新核对。') });
  if (!lease?.isCurrent() || signal?.aborted) return abort();
  if (!command) return { ...abort(), error:invalid().message };
  const id = await lease.send(step.id, command.commandId, signal);
  for (let i = 0; i <= 300; i++) {
    if (!lease.isCurrent() || signal?.aborted) return abort();
    const e = lease.evidence(id), row = e?.transaction;
    if (!row || !['writing','waiting','reply-before-write','accepted'].includes(row.status)) {
      const verdict = e?.tx && e?.rx && row.writeState === 'written' && row.replyCheck?.status;
      const status = ['pass','fail'].includes(verdict) ? verdict : 'unverified';
      const label = status === 'unverified' ? (e?.ack ? tr('已接收（ACK），未收到最终回包') : tr('未确认设备返回最终结果。')) : status.toUpperCase();
      return { ok: status === 'pass', status, transactions:snapshot(e,status), stopRun:status === 'unverified', error:status === 'pass' ? '' : label,
        output:[command.commandId, label, ...['tx','ack','rx'].filter(k => e?.[k]).map(k => k.toUpperCase()+': '+e[k].hex.toUpperCase()),
          ...(Number.isFinite(row?.elapsedMs) ? [row.elapsedMs+' ms'] : [])].join('\n') };
    }
    await delay(40, undefined, {signal});
  }
  return abort();
}
module.exports = { ipStep, protocolOnly, validateIpPlan, checkIpTarget, binding, wireKey, stationMatches, runIpQuery, changed, invalid };
