const { tr } = require('./localization.cjs');
const { runAdb } = require('./adb-runtime.cjs');
const { runHdcHost } = require('./hdc-runtime.cjs');
const { discoverDevices } = require('./device-discovery.cjs');
const { isHarmonyDevice, deviceTarget, hdcDeviceId } = require('./device-platform.cjs');
const { resolveDeviceRef, registeredDevice } = require('./device-registry.cjs');
const { isIP } = require('node:net');

function connectionAddress(value) {
  const raw = String(value || '').trim();
  const address = isHarmonyDevice(raw) ? deviceTarget(raw) : raw;
  const match = /^([A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:]+\])(?::(\d{1,5}))?$/.exec(address);
  const host = match?.[1], port = match?.[2] || (isHarmonyDevice(raw) ? '' : '5555');
  if (!host || !port || Number(port) < 1 || Number(port) > 65535
    || host.startsWith('[') && isIP(host.slice(1, -1)) !== 6
    || /^\d+\.\d+\.\d+\.\d+$/.test(host) && isIP(host) !== 4) {
    throw new Error(tr('请输入有效的设备 IP 地址和端口。'));
  }
  return `${host}:${port}`;
}
async function connectDevice(value, options = {}) {
  const address = connectionAddress(value);
  const adb = options.runAdb || runAdb, hdc = options.runHdcHost || runHdcHost;
  if (options.adbOnly === true) {
    // A Wi-Fi details shortcut connects one explicit IPv4 endpoint. It does not
    // reconfigure adbd or fall through to a different device protocol.
    const rejected = { success: false, code: 'NETWORK_ADB_UNAVAILABLE',
      error: tr('此地址没有建立 ADB 连接。请检查电脑与设备是否在可互通的网络，以及设备上的调试端口是否正确。') };
    const unauthorized = result => /\bunauthorized\b|\bauthentication (?:failed|required)\b|\b(?:failed|unable) to authenticate\b/i.test([result.stdout, result.stderr, result.error].join(' '));
    const authorizationError = () => ({ ...rejected, error: tr('设备尚未授权调试。请在设备屏幕上允许这台电脑调试，再点「连接 ADB」。') });
    if (isHarmonyDevice(value) || isIP(address.split(':')[0]) !== 4) return rejected;
    const verifier = require('./device-wifi-network-adb.cjs').wifiAdbVerifier(address, options, adb);
    const stale = await verifier.checkAddress();
    if (stale) return stale;
    const result = await adb(['connect', address], { queueGlobal: true, timeoutMs: 6000 });
    if (unauthorized(result)) return authorizationError();
    if (!result.ok || !String(result.stdout || '').split(/\r?\n/).some(line => line.replace(/^already /, '').trim() === `connected to ${address}`)) return rejected;
    // A previously disconnected address is still fenced by its old generation.
    // Refresh the inventory instead of bypassing the fence for the new session.
    const prior = registeredDevice(address);
    if (prior && prior.status!=='device' && (!options.runAdb || options.discoverDevices)) {
      await (options.discoverDevices || discoverDevices)({},undefined,true);
    }
    const state = await adb(['-s', address, 'get-state'], { timeoutMs: 2400 });
    if (!state.ok || String(state.stdout || '').trim() !== 'device') {
      if (unauthorized(state)) return authorizationError();
      return { ...rejected, error: tr('网络已连接，但 ADB 尚未上线。请在设备上确认调试状态，再点「连接 ADB」。') };
    }
    const identityError = await verifier.verify();
    if (identityError) return identityError;
    return { success: true, deviceId: address, transport: 'adb' };
  }
  if (!isHarmonyDevice(value)) {
    const result = await adb(['connect', address], { queueGlobal: true, timeoutMs: 6000 });
    if (result.ok && /(?:already )?connected to /i.test(result.stdout || '')) {
      return { success: true, deviceId: address, transport: 'adb', message: result.stdout };
    }
  }
  const result = await hdc(['tconn', address], { timeoutMs: 8000 });
  if (!result.ok) return { success: false, error: result.error || result.stderr || tr('设备连接失败') };
  const discovered = await (options.discoverDevices || discoverDevices)();
  const id = hdcDeviceId(address);
  if (!discovered.devices.some(device => device.id === id && device.status === 'device')) {
    return { success: false, error: tr('尚未建立已授权的 HDC 连接，请在设备上确认调试授权后重试。') };
  }
  return { success: true, deviceId: id, transport: 'hdc', message: tr('已连接 {0}', { 0: address }) };
}
async function disconnectDevice(deviceId, options = {}) {
  if (!isHarmonyDevice(deviceId)) {
    const result = await (options.runAdb || runAdb)(['disconnect', deviceId], { queueGlobal: true });
    return { success: result.ok, message: result.stdout, error: result.error };
  }
  const ref = resolveDeviceRef(deviceId, { allowOffline: true });
  if (!['tcp', 'wifi'].includes(ref.connectionType)) return { success: false, error: tr('USB 或串口设备请拔出数据线；不会重启 HDC 服务或影响其他设备。') };
  const result = await (options.runHdcHost || runHdcHost)(['tconn', ref.targetKey, '-remove']);
  return { success: result.ok, message: result.stdout, error: result.error };
}
module.exports = { connectionAddress, connectDevice, disconnectDevice };
