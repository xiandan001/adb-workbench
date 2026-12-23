const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { runAdb } = require('./adb-runtime.cjs');
const { classifyAdbTransferError } = require('./mirror-diagnostics.cjs');

const directoryCheck = 'if [ -d /data/local/tmp ] && [ -w /data/local/tmp ] && [ -x /data/local/tmp ]; then echo writable; else echo denied; fi';
const unavailable = reason => reason === 'AUTHORIZATION' || reason === 'DEVICE_DISCONNECTED';

// Never fall back to a real push on old platform-tools or adbd. Use a unique
// destination even for -n: some daemons still touch timestamps after a dry run.
async function dryRun(command, guard) {
  const name = '.veylo-' + randomUUID() + '.txt';
  const local = path.join(os.tmpdir(), name);
  guard();
  const file = await fs.open(local, 'wx', 0o600).catch(() => null);
  if (!file) return null;
  try {
    let written;
    try {
      guard();
      written = await file.writeFile('Veylo\n').then(() => true, () => false);
    } finally { await file.close(); }
    if (!written) return null;
    return await command(['push', '-n', local, '/data/local/tmp/' + name]);
  } finally { await fs.unlink(local).catch(() => {}); }
}

function failure(result) {
  if (result?.timedOut) return 'ADB_TIMEOUT';
  const message = String(result?.stderr || result?.error || '');
  if (/dry.run not supported|(?:unknown|unrecognized|invalid) option/i.test(message)) return 'UNKNOWN';
  return classifyAdbTransferError(message) || 'UNKNOWN';
}

async function inspectMirrorTransfer({ deviceId, deviceRef, guard, full = false, run = runAdb }) {
  const report = { connection: 'unknown', transfer: 'unknown', directory: 'unknown', reason: 'UNKNOWN' };
  guard();
  if (!deviceId || deviceRef?.id !== deviceId || deviceRef.transport !== 'adb') return report;
  async function command(args) {
    guard();
    const timeoutMs = 1500, signal = AbortSignal.timeout(timeoutMs);
    try {
      const result = await run(['-s', deviceId, ...args], {
        deviceRef, queue: false, background: true, timeoutMs, signal, maxBuffer: 4096,
      });
      return signal.aborted ? { timedOut: true } : result;
    } catch { return null; }
    finally { guard(); }
  }
  if (full) {
    const state = await command(['get-state']);
    const status = String(state?.stdout || '').trim();
    if (!state?.ok || status !== 'device') {
      const reason = status === 'offline' ? 'DEVICE_DISCONNECTED' : status === 'unauthorized' ? 'AUTHORIZATION' : failure(state);
      report.connection = reason === 'UNKNOWN' ? 'unknown' : 'failed';
      report.reason = reason === 'ADB_SYNC_CLOSED' ? 'TRANSPORT' : reason;
      return report;
    }
    report.connection = 'ok';
  }

  const sent = await dryRun(command, guard);
  guard();
  if (sent?.ok && /\b1 file pushed, 0 skipped\b/.test([sent.stdout, sent.stderr].join('\n'))) {
    report.connection = report.transfer = 'ok';
    report.reason = 'NONE';
  } else {
    report.reason = failure(sent);
    if (unavailable(report.reason)) return { ...report, connection: 'failed' };
    if (report.reason !== 'UNKNOWN') report.transfer = 'failed';
  }
  if (!full) return report;

  const result = await command(['shell', directoryCheck]);
  const access = result?.ok && String(result.stdout || '').trim();
  if (access === 'writable') report.directory = 'ok';
  else if (access === 'denied') {
    report.directory = 'failed';
    if (report.transfer !== 'failed') report.reason = 'ADB_WRITE_DENIED';
  } else {
    const reason = failure(result);
    if (unavailable(reason)) return { ...report, connection: 'failed', reason };
    if (report.transfer !== 'failed') report.reason = reason === 'ADB_SYNC_CLOSED' ? 'TRANSPORT' : reason;
  }
  return report;
}

module.exports = { inspectMirrorTransfer };
