const assert = require('node:assert/strict');
const test = require('node:test');
const { setImmediate: flush } = require('node:timers/promises');
const { registerFirmwareDirectWorkspace } = require('../electron/lib/firmware-direct-workspace.cjs');
const { createFirmwareDirectFlow } = require('../electron/lib/firmware-direct-flow.cjs');
const { acceptedFlashProfiles } = require('../electron/lib/firmware-direct-profiles.cjs');
const { reconcileRkTargets } = require('../electron/lib/firmware-direct-targets.cjs');

async function fixture(platform, mode = platform === 'rk' ? 'upgrade' : 'download-only') {
  const handlers = new Map(), frame = {}, owner = {}, history = [], acceptance = [], writes = [];
  const profile = acceptedFlashProfiles.find(item => item.platform === platform && item.mode === mode);
  const file = platform === 'rk' ? 'update.img' : 'flash.xml';
  const source = 'C:/source/' + file, sealed = 'C:/checked/' + file;
  const receipt = path => ({ path, chip: profile.chip, project: profile.project, files: [{ path, identity: 'file' }] });
  const usb = { ok: true, adb: [], rk: [], mtk: [] };
  const counters = { copies: 0, releases: 0, adb: 0, prompts: 0, claims: 0, finished: 0 };
  let tick, settle, changed;
  const quick = async () => receipt(source);
  const api = registerFirmwareDirectWorkspace({ handle: (key, value) => handlers.set(key, value) }, {
    ownerFor: event => event.senderFrame === frame && owner, getOwnerFrame: () => frame,
    isWindows: true, canStart: () => true, toolsIdle: async () => true, toolRoot: async () => 'C:/tool',
    ask: async () => { counters.prompts++; return { response: 0 }; },
    runAdb: async () => { counters.adb++; return { ok: false }; },
    claimStation: () => { counters.claims++; return () => { counters.finished++; }; },
    createFlow: opts => createFirmwareDirectFlow({ ...opts, setTimer: fn => { tick = fn; }, clearTimer() {} }),
    journal: { record: row => history.push(row), acceptance: row => acceptance.push(row) },
    targetProvider: { queryDirectUsb: async () => usb, reconcileRkTargets },
    firmware: {
      prepareRkQuickReview: quick, prepareMtkQuickReview: quick, preflightFirmware: quick,
      stageMtkQuickReview: () => assert.fail('Do not use a single-job file lease'),
      prepareStagedDirectFirmware: async (_platform, path, { expectedSource }) => {
        assert.equal(path, source);
        assert.deepEqual(expectedSource, receipt(source));
        counters.copies++;
        return { firmware: { ...receipt(sealed), sha256: 'a'.repeat(64), contentSha256: platform === 'rk' ? 'b'.repeat(64) : undefined },
          release: () => { counters.releases++; } };
      },
      revalidateDirectFirmware: async item => item.path !== changed,
    },
    backend: {
      inspect: async () => ({ ok: true, tool: { version: profile.toolVersion } }),
      listRk: async () => ({ ok: true, devices: usb.rk }),
      prepareRk: async ({ target, beforeRamBoot }) => ({ ok: await beforeRamBoot(), target }),
      async write(request, ctx) {
        if (!await ctx.beforeDispatch()) return { transferCompleted: false, code: 'flash-plan-changed' };
        writes.push(request);
        ctx.onReady?.({ timeoutMs: 3000 });
        ctx.onProgress(10); ctx.onProgress(20);
        return new Promise(resolve => { settle = resolve; });
      },
    },
  });
  const call = (verb, payload, click) => handlers.get('firmware:direct:' + verb)({ senderFrame: frame }, platform, payload, click);
  const firmwareId = api.rememberFile(platform, source, frame);
  assert.equal((await call('validate-file', { firmwareId })).ok, true);
  const arm = (previousJobId, batchSize = 2, patch) => {
    const request = { mode, firmwareId, coldStart: true, batchSize, ...(previousJobId ? { previousJobId } : {}) };
    return call('arm', request, patch === null ? undefined : { ...request, platform, file, board: profile.board, ...patch });
  };
  async function power(serial) {
    if (platform === 'rk') {
      usb.rk = [{ vid: '2207', pid: '350e', serial, location: 'PCIROOT(0)#USBROOT(0)#USB(2)', locationId: '10',
        identity: 'fixture', instanceId: 'USB\\VID_2207&PID_350E\\FIXTURE', mode: 'loader' }];
      tick();
    }
    await flush();
  }
  return { api, arm, power, history, writes, call, usb, acceptance, counters, firmwareId, file,
    replace: () => api.rememberFile(platform, source, frame),
    change: original => { changed = original ? source : sealed; },
    state: () => call('state'),
    finish: async (transferCompleted = true) => { settle({ transferCompleted }); await flush(); },
    unplug: async jobId => { usb.rk = []; await call('acceptance', { action: 'cancel', jobId }); await flush(); },
  };
}

