'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { isUnattendedMcpMode, isMcpDataEraseMode } = require('./firmware-mcp-mode-policy.cjs');

const PROFILE_ID = /^[a-z0-9][a-z0-9_.-]{0,47}$/u;
const REQUEST_ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu;
const profileKeys = ['id', 'platform', 'mode', 'firmwarePath', 'sha256', 'toolRoot', 'targetSerial', 'exclusiveUsb'];
const eraseProfileKeys = [...profileKeys, 'allowDataErase'];
const issue = code => Object.assign(new Error(code), { code });
const fail = code => ({ ok: false, code });
const validPercent = value => Number.isFinite(value) && value >= 0 && value <= 100;
const mtkWriteStages = ['connecting', 'formatting', 'writing', 'finalizing'];
const only = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

function localWindowsPath(value) {
  if (typeof value !== 'string' || value.length > 1024 || !/^[a-z]:[\\/]/iu.test(value)) return false;
  return value.slice(3).split(/[\\/]/u).every(part => part && !/[\x00-\x1f<>:"|?*]|\s$|\.$/u.test(part) &&
    !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(part));
}

function validateFirmwareProfiles(profiles) {
  const ids = new Set();
  if (!Array.isArray(profiles) || profiles.length < 1 || profiles.length > 64) throw issue('MCP_FLASH_PROFILES_INVALID');
  return profiles.map(item => {
    const erasesData = isMcpDataEraseMode(item?.platform, item?.mode);
    if (!only(item, erasesData ? eraseProfileKeys : profileKeys) || erasesData && item.allowDataErase !== true ||
        typeof item.id !== 'string' || !PROFILE_ID.test(item.id) || ids.has(item.id) ||
        !isUnattendedMcpMode(item.platform, item.mode) || item.exclusiveUsb !== true ||
        typeof item.sha256 !== 'string' || !/^[a-f\d]{64}$/iu.test(item.sha256) ||
        typeof item.targetSerial !== 'string' || !/^[a-z0-9_.-]{1,128}$/iu.test(item.targetSerial) ||
        !localWindowsPath(item.firmwarePath) || !localWindowsPath(item.toolRoot) ||
        !item.firmwarePath.toLowerCase().endsWith(item.platform === 'rk' ? '.img' : '.xml')) throw issue('MCP_FLASH_PROFILES_INVALID');
    ids.add(item.id);
    return Object.freeze({ ...item, sha256: item.sha256.toLowerCase() });
  });
}

function createMemoryReservations() {
  const used = new Set();
  return id => {
    if (used.has(id)) return false;
    if (used.size >= 4096) throw issue('MCP_FLASH_JOURNAL_UNAVAILABLE');
    used.add(id);
    return true;
  };
}

function targetIdentity(target) {
  if (typeof target?.identity !== 'string' || !target.identity || target.identity.length > 256) return null;
  // Adapter identity includes native device identity; independently pin the
  // transport selector and port that the writer will actually use.
  return JSON.stringify([target.identity, target.serial, target.location, target.instanceId, target.port,
    target.daPort, target.locationId, target.selector, target.mode, target.stage]);
}

function isRkLoaderTransition(platform, initial, confirmed) {
  return platform === 'rk' && initial.mode === 'maskrom' && confirmed.mode === 'loader' &&
    typeof initial.serial === 'string' && initial.serial !== '' && typeof confirmed.serial === 'string' &&
    initial.serial.toLowerCase() === confirmed.serial.toLowerCase() &&
    typeof initial.location === 'string' && initial.location !== '' && confirmed.location === initial.location &&
    confirmed.vid === initial.vid && confirmed.pid === initial.pid;
}

function knownFailure(code, fallback) {
  return typeof code === 'string' && /^(?:MCP_FLASH_[A-Z_]{1,48}|(?:flash|rk|mtk)-[a-z0-9-]{1,48})$/u.test(code) ? code : fallback;
}

function createFirmwareMcpRunner({
  profiles, adapters, reserveRequest = createMemoryReservations(), now = Date.now,
  powerTimeoutMs = 300_000, pollMs = 150, sleep = (ms, { signal }) => delay(ms, undefined, { signal }),
}) {
  if (!positiveInteger(pollMs) || !positiveInteger(powerTimeoutMs) || typeof reserveRequest !== 'function' ||
      !['prepare', 'scan', 'write'].every(name => typeof adapters?.[name] === 'function')) throw issue('MCP_FLASH_RUNNER_INVALID');
  const enrolled = new Map(validateFirmwareProfiles(profiles).map(profile => [profile.id, profile]));
  const eraseMetadata = (platform, mode) => isMcpDataEraseMode(platform, mode) ? { erasesData: true } : {};
  const summaries = [...enrolled.values()].map(({ id, platform, mode }) => ({ id, platform, mode, ...eraseMetadata(platform, mode) }));
  let current = null;
  let busy = null;
  let closed = false;

  function snapshot(job) {
    if (!job) return null;
    const { id, phase, percent, profile, code } = job;
    return { id, profileId: profile.id, platform: profile.platform, mode: profile.mode, phase, percent,
      ...eraseMetadata(profile.platform, profile.mode), ...(phase === 'writing' && job.stage ? { stage: job.stage } : {}),
      ...(phase === 'writing' && validPercent(job.stagePercent) ? { stagePercent: job.stagePercent } : {}),
      ...(code ? { code } : {}), ...(phase === 'written' ? { bootVerified: false } : {}) };
  }
  const status = () => ({ ok: true, available: !closed, profiles: summaries.map(row => ({ ...row })), job: snapshot(current) });

  async function scan(plan, signal) {
    if (signal.aborted) throw issue('MCP_FLASH_RUNNER_STOPPED');
    const value = await adapters.scan(plan, { signal });
    if (signal.aborted) throw issue('MCP_FLASH_RUNNER_STOPPED');
    if (value?.ok !== true || !Number.isSafeInteger(value.flashCount) || value.flashCount < 0 ||
        typeof value.poweredTarget !== 'boolean' || value.flashCount === 0 && value.target != null) {
      throw issue(knownFailure(value?.code, 'MCP_FLASH_USB_UNAVAILABLE'));
    }
    if (value.flashCount > 1) throw issue('MCP_FLASH_TARGET_AMBIGUOUS');
    return value;
  }

  async function waitForPowerCycle(job, plan, signal) {
    job.phase = 'waiting-power-off';
    job.percent = null;
    const offDeadline = now() + powerTimeoutMs;
    for (;;) {
      if (now() >= offDeadline) throw issue('MCP_FLASH_POWER_OFF_TIMEOUT');
      const observed = await scan(plan, signal);
      if (now() >= offDeadline) throw issue('MCP_FLASH_POWER_OFF_TIMEOUT');
      if (observed.flashCount) throw issue('MCP_FLASH_TARGET_PRESENT');
      if (!observed.poweredTarget) break;
      await sleep(pollMs, { signal });
    }
    job.phase = 'waiting-power-on';
    const deadline = now() + powerTimeoutMs;
    for (;;) {
      if (now() >= deadline) throw issue('MCP_FLASH_POWER_ON_TIMEOUT');
      const observed = await scan(plan, signal);
      if (now() >= deadline) throw issue('MCP_FLASH_POWER_ON_TIMEOUT');
      if (observed.flashCount === 1) {
        if (observed.poweredTarget || !targetIdentity(observed.target)) throw issue('MCP_FLASH_TARGET_MISMATCH');
        return { target: observed.target, deadline };
      }
      await sleep(pollMs, { signal });
    }
  }

  async function execute(job) {
    const signal = job.controller.signal;
    let plan;
    try {
      if (signal.aborted) throw issue('MCP_FLASH_RUNNER_STOPPED');
      const updateProgress = phase => value => {
        if (job.phase === phase && validPercent(value) && value >= (job.percent ?? 0)) job.percent = Math.trunc(value);
      };
      const updateWritePercent = updateProgress('writing');
      const updateWriteProgress = (value, details) => {
        if (details?.stage !== 'formatting') updateWritePercent(value);
        if (job.phase !== 'writing' || job.profile.platform !== 'mtk' ||
            details?.stage === 'formatting' && !job.confirmDataErase) return;
        const stage = mtkWriteStages.indexOf(details?.stage);
        if (stage < 0 || stage < mtkWriteStages.indexOf(job.stage)) return;
        if (job.stage !== details.stage) { job.stage = details.stage; job.stagePercent = undefined; }
        if (validPercent(details.stagePercent) && details.stagePercent >= (job.stagePercent ?? 0)) {
          job.stagePercent = Math.trunc(details.stagePercent);
        }
      };
      plan = await adapters.prepare(job.profile, { signal, onProgress: updateProgress('preparing') });
      if (!plan || plan.ok === false) throw issue(knownFailure(plan?.code, 'MCP_FLASH_PREPARATION_FAILED'));
      const { target, deadline } = await waitForPowerCycle(job, plan, signal);
      job.phase = 'checking-target';
      const identity = targetIdentity(target);
      let gating = false;
      let gateError;
      const beforeDispatch = async (confirmed = target) => {
        if (gating || job.dispatched || signal.aborted) return false;
        gating = true;
        try {
          if (now() >= deadline) throw issue('MCP_FLASH_POWER_ON_TIMEOUT');
          const expected = targetIdentity(confirmed);
          if (!expected || expected !== identity && !isRkLoaderTransition(job.profile.platform, target, confirmed))
            throw issue('MCP_FLASH_TARGET_CHANGED');
          const fresh = await scan(plan, signal);
          if (now() >= deadline) throw issue('MCP_FLASH_POWER_ON_TIMEOUT');
          if (fresh.flashCount !== 1 || fresh.poweredTarget || targetIdentity(fresh.target) !== expected) throw issue('MCP_FLASH_TARGET_CHANGED');
          job.dispatched = true;
          job.phase = 'writing';
          job.percent = null;
          return true;
        } catch (error) {
          gateError = error;
          return false;
        }
      };
      const result = await adapters.write(plan, target, { signal, beforeDispatch, onProgress: updateWriteProgress,
        ...(job.confirmDataErase ? { confirmDataErase: true } : {}) });
      if (gateError) throw gateError;
      if (!job.dispatched || result?.transferCompleted !== true) {
        throw issue(knownFailure(result?.code, job.dispatched ? 'MCP_FLASH_TRANSFER_UNCONFIRMED' : 'MCP_FLASH_DISPATCH_UNCONFIRMED'));
      }
      job.phase = 'written';
      job.percent = 100;
    } catch (error) {
      job.phase = 'failed';
      job.code = signal.aborted ? 'MCP_FLASH_RUNNER_STOPPED' : knownFailure(error?.code,
        job.dispatched ? 'MCP_FLASH_TRANSFER_UNCONFIRMED' : 'MCP_FLASH_PREPARATION_FAILED');
    } finally {
      try { await plan?.release?.(); } catch { /* Preserve the transfer result. */ }
    }
  }

  async function start(args) {
    const confirmed = only(args, ['profileId', 'requestId', 'confirmDataErase']) && args.confirmDataErase === true;
    if ((!confirmed && !only(args, ['profileId', 'requestId'])) || typeof args.profileId !== 'string' || !PROFILE_ID.test(args.profileId) ||
        typeof args.requestId !== 'string' || !REQUEST_ID.test(args.requestId)) return fail('MCP_FLASH_INVALID_REQUEST');
    if (closed) return fail('MCP_FLASH_RUNNER_STOPPED');
    if (busy) return fail('MCP_FLASH_BUSY');
    const profile = enrolled.get(args.profileId);
    if (!profile) return fail('MCP_FLASH_PROFILE_UNKNOWN');
    const erasesData = isMcpDataEraseMode(profile.platform, profile.mode);
    if (erasesData && !confirmed) return fail('MCP_FLASH_DATA_ERASE_NOT_CONFIRMED');
    if (!erasesData && confirmed) return fail('MCP_FLASH_INVALID_REQUEST');
    const previous = current;
    const job = { id: randomUUID(), controller: new AbortController(), phase: 'preparing', percent: null, profile,
      confirmDataErase: erasesData && confirmed };
    current = job;
    let done;
    busy = new Promise(resolve => { done = resolve; });
    const releaseSlot = () => { busy = null; done(); };
    let error;
    try {
      if (await reserveRequest(args.requestId.toLowerCase()) !== true) error = 'MCP_FLASH_REPLAY';
    } catch { error = 'MCP_FLASH_JOURNAL_UNAVAILABLE'; }
    if (closed) error = 'MCP_FLASH_RUNNER_STOPPED';
    if (error) {
      current = previous;
      releaseSlot();
      return fail(error);
    }
    const accepted = snapshot(job);
    void execute(job).finally(releaseSlot);
    return { ok: true, job: accepted };
  }

  return {
    status, start,
    whenIdle: () => busy ?? Promise.resolve(),
    dispose() {
      closed = true;
      if (busy && !current?.dispatched) current?.controller.abort();
      return busy ?? Promise.resolve();
    },
  };
}

module.exports = { createFirmwareMcpRunner, validateFirmwareProfiles };
