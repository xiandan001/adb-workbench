'use strict';
const { resolve } = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHeadlessFirmwareAdapters } = require('../electron/lib/firmware-mcp-adapters.cjs');
const { acceptedFlashProfiles } = require('../electron/lib/firmware-direct-profiles.cjs');
const { buildMtkFlashArgs } = require('../electron/lib/firmware-direct-mtk.cjs');
const pnpLocation = 'PCIROOT(0)#USBROOT(0)#USB(3)';
const imageSha = 'a'.repeat(64), packageSha = 'b'.repeat(64);
const empty = () => ({ ok: true, rk: [], mtk: [], adb: [] });

function fixture(platform = 'mtk') {
  const mode = platform === 'rk' ? 'upgrade' : 'download-only';
  const approved = acceptedFlashProfiles.find(item => item.platform === platform && item.mode === mode);
  const profile = { id: 'station', platform, mode, exclusiveUsb: true, firmwarePath: resolve('fake-firmware'),
    toolRoot: resolve('trusted-tools'), sha256: platform === 'rk' ? imageSha : packageSha, targetSerial: 'Bench-123' };
  const row = { vid: approved.usb.vid, pid: approved.usb.pid, identity: 'approved-arrival', serial: 'BENCH-123',
    location: pnpLocation, instanceId: 'fixture', ...(platform === 'mtk' ? { stage: 'preloader', port: 'COM7' } : {}) };
  const receipt = { chip: approved.chip, project: approved.project, sha256: packageSha,
    ...(platform === 'rk' ? { contentSha256: imageSha } : {}), files: [{}] };
  const state = { device: { ...empty(), [platform]: [row] }, vendorId: '31', vendorSerial: row.serial,
    mode: 'loader', idle: true, revalidates: true, dispatched: 0, reads: 0, prepares: 0, released: 0, attempted: null };
  const backend = {
    inspect: async () => ({ ok: true, tool: { version: approved.toolVersion } }),
    listRk: async () => ({ ok: true, devices: [{ mode: state.mode, locationId: state.vendorId, vendorSerial: state.vendorSerial }] }),
    async prepareRk({ target, scanTarget, beforeRamBoot }) {
      assert.ok(await beforeRamBoot(target), 'RAM boot gate checks the initial exact target');
      state.vendorId = '32'; state.device = { ...empty(), rk: [{ ...row, identity: 'loader-arrival' }] };
      if (state.rkReplaced) state.device.rk[0].serial = 'Other-456';
      const next = await scanTarget();
      return next ? { ok: true, target: next } : { ok: false, code: 'flash-rk-storage-unverified' };
    },
    async write(request, { beforeDispatch }) {
      state.attempted = request;
      if (state.beforeVendor) state.beforeVendor();
      if (!await beforeDispatch()) return { transferCompleted: false, code: 'flash-plan-changed' };
      state.dispatched++;
      return { transferCompleted: true };
    },
  };
  const adapter = createHeadlessFirmwareAdapters({
    backend, toolsIdle: async () => state.idle, revalidate: async () => state.revalidates,
    usb: async () => { state.reads++; return state.device; },
    reconcileRk: ([native], [vendor]) => [{ ...native, ...vendor }],
    stage: async (_platform, _path, { onProgress }) => {
      state.prepares++;
      onProgress({ copiedBytes: 1, totalBytes: 4 });
      return { firmware: receipt, release: async () => { state.released++; } };
    },
  });
  return { state, profile, adapter, row, receipt };
}

test('unattended preparation checks the approved digest, explicit erase approval, station isolation and vendor idle', async () => {
  const mtk = fixture();
  assert.deepEqual(await mtk.adapter.prepare({ ...mtk.profile, exclusiveUsb: false }), { ok: false, code: 'flash-profile-unverified' });
  assert.deepEqual(await mtk.adapter.prepare({ ...mtk.profile, mode: 'format-all-download' }), { ok: false, code: 'flash-profile-unverified' });
  assert.deepEqual(await mtk.adapter.prepare({ ...mtk.profile, allowDataErase: true }), { ok: false, code: 'flash-profile-unverified' });
  assert.equal(mtk.state.prepares, 0);
  mtk.state.idle = false;
  assert.equal((await mtk.adapter.prepare(mtk.profile)).code, 'flash-vendor-busy');
  mtk.state.idle = true;
  assert.equal((await mtk.adapter.prepare({ ...mtk.profile, sha256: imageSha })).code, 'flash-firmware-content-unverified');
  assert.equal(mtk.state.released, 1);
  const rk = fixture('rk'), percent = [];
  const plan = await rk.adapter.prepare(rk.profile, { onProgress: value => percent.push(value) });
  assert.equal(plan.ok, true);
  assert.deepEqual(percent, [25]);
  assert.equal(rk.state.reads, 0);
  await plan.release();
  assert.equal(rk.state.released, 1);
  rk.receipt.files.push({});
  assert.equal((await rk.adapter.prepare(rk.profile)).code, 'flash-firmware-content-unverified');
});

