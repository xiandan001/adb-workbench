const test = require('node:test');
const assert = require('node:assert/strict');
const { createFirmwareMcpRunner, validateFirmwareProfiles } = require('../electron/lib/firmware-mcp-runner.cjs');

const rk = { id: 'rk-test', platform: 'rk', mode: 'upgrade', firmwarePath: 'C:\\approved\\rk.img',
  toolRoot: 'C:\\vendor\\rk', sha256: 'a'.repeat(64), targetSerial: 'UNIT-RK', exclusiveUsb: true };
const mtk = { ...rk, id: 'mtk-test', platform: 'mtk', mode: 'download-only',
  firmwarePath: 'C:\\approved\\mtk.xml', targetSerial: 'UNIT-MTK' };
const format = { ...mtk, id: 'mtk-format', mode: 'format-all-download', allowDataErase: true };
const requestId = suffix => '8a62e395-541a-479e-952f-00000000000' + suffix;
const off = { ok: true, poweredTarget: false, flashCount: 0, target: null };
const on = { ...off, poweredTarget: true };
const target = { identity: 'serial-and-port', port: 'COM4', location: 'usb-root-1' };
const attached = { ...off, flashCount: 1, target };

function bench({ profiles = [rk, mtk], rows = [on, off, attached, attached], reserveRequest, write, prepare } = {}) {
  let now = 1_000, last;
  const transfers = [], phases = [], releases = [], prepared = [];
  const scanInput = [...rows];
  const runner = createFirmwareMcpRunner({ profiles, reserveRequest, now: () => now,
    powerTimeoutMs: 100, pollMs: 25, async sleep(ms) { now += ms; }, adapters: {
      async prepare(profile, { onProgress }) {
        prepared.push(profile.id);
        onProgress(30);
        if (prepare) return prepare(profile);
        return { ok: true, profile, release: () => releases.push(profile.id) };
      },
      async scan() {
        phases.push(runner.status().job.phase);
        if (scanInput.length) last = scanInput.shift();
        return last;
      },
      async write(plan, device, { beforeDispatch, onProgress, confirmDataErase }) {
        if (write) return write(beforeDispatch, plan, device, confirmDataErase, onProgress);
        if (!await beforeDispatch()) return { transferCompleted: false, code: 'flash-plan-changed' };
        transfers.push([plan.profile.platform, device.identity]);
        onProgress(48);
        return { transferCompleted: true };
      },
    },
  });
  return { runner, transfers, phases, releases, prepared };
}

test('one operation each for enrolled RK and MTK after observed power off and on, never leaks paths', async () => {
  for (const profile of [rk, mtk]) {
    const f = bench();
    const started = await f.runner.start({ profileId: profile.id, requestId: requestId('1') });
    assert.equal(started.ok, true);
    assert.equal(started.job.phase, 'preparing');
    await f.runner.whenIdle();
    const status = f.runner.status();
    assert.equal(status.job.phase, 'written');
    assert.equal(status.job.percent, 100);
    assert.equal(status.job.bootVerified, false);
    assert.ok(f.phases.includes('waiting-power-off'));
    assert.ok(f.phases.includes('waiting-power-on'));
    assert.deepEqual(f.releases, [profile.id]);
    assert.deepEqual(f.transfers, [[profile.platform, target.identity]]);
    assert.doesNotMatch(JSON.stringify(status), /UNIT-|approved|serial-and-port|COM4|usb-root|vendor/);
  }
});

test('rejects invalid, foreign and ambiguous-inventory requests without dispatch, and fails target drift', async () => {
  for (const [rows, code] of [
    [[attached], 'MCP_FLASH_TARGET_PRESENT'],
    [[off, { ...attached, flashCount: 2 }], 'MCP_FLASH_TARGET_AMBIGUOUS'],
    [[off, { ...attached, target: null }], 'MCP_FLASH_TARGET_MISMATCH'],
    [[off, attached, { ...attached, target: { ...target, port: 'COM5' } }], 'MCP_FLASH_TARGET_CHANGED'],
    [[off], 'MCP_FLASH_POWER_ON_TIMEOUT'],
    [[on], 'MCP_FLASH_POWER_OFF_TIMEOUT'],
  ]) {
    const f = bench({ rows });
    assert.equal((await f.runner.start({ profileId: 'rk-test', requestId: requestId('2'), port: 'COM9' })).ok, false);
    assert.equal((await f.runner.start({ profileId: 'unapproved', requestId: requestId('2') })).ok, false);
    assert.equal((await f.runner.start({ profileId: 'rk-test', requestId: requestId('2') })).ok, true);
    await f.runner.whenIdle();
    assert.equal(f.runner.status().job.phase, 'failed');
    assert.equal(f.runner.status().job.code, code);
    assert.deepEqual(f.transfers, []);
    assert.deepEqual(f.releases, ['rk-test']);
  }
});