for (const platform of ['rk', 'mtk']) test(platform + ' automatically prepares the same sealed package but never rearms on reboot', async () => {
  const f = await fixture(platform);
  const first = await f.arm();
  assert.equal(first.batch.phase, 'running');
  await flush();
  await f.power('DEVICE-A');
  assert.equal(f.writes.length, 1);
  await f.finish();
  const state = await f.state();
  assert.equal(state.job.phase, 'written');
  assert.equal(state.batch.phase, 'ready');
  assert.equal(state.batch.completed, 1);
  assert.equal(state.acceptanceBusy, true);
  assert.equal((await f.arm(first.job.id)).code, 'flash-busy');
  assert.equal(f.api.mcpSnapshot(platform).batch, undefined);
  await f.unplug(first.job.id);
  await f.power('DEVICE-A');
  assert.equal(f.writes.length, 1);
  await f.unplug(first.job.id);
  assert.equal((await f.arm(first.job.id, 3)).code, 'flash-plan-changed');
  assert.equal((await f.arm(first.job.id, 2, null)).code, 'flash-invalid-request');
  assert.equal((await f.arm(first.job.id, 2, { previousJobId: undefined })).code, 'flash-invalid-request');
  const next = await f.arm(first.job.id);
  assert.notEqual(first.job.id, next.job.id);
  assert.equal((await f.arm(first.job.id)).ok, false);
  await flush();
  await f.power('DEVICE-B');
  assert.equal(f.writes.length, 2);
  assert.equal(f.writes[0].firmware, f.writes[1].firmware);
  if (platform === 'mtk') {
    for (const transfer of f.writes) assert.deepEqual(transfer.options.protectedFiles, [transfer.firmware.path]);
  }
  await f.finish();
  await f.unplug(next.job.id);
  assert.equal((await f.state()).batch.phase, 'completed');
  assert.equal((await f.state()).batch.completed, 2);
  assert.equal((await f.arm(next.job.id)).ok, false);
  assert.deepEqual(f.counters, { copies: 1, releases: 1, adb: 0, prompts: 0, claims: 2, finished: 2 });
  assert.deepEqual(f.history.filter(row => row.phase === 'written').map(row => row.batchIndex), [1, 2]);
  assert.ok(f.history.every(row => row.batchSize === 2 && row.fileName === f.file && !row.path && !row.filePath));
  assert.equal(f.history.filter(row => row.phase === 'writing').length, 2);
  assert.equal(f.history.filter(row => row.endedAt).length, 2);
  assert.ok(f.acceptance.length);
});

test('only a batch-specific trusted click can authorize a finite, non-format session', async () => {
  const f = await fixture('mtk');
  for (const size of [1, 100, -1, 2.5, '2', Infinity]) assert.equal((await f.arm(null, size)).ok, false);
  for (const patch of [null, { batchSize: undefined }, { batchSize: 3 }, { board: 'other' }, { file: 'else' }]) {
    assert.equal((await f.arm(null, 2, patch)).ok, false);
  }
  const format = await fixture('mtk', 'format-all-download');
  assert.equal((await format.arm()).ok, false);
  assert.equal(f.writes.length + format.writes.length, 0);
  assert.equal(f.history.length + format.history.length, 0);
});

