'use strict';
const { isAbsolute } = require('node:path');
const { acceptedFlashProfiles } = require('./firmware-direct-profiles.cjs');
const { createDirectFlashBackends } = require('./firmware-direct-backends.cjs');
const { queryDirectUsb, reconcileRkTargets, watchDirectUsb } = require('./firmware-direct-targets.cjs');
const { stageRkWriter } = require('./firmware-direct-rk.cjs');
const { nativeFlashToolsIdle } = require('./firmware-direct-binding.cjs');
const { prepareStagedDirectFirmware, revalidateDirectFirmware } = require('./firmware-direct-receipt.cjs');
const { isUnattendedMcpMode, isMcpDataEraseMode } = require('./firmware-mcp-mode-policy.cjs');

const fail = code => ({ ok: false, code });
const stopped = signal => signal?.aborted === true;
const localPath = value => typeof value === 'string' && value.length <= 1024 &&
  isAbsolute(value) && !/^[\\/]{2}|[\x00-\x1f\x7f]/.test(value);
const exactSerial = (a, b) => typeof a === 'string' && /^[\w.-]{1,128}$/.test(a) &&
  typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const sameObservation = (a, b) => a?.identity && b?.identity === a.identity &&
  b.location === a.location && b.locationId === a.locationId && b.port === a.port &&
  b.instanceId === a.instanceId && exactSerial(a.serial, b.serial);
const validPort = value => typeof value === 'string' && /^COM[1-9]\d{0,3}$/.test(value) && Number(value.slice(3)) <= 4096;

function matchProfile(profile) {
  if (!profile || profile.exclusiveUsb !== true || !localPath(profile.firmwarePath) || !localPath(profile.toolRoot) ||
      !/^[a-f\d]{64}$/i.test(profile.sha256 || '') || !exactSerial(profile.targetSerial, profile.targetSerial) ||
      !isUnattendedMcpMode(profile.platform, profile.mode)) return null;
  const erasesData = isMcpDataEraseMode(profile.platform, profile.mode);
  const ownsApproval = Object.hasOwn(profile, 'allowDataErase');
  if (erasesData ? !ownsApproval || profile.allowDataErase !== true : ownsApproval) return null;
  return acceptedFlashProfiles.find(item => item.platform === profile.platform && item.mode === profile.mode) || null;
}

