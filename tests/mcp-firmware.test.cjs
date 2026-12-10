const test = require('node:test');
const assert = require('node:assert/strict');
const { createFirmwareReader } = require('../electron/lib/mcp-firmware.cjs');
const { validateFirmwareProfiles } = require('../electron/lib/firmware-mcp-runner.cjs');

const now = Date.UTC(2026, 11, 8);
const raw = (platform, job) => ({ supported: true, powerOnOnly: true, modes: platform === 'rk' ? ['upgrade'] : ['download-only'],
  tool: 'ready', busy: true, selection: { state: 'checked' }, job: { platform, ...job } });
const readOne = (platform, snapshot) => createFirmwareReader(() => snapshot, () => now)
  .call('firmware_status', { platform }).platforms[0];

test('reports unattended formatting with explicit erase requirements instead of unconditional approval', () => {
  const mtkModes = ['download-only', 'firmware-upgrade', 'format-all-download'];
  const status = readOne('mtk', { ...raw('mtk', null), modes: mtkModes });
  assert.deepEqual(status.supportedModes, mtkModes);
  assert.equal(status.supportedModesScope, 'desktop-profile');
  assert.deepEqual(status.desktopProfileModes, mtkModes);
  assert.deepEqual(status.unattendedMcpModes, mtkModes);
  assert.deepEqual(status.modeRestrictions, [{ mode: 'format-all-download', reason: 'requires-explicit-data-erase-approval',
    erasesData: true, profileFlag: 'allowDataErase', requestFlag: 'confirmDataErase' }]);
  const rk = readOne('rk', raw('rk', null));
  assert.deepEqual(rk.desktopProfileModes, ['upgrade']);
  assert.deepEqual(rk.unattendedMcpModes, ['upgrade']);
  assert.deepEqual(rk.modeRestrictions, []);

  const profile = { id: 'mtk-fixture', platform: 'mtk', firmwarePath: 'C:/bench/flash.xml', sha256: 'a'.repeat(64),
    toolRoot: 'C:/bench/tools', targetSerial: 'BENCH-TEST-1', exclusiveUsb: true };
  assert.equal(validateFirmwareProfiles([{ ...profile, mode: 'firmware-upgrade' }])[0].mode, 'firmware-upgrade');
  const formatProfile = { ...profile, mode: 'format-all-download' };
  for (const invalid of [formatProfile, { ...formatProfile, allowDataErase: false }, { ...formatProfile, allowDataErase: 'true' },
    { ...profile, mode: 'firmware-upgrade', allowDataErase: true }]) {
    assert.throws(() => validateFirmwareProfiles([invalid]), { code: 'MCP_FLASH_PROFILES_INVALID' });
  }
  assert.equal(validateFirmwareProfiles([{ ...formatProfile, allowDataErase: true }])[0].allowDataErase, true);
});

test('reports only the matching platform ready stage under current deadline and no blocking code', () => {
  for (const [platform, phase] of [['rk', 'waiting'], ['mtk', 'armed']]) {
    const current = { phase, autoPowerOn: true, deadline: now + 100 };
    const ready = readOne(platform, raw(platform, current));
    assert.equal(ready.job.waitingForPower, true);
    assert.match(ready.nextAction, /当前界面/);
    for (const change of [{ phase: 'preparing' }, { deadline: now }, { deadline: undefined },
      { autoPowerOn: false }, { code: 'flash-usb-unavailable' }, { code: 'unrecognized' }]) {
      assert.equal(readOne(platform, raw(platform, { ...current, ...change })).job.waitingForPower, false);
    }
    const expired = readOne(platform, raw(platform, { ...current, deadline: now - 1 }));
    assert.match(expired.nextAction, /到期/);
  }
});

test('keeps device writing and writes completed separate, never leaks IDs and marks a prior selection', () => {
  const job = { phase: 'writing', progressStage: 'formatting', percent: -1, stagePercent: 27.4,
    id: 'private-id', targetLabel: 'private-target', candidates: [{ id: 'private-usb' }], deadline: now + 1000 };
  const active = readOne('mtk', raw('mtk', job));
  assert.equal(active.job.percent, null);
  assert.equal(active.job.stagePercent, 27);
  assert.equal(active.job.writeCompleted, false);
  assert.match(active.nextAction, /原 USB/);
  assert.doesNotMatch(JSON.stringify(active), /private-/);
  const written = { ...raw('mtk', { ...job, phase: 'written' }), busy: false };
  const done = readOne('mtk', written);
  assert.deepEqual([done.job.percent, done.job.writeCompleted, done.job.bootVerified], [100, true, false]);
  assert.match(done.nextAction, /启动未验证/);
  const switched = readOne('mtk', { ...written, selection: { state: 'selected' }, jobMatchesSelection: false });
  assert.equal(switched.jobMatchesSelection, false);
  assert.match(switched.nextAction, /完成固件核对/);
});

test('validates all input before reading; a missed or stale driver observation cannot become ready', () => {
  let reads = 0;
  const reader = createFirmwareReader(() => { reads++; return null; }, () => now);
  for (const args of [null, [], { platform: 'x86' }, { filePath: 'ignore' }, { start: true }]) {
    assert.equal(reader.call('firmware_status', args).code, 'FIRMWARE_INVALID_ARGUMENT');
  }
  assert.equal(reads, 0);
  assert.equal(reader.call('firmware_status').platforms.length, 2);
  assert.equal(reads, 2);
  const snapshot = { supported: true, tool: 'unknown', selection: { state: 'checked' } };
  assert.equal(readOne('rk', { ...snapshot, driver: { state: 'installed', observedAt: now - 60_001 } }).driver.state, 'unknown');
  assert.equal(readOne('rk', { ...snapshot, driver: { state: 'installed', observedAt: now - 1 } }).driver.state, 'installed');
});
