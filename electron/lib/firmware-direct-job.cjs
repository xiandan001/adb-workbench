const { randomUUID } = require('node:crypto');
const { isAbsolute } = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const approvalWindowMs = 5 * 60 * 1000;
const terminal = new Set(['cancelled', 'failed', 'written', 'verified']);
const sha256 = value => typeof value === 'string' && /^[a-f\d]{64}$/i.test(value);
const nonempty = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\x00-\x1f]/.test(value);
const localPath = value => nonempty(value) && isAbsolute(value) && !/^[\\/]{2}/.test(value);
const failed = code => ({ ok: false, code });

function usablePlan(plan, request) {
  return plan?.compatible === true && plan.target?.id === request.targetId &&
    nonempty(plan.target.identity) && localPath(plan.firmware?.path) &&
    sha256(plan.firmware.sha256) && sha256(plan.tool?.sha256);
}

// This coordinator is main-process only. Adapters must verify a physical
// target, board compatibility and local firmware and tool identity in prepare.
function createFirmwareDirectJobs({ adapters, confirmPlan, now = Date.now, claimStation }) {
  let current = null;

  function finish(job, phase, code) {
    job.finishStation?.(phase,code==='flash-transfer-unconfirmed');
    job.finishStation=null;
    Object.assign(job, { phase, code, request: null, plan: null });
    return snapshot(job);
  }

  function snapshot(job) {
    const { id, platform, phase, percent, code } = job;
    return { ok: phase !== 'failed' && phase !== 'cancelled', id, platform, phase, percent, ...(code ? { code } : {}) };
  }

  function expireReady() {
    if (current?.phase === 'ready' && now() >= current.expiresAt) finish(current, 'cancelled', 'plan-expired');
  }

  async function readPlan(job, adapter) {
    const plan = structuredClone(await adapter.prepare(structuredClone(job.request), { signal: job.controller.signal }));
    return usablePlan(plan, job.request) ? plan : null;
  }

  async function prepare({ platform, targetId, firmwarePath, options } = {}) {
    expireReady();
    if (current && !terminal.has(current.phase)) return failed('flash-busy');
    if ((platform !== 'rk' && platform !== 'mtk') || !nonempty(targetId) || !localPath(firmwarePath)) return failed('invalid-flash-request');
    const adapter = adapters?.[platform];
    if (typeof adapter?.prepare !== 'function' || typeof adapter.write !== 'function' || typeof confirmPlan !== 'function') {
      return failed('flash-adapter-unavailable');
    }
    const job = { id: randomUUID(), platform, phase: 'preparing', percent: null, controller: new AbortController() };
    current = job;
    try {
      job.request = structuredClone({ platform, targetId, firmwarePath, options });
      job.plan = await readPlan(job, adapter);
      if (job.controller.signal.aborted) return finish(job, 'cancelled', 'flash-cancelled');
      if (!job.plan) return finish(job, 'failed', 'flash-preflight-not-verified');
      job.phase = 'ready';
      job.expiresAt = now() + approvalWindowMs;
      return { ...snapshot(job), plan: structuredClone(job.plan), expiresAt: job.expiresAt };
    } catch {
      return finish(job, job.controller.signal.aborted ? 'cancelled' : 'failed',
        job.controller.signal.aborted ? 'flash-cancelled' : 'flash-preflight-failed');
    }
  }

  async function start(id) {
    expireReady();
    const job = current;
    if (!job || job.id !== id || job.phase !== 'ready') return failed('flash-plan-not-ready');
    const adapter = adapters[job.platform];
    const signal = job.controller.signal;
    try {
      job.phase = 'confirming';
      const approved = await confirmPlan(structuredClone(job.plan), { signal });
      if (signal.aborted || approved !== true) return finish(job, 'cancelled', 'flash-cancelled');
      if (now() >= job.expiresAt) return finish(job, 'cancelled', 'plan-expired');
      job.phase = 'checking';
      const fresh = await readPlan(job, adapter);
      if (signal.aborted) return finish(job, 'cancelled', 'flash-cancelled');
      if (now() >= job.expiresAt) return finish(job, 'cancelled', 'plan-expired');
      if (!isDeepStrictEqual(fresh, job.plan)) return finish(job, 'failed', 'flash-plan-changed');
      if (claimStation) {
        job.finishStation=claimStation(job);
        if (!job.finishStation) return finish(job, 'failed', 'flash-busy');
      }
      job.phase = 'writing';
      const result = await adapter.write(fresh, { onProgress: percent => {
        if (job.phase === 'writing' && Number.isFinite(percent) && percent >= (job.percent ?? 0) && percent <= 100) job.percent = percent;
      } });
      if (result?.transferCompleted !== true) return finish(job, 'failed', 'flash-transfer-unconfirmed');
      return await verify(job, adapter, fresh, result);
    } catch {
      if (signal.aborted) return finish(job, 'cancelled', 'flash-cancelled');
      return finish(job, 'failed', job.phase === 'writing' ? 'flash-transfer-unconfirmed' : 'flash-preflight-failed');
    }
  }

  async function verify(job, adapter, plan, result) {
    job.phase = 'verifying';
    try {
      if ((await adapter.verify?.(plan, result))?.verified === true) return finish(job, 'verified');
    } catch { /* The transfer result remains available even if the device cannot be read back. */ }
    return finish(job, 'written', 'flash-verification-unavailable');
  }

  function cancel(id) {
    const job = current;
    if (!job || job.id !== id || terminal.has(job.phase)) return failed('flash-plan-not-ready');
    if (job.phase === 'writing' || job.phase === 'verifying') return failed('flash-cannot-cancel-write');
    job.controller.abort();
    if (job.phase === 'ready') finish(job, 'cancelled', 'flash-cancelled');
    return { ok: true };
  }

  function status() {
    expireReady();
    return current ? snapshot(current) : null;
  }

  return { prepare, start, cancel, status };
}

module.exports = { createFirmwareDirectJobs };