test('single reserved slot, persistent replay gate, and no hardware before asynchronous reservation', async () => {
  let grant;
  const reserve = new Promise(resolve => { grant = resolve; });
  const f = bench({ reserveRequest: () => reserve });
  const begun = f.runner.start({ profileId: 'rk-test', requestId: requestId('3') });
  assert.equal((await f.runner.start({ profileId: 'mtk-test', requestId: requestId('4') })).code, 'MCP_FLASH_BUSY');
  assert.deepEqual(f.prepared, []);
  grant(false);
  assert.equal((await begun).code, 'MCP_FLASH_REPLAY');
  await f.runner.whenIdle();
  assert.equal(f.runner.status().job, null);
  assert.deepEqual(f.prepared, []);
  const g = bench();
  assert.equal((await g.runner.start({ profileId: 'rk-test', requestId: requestId('4') })).ok, true);
  await g.runner.whenIdle();
  assert.equal((await g.runner.start({ profileId: 'mtk-test', requestId: requestId('4').toUpperCase() })).code, 'MCP_FLASH_REPLAY');
});

test('shutdown aborts before dispatch, never aborts after dispatch, and waits for cleanup', async () => {
  let ready;
  const waitPrepare = new Promise(resolve => { ready = resolve; });
  const f = bench({ prepare: () => waitPrepare });
  await f.runner.start({ profileId: 'rk-test', requestId: requestId('5') });
  const stopped = f.runner.dispose();
  ready({ ok: true, release() {} });
  await stopped;
  assert.equal(f.runner.status().job.phase, 'failed');
  assert.deepEqual(f.transfers, []);
  assert.equal((await f.runner.start({ profileId: 'mtk-test', requestId: requestId('6') })).code, 'MCP_FLASH_RUNNER_STOPPED');
  let confirmWrite;
  const dispatched = new Promise(resolve => { confirmWrite = resolve; });
  let finish;
  const waitWrite = new Promise(resolve => { finish = resolve; });
  const g = bench({ write: async beforeDispatch => {
    assert.equal(await beforeDispatch(), true);
    confirmWrite();
    return waitWrite;
  } });
  await g.runner.start({ profileId: 'mtk-test', requestId: requestId('7') });
  await dispatched;
  const closing = g.runner.dispose();
  assert.equal(g.runner.status().job.phase, 'writing');
  finish({ transferCompleted: true });
  await closing;
  assert.equal(g.runner.status().job.phase, 'written');
  assert.deepEqual(g.releases, ['mtk-test']);
});

test('cannot report success without dispatch authorization; protects request and enrollment fields', async () => {
  const f = bench({ write: () => ({ transferCompleted: true }) });
  await f.runner.start({ profileId: 'rk-test', requestId: requestId('8') });
  await f.runner.whenIdle();
  assert.equal(f.runner.status().job.code, 'MCP_FLASH_DISPATCH_UNCONFIRMED');
  const got = validateFirmwareProfiles([rk, mtk]);
  assert.equal(got.length, 2);
  for (const v of [[rk, rk], [{ ...rk, exclusiveUsb: false }], [{ ...rk, firmwarePath: 'C:\\work\\..\\x.img' }],
    [{ ...rk, firmwarePath: '\\\\server\\x.img' }], [{ ...mtk, mode: 'format-all-download' }], [{ ...mtk, hash: 'x' }]]) {
    assert.throws(() => validateFirmwareProfiles(v), /MCP_FLASH_PROFILES_INVALID/);
  }
});

