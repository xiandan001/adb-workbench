const fs = require('node:fs/promises');
const path = require('node:path');
const { isIP } = require('node:net');
const { setTimeout: sleep } = require('node:timers/promises');
const { parseAdbDeviceRows } = require('./adb-device-parser.cjs');

const maxAge = 30 * 60_000;
const maxTargets = 32;
const release = /^\d+\.\d+\.\d+$/;

function isEndpoint(value) {
  if (typeof value !== 'string' || value.length > 64) return false;
  const match = /^(?:([0-9.]+)|\[([a-fA-F0-9:]+)\]):([1-9]\d{0,4})$/.exec(value);
  return !!match && Number(match[3]) <= 65535 && (match[1] ? isIP(match[1]) === 4 : isIP(match[2]) === 6);
}

// The installer has to replace the bundled adb.exe. Keep only a short-lived,
// per-user handoff, never a list of devices to connect on ordinary launches.
function createAdbUpdateRecovery({ directory, version, storage, runAdb, knownDevices, notify,
  now = Date.now, delays = [0, 2000, 5000] }) {
  const file = path.join(directory, 'adb-update-connections.v1.bin');
  const shutdown = new AbortController();
  const manual = new Set();
  const disconnected = new Set();
  let connecting;
  let startup, reading, recovering = false;

  async function take(upgradeFrom) {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1) return [];
    let data;
    try {
      if (stat.size > 16384 || !release.test(upgradeFrom) || !release.test(version) ||
          require('./version.cjs').compareVersions(version, upgradeFrom) <= 0 || !storage.isEncryptionAvailable()) return [];
      data = await fs.readFile(file);
    } finally { await fs.unlink(file); }
    const saved = JSON.parse(storage.decryptString(data));
    const age = now() - saved.at;
    if (saved.version !== upgradeFrom || !Number.isSafeInteger(saved.at) || age < 0 || age > maxAge ||
        !Array.isArray(saved.targets) || saved.targets.length > maxTargets || !saved.targets.every(isEndpoint)) return [];
    return saved.targets;
  }

  async function inventory(saving = false) {
    const timeoutMs = saving ? 1200 : 15000;
    const signal = saving ? AbortSignal.timeout(timeoutMs) : shutdown.signal;
    const result = await runAdb(['devices', '-l'], { queue: false, background: true, timeoutMs, signal });
    if (!result?.ok || signal.aborted) return null;
    const lines = String(result.stdout || '').split(/\r?\n/);
    const header = lines.findIndex(line => line.trim() === 'List of devices attached');
    const parsed = parseAdbDeviceRows(result.stdout);
    if (header < 0 || !parsed.length && lines.slice(header + 1).some(line => line.trim())) return null;
    const rows = new Map();
    for (const { id, status, detail } of parsed) {
      if (isEndpoint(id)) rows.set(id, rows.has(id) || /(?:^|\s)usb:/.test(detail) ? 'excluded' : status);
    }
    return rows;
  }

  async function save(forUpdateInstall) {
    shutdown.abort();
    await reading;
    const online = knownDevices().filter(row => row.transport === 'adb' && row.status === 'device' &&
      ['tcp', 'wifi'].includes(row.connectionType) && isEndpoint(row.id)).map(row => row.id);
    if (!online.length || !storage.isEncryptionAvailable()) return;
    // On ordinary exits do not start or stop ADB. A manual over-install can
    // still use the last confirmed list if the next launch is a newer version.
    const current = forUpdateInstall ? await inventory(true) : null;
    const targets = [...new Set(online)].filter(id => !disconnected.has(id) &&
      (!forUpdateInstall || current?.get(id) === 'device')).slice(0, maxTargets);
    if (!targets.length) return;
    const data = storage.encryptString(JSON.stringify({ version, at: now(), targets }));
    await fs.writeFile(file, data, { flag: 'wx', mode: 0o600 });
  }

  async function restore(targets) {
    const pending = new Set(targets);
    const { signal } = shutdown;
    const expired = now() + 30_000;
    const stopped = () => signal.aborted || now() >= expired;
    for (const delay of delays) {
      if (!pending.size || stopped()) break;
      if (delay) await sleep(delay, undefined, { signal, ref: false });
      const before = await inventory();
      if (!before) continue;
      let attempted = false;
      for (const address of pending) {
        if (stopped()) return;
        const status = before.get(address);
        if (manual.has(address) || status && status !== 'offline') {
          pending.delete(address);
          continue;
        }
        attempted = true;
        const request = runAdb(['connect', address], {
          background: true, queueGlobal: true, timeoutMs: 3500, signal,
          isCancelled: () => stopped() || manual.has(address),
        });
        connecting = { address, request };
        const result = await request;
        connecting = null;
        if (/unauthorized|authenticat/i.test([result?.stdout, result?.stderr, result?.error].join(' '))) pending.delete(address);
      }
      if (!attempted || stopped()) break;
      // "connected to" alone doesn't prove the device is online.
      const after = await inventory();
      if (!after || stopped()) continue;
      let changed = false;
      for (const address of pending) {
        if (manual.has(address)) pending.delete(address);
        else if (after.has(address) && after.get(address) !== 'offline') {
          pending.delete(address);
          if (after.get(address) === 'device') changed = true;
        }
      }
      if (changed) notify?.();
    }
  }

  function start(upgradeFrom) {
    if (!startup) {
      recovering = true;
      reading = take(upgradeFrom).catch(() => []);
      startup = reading.then(restore).catch(() => {}).finally(() => {
        recovering = false;
        manual.clear();
      });
    }
    return startup;
  }
  async function cancel(address, disconnect = false) {
    if (!isEndpoint(address)) return;
    if (disconnect) disconnected.add(address);
    else disconnected.delete(address);
    if (recovering) manual.add(address);
    // A manual disconnect must be the last operation on this endpoint.
    if (connecting?.address === address) await connecting.request.catch(() => {});
  }
  return { start, save: updating => save(updating).catch(() => {}), cancel };
}

module.exports = { createAdbUpdateRecovery };