function createHeadlessFirmwareAdapters({
  stagingBase, backend = createDirectFlashBackends({
    ...(stagingBase ? { stageRkTool: (tool, options) => stageRkWriter(tool, { ...options, stagingBase }) } : {}),
  }), usb = queryDirectUsb, reconcileRk = reconcileRkTargets, watch = usb === queryDirectUsb ? watchDirectUsb : null,
  toolsIdle = nativeFlashToolsIdle, stage = prepareStagedDirectFirmware, revalidate = revalidateDirectFirmware,
} = {}) {
  async function prepare(profile, { signal, onProgress } = {}) {
    const approved = matchProfile(profile);
    if (!approved) return fail('flash-profile-unverified');
    let staged, retained = false;
    try {
      if (stopped(signal)) return fail('flash-cancelled');
      if (!await toolsIdle()) return fail('flash-vendor-busy');
      const inspected = await backend.inspect(profile.platform, profile.toolRoot);
      if (!inspected?.ok || inspected.tool?.version !== approved.toolVersion) return fail('flash-tool-unavailable');
      if (stopped(signal)) return fail('flash-cancelled');
      staged = await stage(profile.platform, profile.firmwarePath, { signal, stagingBase, onProgress({ copiedBytes, totalBytes }) {
        if (Number.isFinite(copiedBytes) && totalBytes > 0) onProgress?.(Math.floor(100 * copiedBytes / totalBytes));
      } });
      const { firmware } = staged;
      if (stopped(signal)) return fail('flash-cancelled');
      if (firmware?.chip !== approved.chip || (approved.project && firmware.project !== approved.project))
        return fail('flash-profile-no-match');
      // MTK uses the aggregate manifest + all dependent files; RK also supports
      // the conventional SHA-256 of the raw image only when it is the sole input.
      const expectedHash = profile.sha256.toLowerCase();
      if (!(firmware.sha256 === expectedHash || profile.platform === 'rk' &&
          firmware.files?.length === 1 && firmware.contentSha256 === expectedHash)) return fail('flash-firmware-content-unverified');
      if (!await revalidate(firmware)) return fail('flash-firmware-changed');
      if (stopped(signal)) return fail('flash-cancelled');
      const reader = profile.platform === 'mtk' && watch ? openUsbWatcher(watch, signal) : null;
      retained = true;
      return { ok: true, profile: Object.freeze({ ...profile }), approved, firmware, tool: inspected.tool,
        readUsb: reader?.read, async release() { reader?.close(); await staged.release(); } };
    } catch (error) {
      if (stopped(signal) || error?.code === 'flash-cancelled') return fail('flash-cancelled');
      if (error?.code === 'firmware-changed') return fail('flash-firmware-changed');
      if (['missing-files', 'ENOENT'].includes(error?.code)) return fail('flash-firmware-missing-files');
      if (['firmware-disk-full', 'ENOSPC', 'EDQUOT'].includes(error?.code)) return fail('flash-firmware-space');
      return fail('flash-preparation-failed');
    } finally {
      if (!retained && staged?.release) await staged.release().catch(() => {});
    }
  }

  async function scan(plan, { signal } = {}) {
    if (stopped(signal)) return fail('flash-cancelled');
    const inventory = await (plan.readUsb ? plan.readUsb() : usb({ signal }));
    if (stopped(signal)) return fail('flash-cancelled');
    if (!inventory?.ok || !['adb', 'rk', 'mtk'].every(key => Array.isArray(inventory[key])))
      return fail('flash-usb-unavailable');
    const { platform, targetSerial } = plan.profile;
    const flashCount = inventory.rk.length + inventory.mtk.length;
    const powered = inventory.adb.filter(row => exactSerial(row.serial, targetSerial));
    const poweredTarget = powered.length > 0;
    const empty = { ok: true, flashCount, poweredTarget, target: null };
    const rows = inventory[platform];
    if (powered.length > 1 || flashCount !== 1 || rows.length !== 1 || poweredTarget) return empty;
    const row = rows[0];
    if (!row?.identity || !row.location || !exactSerial(row.serial, targetSerial) ||
        row.vid !== plan.approved.usb.vid || row.pid !== plan.approved.usb.pid ||
        inventory.adb.some(other => other.location === row.location)) return empty;
    if (platform === 'mtk') {
      return row.stage === plan.approved.usb.stage && validPort(row.port) && row.instanceId
        ? { ...empty, target: { ...row, verified: true, selector: row.port } } : empty;
    }
    const listed = await backend.listRk(plan.tool);
    if (stopped(signal)) return fail('flash-cancelled');
    const checked = listed?.ok ? reconcileRk(rows, listed.devices) : [];
    if (checked.length !== 1) return empty;
    const device = checked[0];
    if (device.vendorSerial && !exactSerial(device.vendorSerial, targetSerial)) return empty;
    return plan.approved.usb.stages.includes(device.mode) && device.locationId
      ? { ...empty, target: { ...device, verified: true, selector: device.locationId } } : empty;
  }

  async function write(plan, target, { beforeDispatch, signal, onProgress, confirmDataErase } = {}) {
    if (stopped(signal) || typeof beforeDispatch !== 'function') return fail('flash-plan-changed');
    const approved = matchProfile(plan?.profile);
    if (!approved || approved !== plan.approved) return fail('flash-profile-unverified');
    const { platform, mode, targetSerial } = plan.profile;
    const erasesData = isMcpDataEraseMode(platform, mode);
    if (erasesData && confirmDataErase !== true) return fail('MCP_FLASH_DATA_ERASE_NOT_CONFIRMED');
    if (!erasesData && confirmDataErase !== undefined) return fail('MCP_FLASH_INVALID_REQUEST');
    if (!target?.location || !exactSerial(target.serial, targetSerial)) return fail('flash-target-unavailable');
    const freshTarget = async () => {
      const sample = await scan(plan, { signal });
      return sample.ok && sample.flashCount === 1 && !sample.poweredTarget &&
        sample.target?.location === target.location ? sample.target : null;
    };
    const healthy = async () => !stopped(signal) && await toolsIdle() &&
      await revalidate(plan.firmware) && !stopped(signal);
    if (!await healthy() || !sameObservation(target, await freshTarget())) return fail('flash-plan-changed');
    let confirmed = target;
    if (platform === 'rk') {
      const prepared = await backend.prepareRk({ tool: plan.tool, target, firmware: plan.firmware, scanTarget: freshTarget,
        async beforeRamBoot(candidate) { return await healthy() && sameObservation(candidate, await freshTarget()); },
      });
      if (!prepared?.ok) return fail(prepared?.code || 'flash-rk-storage-unverified');
      confirmed = prepared.target;
    }
    // No auto port selector, elevation prompt, ADB transition or GUI confirmation.
    // This path is available only to the administrator-provisioned isolated station.
    return backend.write({ platform, tool: plan.tool, target: confirmed, firmware: plan.firmware,
      options: { mode, reboot: plan.approved.reboot === true, permitFormatAll: erasesData, elevated: false },
    }, { onProgress, async beforeDispatch() {
      if (!await healthy() || !sameObservation(confirmed, await freshTarget())) return false;
      return await beforeDispatch(confirmed) === true && !stopped(signal);
    } });
  }

  return { prepare, scan, write };
}

function openUsbWatcher(watch, signal) {
  let pending, failed = false;
  const settle = value => {
    if (!pending) return;
    const { resolve, timer } = pending;
    pending = null;
    clearTimeout(timer);
    resolve(value);
  };
  const stop = watch({ signal, onSnapshot: value => {
    if (!value.ok) failed = true;
    settle(value);
  } });
  const close = () => { failed = true; settle(null); stop(); signal?.removeEventListener('abort', close); };
  signal?.addEventListener('abort', close, { once: true });
  return { close, read: () => failed || signal?.aborted ? Promise.resolve(null) : new Promise(resolve => {
    pending = { resolve, timer: setTimeout(close, 8500) };
  }) };
}

module.exports = { createHeadlessFirmwareAdapters };