test('format enrollment and the exact request both require literal erase consent before reserving or touching hardware', async () => {
  for (const candidate of [{ ...format, allowDataErase: false }, { ...format, allowDataErase: 'true' },
    { ...mtk, allowDataErase: true }, { ...rk, allowDataErase: true }, { ...format, platform: 'rk', firmwarePath: rk.firmwarePath }]) {
    assert.throws(() => validateFirmwareProfiles([candidate]), /MCP_FLASH_PROFILES_INVALID/);
  }
  let reserves = 0, launches = 0;
  const f = bench({ profiles: [format, mtk, rk],
    reserveRequest() { reserves++; return true; },
    async write(beforeDispatch, plan, device, confirmDataErase, onProgress) {
      assert.equal(plan.profile.mode, 'format-all-download');
      assert.equal(plan.profile.allowDataErase, true);
      assert.equal(confirmDataErase, true);
      assert.equal(device.port, 'COM4');
      assert.equal(await beforeDispatch(), true);
      assert.equal(await beforeDispatch(), false);
      onProgress(null, { stage: 'formatting', stagePercent: 31.6 });
      onProgress(null, { stage: 'formatting', stagePercent: 10 });
      onProgress(null, { stage: 'formatting', stagePercent: 101 });
      onProgress(80, { stage: 'formatting' });
      const formatting = f.runner.status().job;
      assert.equal(formatting.stage, 'formatting');
      assert.equal(formatting.stagePercent, 31);
      assert.equal(formatting.percent, null);
      onProgress(null, { stage: 'writing' });
      onProgress(null, { stage: 'formatting', stagePercent: 100 });
      const writing = f.runner.status().job;
      assert.equal(writing.stage, 'writing');
      assert.equal(writing.percent, null);
      assert.equal(Object.hasOwn(writing, 'stagePercent'), false);
      launches++;
      return { transferCompleted: true };
    },
  });
  assert.deepEqual(f.runner.status().profiles, [
    { id: format.id, platform: 'mtk', mode: 'format-all-download', erasesData: true },
    { id: mtk.id, platform: 'mtk', mode: 'download-only' },
    { id: rk.id, platform: 'rk', mode: 'upgrade' },
  ]);
  const request = { profileId: format.id, requestId: requestId('a') };
  assert.equal((await f.runner.start(request)).code, 'MCP_FLASH_DATA_ERASE_NOT_CONFIRMED');
  for (const confirmDataErase of [false, 'true', 1]) {
    assert.equal((await f.runner.start({ ...request, confirmDataErase })).code, 'MCP_FLASH_INVALID_REQUEST');
  }
  assert.equal((await f.runner.start({ ...request, profileId: mtk.id, confirmDataErase: true })).code, 'MCP_FLASH_INVALID_REQUEST');
  assert.equal(reserves, 0);
  assert.deepEqual(f.prepared, []);
  assert.deepEqual(f.phases, []);
  const started = await f.runner.start({ ...request, confirmDataErase: true });
  assert.equal(started.job.erasesData, true);
  await f.runner.whenIdle();
  assert.equal(f.runner.status().job.phase, 'written');
  assert.equal(Object.hasOwn(f.runner.status().job, 'stage'), false);
  assert.equal(reserves, 1);
  assert.equal(launches, 1);
});

test('only an RK loader transition can change the selector, with the same serial, physical location and fresh loader identity', async () => {
  const maskrom = { identity: 'rk-maskrom', mode: 'maskrom', serial: 'UNIT-RK', location: 'usb-root-1', vid: '2207', pid: '350e', locationId: '1' };
  const loader = { ...maskrom, identity: 'rk-loader', mode: 'loader', locationId: '2', serial: 'UNIT-RK' };
  for (const [profileId, confirmed, observed, ok] of [
    ['rk-test', loader, loader, true],
    ['mtk-test', loader, loader, false],
    ['rk-test', { ...loader, location: 'usb-root-2' }, { ...loader, location: 'usb-root-2' }, false],
    ['rk-test', { ...loader, serial: 'OTHER' }, { ...loader, serial: 'OTHER' }, false],
    ['rk-test', loader, { ...loader, locationId: '3' }, false],
  ]) {
    const f = bench({ rows: [off, { ...attached, target: maskrom }, { ...attached, target: observed }],
      async write(beforeDispatch) {
        return await beforeDispatch(confirmed) ? { transferCompleted: true } : { transferCompleted: false };
      },
    });
    assert.equal((await f.runner.start({ profileId, requestId: requestId('9') })).ok, true);
    await f.runner.whenIdle();
    assert.equal(f.runner.status().job.phase, ok ? 'written' : 'failed');
    if (!ok) assert.equal(f.runner.status().job.code, 'MCP_FLASH_TARGET_CHANGED');
  }
});
