const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createFirmwareDirectJobs } = require('../electron/lib/firmware-direct-job.cjs');

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(overrides = {}, confirmPlan = async () => true, now = Date.now) {
  const calls = [];
  const input = { platform: 'rk', targetId: 'usb-a', firmwarePath: path.resolve('fixture/update.img'), options: { reboot: false } };
  const receipt = {
    compatible: true,
    target: { id: input.targetId, identity: 'same physical device and connection' },
    firmware: { path: input.firmwarePath, sha256: 'a'.repeat(64) },
    tool: { sha256: 'b'.repeat(64) },
    options: { reboot: false }
  };
  const adapter = {
    prepare: async request => { calls.push(['prepare', request]); return receipt; },
    write: async plan => { calls.push(['write', plan]); return { transferCompleted: true }; },
    ...overrides
  };
  return { input, receipt, calls, jobs: createFirmwareDirectJobs({ adapters: { rk: adapter, mtk: adapter }, confirmPlan, now }) };
}

test('plans require the requested device, verified compatibility and exact file identities', async () => {
  const f = fixture();
  assert.equal((await f.jobs.prepare({ ...f.input, firmwarePath: 'relative.img' })).code, 'invalid-flash-request');
  assert.equal((await f.jobs.prepare({ ...f.input, platform: 'other' })).code, 'invalid-flash-request');
  f.receipt.target.id = 'usb-b';
  assert.equal((await f.jobs.prepare(f.input)).code, 'flash-preflight-not-verified');
  f.receipt.target.id = 'usb-a';
  f.receipt.firmware.sha256 = 'unknown';
  assert.equal((await f.jobs.prepare(f.input)).code, 'flash-preflight-not-verified');
  f.receipt.firmware.sha256 = 'a'.repeat(64);
  f.receipt.compatible = false;
  assert.equal((await f.jobs.prepare(f.input)).code, 'flash-preflight-not-verified');
  assert.equal(f.calls.some(([kind]) => kind === 'write'), false);
});

test('confirmation is a trusted callback, single-use and bound to the original plan', async () => {
  const approvals = [];
  const f = fixture({}, async plan => { approvals.push(plan.options.reboot); plan.options.reboot = true; return true; });
  const ready = await f.jobs.prepare(f.input);
  assert.equal(ready.phase, 'ready');
  ready.plan.options.reboot = true;
  f.input.options.reboot = true;
  assert.equal((await f.jobs.start('some-other-id')).code, 'flash-plan-not-ready');
  assert.deepEqual(approvals, []);
  assert.equal((await f.jobs.start(ready.id)).phase, 'written');
  assert.deepEqual(approvals, [false]);
  assert.equal(f.calls[2][1].options.reboot, false);
  assert.equal((await f.jobs.start(ready.id)).code, 'flash-plan-not-ready');
  assert.deepEqual(f.calls.map(([kind]) => kind), ['prepare', 'prepare', 'write']);
});

test('refused confirmation and stale approval never write', async () => {
  const rejected = fixture({}, async () => false);
  const receipt = await rejected.jobs.prepare(rejected.input);
  assert.equal((await rejected.jobs.start(receipt.id)).phase, 'cancelled');
  assert.deepEqual(rejected.calls.map(([kind]) => kind), ['prepare']);
  let time = 1000;
  const old = fixture({}, async () => { time += 5 * 60 * 1000; return true; }, () => time);
  const ready = await old.jobs.prepare(old.input);
  assert.equal((await old.jobs.start(ready.id)).code, 'plan-expired');
  assert.deepEqual(old.calls.map(([kind]) => kind), ['prepare']);
});

for (const [name, change] of [
  ['physical device identity', value => { value.target.identity = 'changed'; }],
  ['firmware digest', value => { value.firmware.sha256 = 'c'.repeat(64); }],
  ['tool digest', value => { value.tool.sha256 = 'd'.repeat(64); }],
  ['approved options', value => { value.options.reboot = true; }]
]) {
  test(`revalidation rejects changed ${name} before write`, async () => {
    const f = fixture({}, async () => { change(f.receipt); return true; });
    const ready = await f.jobs.prepare(f.input);
    const result = await f.jobs.start(ready.id);
    assert.equal(result.code, 'flash-plan-changed');
    assert.deepEqual(f.calls.map(([kind]) => kind), ['prepare', 'prepare']);
  });
}

test('one job owns the coordinator and can cancel during final checks', async () => {
  const gate = deferred();
  const seen = deferred();
  let prepares = 0;
  let writeCalled = false;
  const f = fixture({
    async prepare(_request, { signal }) {
      if (++prepares === 2) { seen.resolve(signal); await gate.promise; }
      return f.receipt;
    },
    async write() { writeCalled = true; }
  });
  const ready = await f.jobs.prepare(f.input);
  const start = f.jobs.start(ready.id);
  const signal = await seen.promise;
  assert.equal(f.jobs.status().phase, 'checking');
  assert.equal((await f.jobs.prepare({ ...f.input, platform: 'mtk' })).code, 'flash-busy');
  assert.equal((await f.jobs.start(ready.id)).code, 'flash-plan-not-ready');
  assert.deepEqual(f.jobs.cancel(ready.id), { ok: true });
  assert.equal(signal.aborted, true);
  gate.resolve();
  assert.equal((await start).phase, 'cancelled');
  assert.equal(writeCalled, false);
});

test('a running write cannot cancel, stays single-flight and bounds progress', async () => {
  const release = deferred();
  const doingWrite = deferred();
  const f = fixture({
    async write(_plan, { onProgress }) {
      onProgress('invalid');
      onProgress(-1);
      onProgress(42);
      onProgress(20);
      onProgress(120);
      doingWrite.resolve(onProgress);
      return release.promise;
    }
  });
  const ready = await f.jobs.prepare(f.input);
  const start = f.jobs.start(ready.id);
  const progress = await doingWrite.promise;
  assert.equal(f.jobs.status().percent, 42);
  assert.equal(f.jobs.cancel(ready.id).code, 'flash-cannot-cancel-write');
  assert.equal((await f.jobs.prepare(f.input)).code, 'flash-busy');
  progress(100);
  assert.equal(f.jobs.status().phase, 'writing');
  release.resolve({ transferCompleted: false });
  assert.equal((await start).code, 'flash-transfer-unconfirmed');
});

test('confirmed transfer is distinguished from independently verified firmware', async () => {
  const noReadBack = fixture({ verify: async () => { throw Error('device did not reconnect'); } });
  const written = await noReadBack.jobs.start((await noReadBack.jobs.prepare(noReadBack.input)).id);
  assert.equal(written.phase, 'written');
  assert.equal(written.code, 'flash-verification-unavailable');
  let evidenceVerified = false;
  const verified = fixture({
    verify: async (plan, evidence) => {
      evidenceVerified = plan.target.id === 'usb-a' && evidence.transferCompleted === true;
      return { verified: evidenceVerified };
    }
  });
  assert.equal((await verified.jobs.start((await verified.jobs.prepare(verified.input)).id)).phase, 'verified');
  assert.equal(evidenceVerified, true);
});