test('an already written RK serial cannot be armed a second time after a confirmed changeover', async () => {
  const f = await fixture('rk');
  const { job } = await f.arm();
  await flush();
  await f.power('DEVICE-A');
  await f.finish();
  await f.unplug(job.id);
  assert.equal((await f.arm(job.id)).ok, true);
  await flush();
  await f.power('device-a');
  const { batch } = await f.state();
  assert.equal(batch.phase, 'failed');
  assert.equal(batch.code, 'flash-rk-auto-target-unconfirmed');
  assert.equal(f.writes.length, 1);
  assert.equal(f.counters.releases, 1);
});

test('a protected MTK write keeps the seal when the user stops the batch', async () => {
  const f = await fixture('mtk', 'firmware-upgrade');
  const first = await f.arm(null, 3);
  await flush();
  await f.finish();
  await f.unplug(first.job.id);
  const { job } = await f.arm(first.job.id, 3);
  await flush();
  assert.equal((await f.call('cancel', job.id)).ok, false);
  assert.equal((await f.call('stop-batch', first.job.id)).ok, false);
  const stopped = await f.call('stop-batch', job.id);
  assert.equal(stopped.job.phase, 'writing');
  assert.equal(stopped.batch.phase, 'stopped');
  assert.equal(f.counters.releases, 0);
  await f.finish();
  await f.unplug(job.id);
  assert.equal((await f.state()).batch.completed, 2);
  assert.equal(f.counters.releases, 1);
  assert.equal((await f.arm(job.id, 3)).ok, false);
});

test('failed or cancelled writes never advance and cannot be resumed', async () => {
  const f = await fixture('mtk');
  const { job } = await f.arm();
  await flush();
  await f.finish(false);
  assert.equal((await f.state()).batch.phase, 'failed');
  assert.equal((await f.state()).batch.completed, 0);
  assert.equal((await f.arm(job.id)).ok, false);
  assert.equal(f.counters.releases, 1);
  const waiting = await fixture('rk');
  const pending = await waiting.arm();
  await flush();
  assert.equal((await waiting.call('stop-batch', pending.job.id)).job.phase, 'cancelled');
  await waiting.power('LATE');
  assert.equal(waiting.writes.length, 0);
  assert.equal(waiting.counters.releases, 1);
});

test('source or seal changes during automatic preparation stop the batch without rewriting the vendor verdict', async () => {
  for (const original of [true, false]) {
    const f = await fixture('mtk');
    const { job } = await f.arm();
    await flush();
    f.change(original);
    await f.finish();
    await f.unplug(job.id);
    const state = await f.state();
    assert.equal(state.job.phase, 'written');
    assert.equal(state.batch.phase, 'failed');
    assert.equal(state.batch.code, 'flash-firmware-changed');
    assert.equal((await f.arm(job.id)).ok, false);
    assert.equal(f.counters.releases, 1);
  }
});

test('selection replacement, exit, or stopping between jobs release the copy and revoke continuation', async () => {
  for (const action of ['replace', 'exit', 'stop']) {
    const f = await fixture('mtk');
    const { job } = await f.arm();
    await flush();
    await f.finish();
    await f.unplug(job.id);
    if (action === 'replace') f.replace();
    if (action === 'exit') f.api.cancelPending();
    if (action === 'stop') await f.call('stop-batch', job.id);
    assert.equal((await f.arm(job.id)).ok, false);
    assert.equal(f.counters.releases, 1);
  }
});

test('a powered board at startup prevents dispatch and records a preparation failure', async () => {
  const f = await fixture('mtk');
  f.usb.adb.push({ vid: '0e8d', location: 'attached' });
  await f.arm();
  await flush();
  assert.deepEqual(f.history.map(row => row.phase), ['preparing', 'failed']);
  assert.equal(f.history[1].code, 'flash-mtk-auto-target-present');
  assert.ok(f.history[1].endedAt >= f.history[0].startedAt);
  assert.equal(f.writes.length, 0);
});

test('a dormant changeover expires and cannot be replayed from an old tab', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
  const f = await fixture('mtk');
  const { job } = await f.arm();
  await flush();
  await f.finish();
  await f.unplug(job.id);
  t.mock.timers.tick(300001);
  assert.equal((await f.arm(job.id)).ok, false);
  const state = await f.state();
  assert.equal(state.batch.phase, 'stopped');
  assert.equal(state.batch.code, 'flash-wait-expired');
  assert.equal(f.counters.releases, 1);
});
