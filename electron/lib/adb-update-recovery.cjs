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

// Only a recent, encrypted snapshot of confirmed transports is eligible.
// The user-visible connection history is not a reconnection allowlist.
function createAdbUpdateRecovery({ directory, version, storage, runAdb, knownDevices, notify,
  now = Date.now, delays = [0, 2000, 5000, 10000, 20000, 30000, 30000] }) {
  const file = path.join(directory, 'adb-update-connections.v1.bin');
  const shutdown = new AbortController();
  const manual = new Set();
  const disconnected = new Set();
  let connecting;
  let startup, reading, recovering = false;
  let previous = new Set(), writing = Promise.resolve(), snapshot = '', savedAt = 0;
  const pending = new Set();

  async function take(upgradeFrom) {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1) return [];
    let data;
    try {
      if (stat.size > 16384 || !release.test(version) || !storage.isEncryptionAvailable()) return [];
      if (upgradeFrom != null && (!release.test(upgradeFrom) ||
          require('./version.cjs').compareVersions(version, upgradeFrom) <= 0)) return [];
      data = await fs.readFile(file);
    } finally { await fs.unlink(file); }
    const saved = JSON.parse(storage.decryptString(data));
    const age = now() - saved.at;
    if (saved.version !== (upgradeFrom ?? version) || !Number.isSafeInteger(saved.at) || age < 0 || age > maxAge ||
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

  function confirmed(rows) {
    return new Set(rows.filter(row => row.transport === 'adb' && row.status === 'device' &&
      ['tcp','wifi'].includes(row.connectionType) && isEndpoint(row.id) && !disconnected.has(row.id))
      .map(row => row.id).slice(0, maxTargets));
  }

  // Serialize writes with startup consumption and manual disconnects. Polling an
  // unchanged inventory must not rewrite the snapshot every five seconds.
  function persist(devices, force = false) {
    const targets = [...devices].sort();
    const fingerprint = targets.join(',');
    const at = now();
    if (!force && fingerprint === snapshot && (!targets.length || at - savedAt < 300000)) return writing;
    snapshot = fingerprint;
    savedAt = at;
    writing = writing.then(async () => {
      await reading;
      if (!targets.length || !storage.isEncryptionAvailable()) {
        const stat = await fs.lstat(file).catch(() => null);
        if (stat?.isFile() && stat.nlink === 1) await fs.unlink(file);
        return;
      }
      const bytes = storage.encryptString(JSON.stringify({ version, at, targets }));
      await require('./ai-workspace-store-async.cjs').atomicWriteAsync(file,bytes);
    }).catch(() => { snapshot = null; });
    return writing;
  }

  async function save(forUpdateInstall) {
    shutdown.abort();
    await reading;
    const rows = knownDevices();
    const online = confirmed(rows);
    // A failed probe isn't a disconnection. Keep the last fresh observation,
    // but never promote an offline/unauthorized device or bypass OTA verification.
    if (!forUpdateInstall) {
      for (const row of rows) {
        const age = now() - row.lastConfirmedAt;
        if (online.size < maxTargets && row.status === 'unconfirmed' && row.confirmedStatus === 'device' &&
            previous.has(row.id) && !disconnected.has(row.id) && age >= 0 && age <= maxAge) online.add(row.id);
      }
    }
    if (forUpdateInstall && online.size) {
      const current = await inventory(true).catch(() => null);
      for (const id of online) if (current?.get(id) !== 'device') online.delete(id);
    }
    await persist(online, true);
  }

  async function restore() {
    const {signal} = shutdown;
    const expired = now() + 120000;
    const stopped = () => signal.aborted || now() >= expired;
    for (const delay of delays) {
      if (!pending.size || stopped()) break;
      if (delay) await sleep(delay, undefined, { signal, ref: false });
      if (!pending.size || stopped()) break;
      const before = await inventory().catch(() => null);
      if (!before || stopped()) continue;
      let attempted = false, changed = false;
      for (const address of [...pending]) {
        if (stopped()) return;
        const status = before.get(address);
        if (!pending.has(address) || manual.has(address) || disconnected.has(address)) continue;
        if (status && status !== 'offline') {
          pending.delete(address);
          if (status === 'device') changed = true;
          continue;
        }
        attempted = true;
        const request = runAdb(['connect', address], {
          background:true, queueGlobal:true, timeoutMs:3500, signal,
          isCancelled: () => stopped() || !pending.has(address) || manual.has(address),
        });
        connecting = {address, request};
        const result = await request.catch(() => null);
        connecting = null;
        if (/unauthorized|authenticat/i.test([result?.stdout, result?.stderr, result?.error].join(' '))) pending.delete(address);
      }
      if (attempted && !stopped()) {
        const after = await inventory().catch(() => null);
        if (after && !stopped()) {
          for (const address of pending) {
            if (manual.has(address)) pending.delete(address);
            else if (after.has(address) && after.get(address) !== 'offline') {
              pending.delete(address);
              if (after.get(address) === 'device') changed = true;
            }
          }
        }
      }
      if (changed && !stopped()) notify?.();
    }
  }

  let cycle;
  function recover() {
    if (cycle) return cycle;
    recovering = true;
    cycle = restore().catch(() => {}).finally(() => {
      recovering = false;
      pending.clear();
      manual.clear();
      cycle = null;
    });
    return cycle;
  }

  function start(upgradeFrom) {
    if (!startup) {
      recovering = true;
      reading = take(upgradeFrom).catch(() => []);
      startup = reading.then(targets => {
        for (const id of targets) if (!manual.has(id) && !disconnected.has(id)) pending.add(id);
        return recover();
      });
    }
    return startup;
  }

  // Called only for a confirmed device discovery, not on a failed probe.
  // A missing transport gets one bounded retry cycle per online -> lost transition.
  function observe(rows) {
    if (shutdown.signal.aborted) return;
    const online = confirmed(rows);
    for (const row of rows) {
      if (row.status === 'unauthorized' || row.connectionType === 'usb') pending.delete(row.id);
    }
    for (const id of previous) {
      const row = rows.find(item => item.id === id);
      if (pending.size < maxTargets && !online.has(id) && !manual.has(id) && !disconnected.has(id) &&
          (!row || row.status === 'offline' || row.status === 'disconnected')) pending.add(id);
    }
    previous = online;
    if (pending.size && !recovering) void recover();
    return persist(online);
  }

  async function cancel(address, disconnect = false) {
    if (!isEndpoint(address)) return;
    if (disconnect) disconnected.add(address);
    else disconnected.delete(address);
    if (recovering) manual.add(address);
    pending.delete(address);
    if (disconnect && previous.delete(address)) await persist(previous);
    if (connecting?.address === address) await connecting.request.catch(() => {});
  }
  return { start, observe, save: updating => save(updating).catch(() => {}), cancel };
}

module.exports = { createAdbUpdateRecovery };