test('only a unique verified serial is a candidate and unrelated ADB does not block the power baseline', async () => {
  const { state, row, profile, adapter } = fixture();
  const plan = await adapter.prepare(profile);
  const context = { signal: new AbortController().signal };
  assert.equal((await adapter.scan(plan, context)).target.port, 'COM7');
  state.device = { ...empty(), mtk: [{ ...row, serial: undefined }] };
  assert.deepEqual(await adapter.scan(plan, context), { ok: true, flashCount: 1, poweredTarget: false, target: null });
  state.device = { ...empty(), mtk: [row, { ...row, identity: 'second' }] };
  assert.deepEqual(await adapter.scan(plan, context), { ok: true, flashCount: 2, poweredTarget: false, target: null });
  state.device = { ...empty(), adb: [{ serial: 'another-adb', location: 'other-port' }] };
  assert.equal((await adapter.scan(plan)).poweredTarget, false);
  state.device.adb.push({ serial: row.serial, location: pnpLocation });
  assert.equal((await adapter.scan(plan)).poweredTarget, true);
  state.device = { ...empty(), mtk: [row], adb: [{ serial: 'another-adb', location: pnpLocation }] };
  assert.equal((await adapter.scan(plan)).target, null);
  state.device = { ...empty(), rk: [row] };
  assert.deepEqual(await adapter.scan(plan), { ok: true, flashCount: 1, poweredTarget: false, target: null });
  await plan.release();
});

test('MTK writes only to its audited preloader COM and rechecks before vendor dispatch', async () => {
  const { adapter, profile, row, state } = fixture();
  const plan = await adapter.prepare(profile);
  const { target } = await adapter.scan(plan);
  let callbacks = 0;
  const gate = async candidate => { callbacks++; assert.equal(candidate.port, 'COM7'); return true; };
  assert.equal((await adapter.write(plan, target, { beforeDispatch: gate })).transferCompleted, true);
  assert.equal(state.attempted.options.elevated, false);
  assert.equal(state.attempted.options.permitFormatAll, false);
  assert.equal(state.attempted.target.port, 'COM7');
  assert.equal(state.attempted.target.stage, 'preloader');
  assert.equal(callbacks, 1);
  state.beforeVendor = () => { state.device = { ...empty(), mtk: [{ ...row, port: 'COM8' }] }; };
  assert.equal((await adapter.write(plan, target, { beforeDispatch: gate })).transferCompleted, false);
  state.device = { ...empty(), mtk: [row] };
  state.beforeVendor = () => { state.idle = false; };
  assert.equal((await adapter.write(plan, target, { beforeDispatch: gate })).transferCompleted, false);
  assert.equal(state.dispatched, 1);
  assert.equal(callbacks, 1);
  await plan.release();
});

test('approved MTK format requires execution consent and emits format-download on the verified bound port', async () => {
  const { adapter, profile, row, state } = fixture();
  const plan = await adapter.prepare({ ...profile, mode: 'format-all-download', allowDataErase: true });
  assert.equal(plan.ok, true);
  const { target } = await adapter.scan(plan);
  const context = { beforeDispatch: async candidate => candidate.port === 'COM7' };
  assert.equal((await adapter.write(plan, target, context)).code, 'MCP_FLASH_DATA_ERASE_NOT_CONFIRMED');
  assert.equal((await adapter.write({ ...plan, profile: { ...plan.profile, allowDataErase: false } }, target,
    { ...context, confirmDataErase: true })).code, 'flash-profile-unverified');
  assert.equal(state.attempted, null);
  assert.equal((await adapter.write(plan, target, { ...context, confirmDataErase: true })).transferCompleted, true);
  const { tool, target: bound, options } = state.attempted;
  assert.deepEqual(options, { mode: 'format-all-download', reboot: true, permitFormatAll: true, elevated: false });
  const firmware = { verified: true, manifestPath: 'C:\\approved\\mtk.xml' };
  assert.deepEqual(buildMtkFlashArgs({ executableVersion: tool.version, target: bound, firmware, ...options }), [
    '-c', 'format-download', '-f', firmware.manifestPath, '-p', 'COM7', '-t', 'auto', '-r', '-b',
  ]);
  state.beforeVendor = () => { state.device = { ...empty(), mtk: [{ ...row, port: 'COM8' }] }; };
  assert.equal((await adapter.write(plan, target, { ...context, confirmDataErase: true })).transferCompleted, false);
  assert.equal(state.dispatched, 1);
  await plan.release();
});

test('RK tolerates a verified loader selector transition but rejects a substituted physical serial', async () => {
  const { adapter, profile, row, state } = fixture('rk');
  const plan = await adapter.prepare(profile);
  const { target } = await adapter.scan(plan);
  let callbacks = 0;
  const gate = async candidate => { callbacks++; assert.equal(candidate.selector, '32'); return true; };
  assert.equal((await adapter.write(plan, target, { beforeDispatch: gate })).transferCompleted, true);
  assert.equal(state.attempted.target.identity, 'loader-arrival');
  assert.equal(state.dispatched, 1);
  state.device = { ...empty(), rk: [row] }; state.vendorId = '31'; state.rkReplaced = true;
  assert.equal((await adapter.write(plan, target, { beforeDispatch: gate })).code, 'flash-rk-storage-unverified');
  assert.equal(callbacks, 1);
  assert.equal(state.dispatched, 1);
  await plan.release();
});
