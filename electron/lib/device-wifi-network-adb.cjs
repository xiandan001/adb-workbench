const { tr } = require('./localization.cjs');
const { knownDevices } = require('./device-registry.cjs');
const { makeWifiAdbAdapter } = require('./device-wifi-adb.cjs');
const { createDeviceWifiService } = require('./device-wifi-service.cjs');
const { deviceComparisonIdentity } = require('./task-run-manifest.cjs');

// Compare two live transports, not device models, IP addresses or generic
// factory serials. A boot ID is unique to the running kernel. Some builds
// restrict it, so also read the per-user Android ID in this same shell.
const IDENTITY = [
  "printf 'boot='; cat /proc/sys/kernel/random/boot_id 2>/dev/null",
  "printf '\\nandroid='; settings get secure android_id 2>/dev/null", 'true'
].join('; ');

async function readIdentity(adb, selector, id) {
  const reply = await adb([selector, id, 'shell', IDENTITY], { timeoutMs: 2200, maxBuffer: 4096, queue: false });
  if (!reply.ok) return {};
  return parseIdentity(reply.stdout);
}
function parseIdentity(stdout) {
  const boot = /^boot=([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\r?$/im.exec(stdout)?.[1]?.toLowerCase();
  const androidId = /^android=([a-f0-9]{16})\r?$/im.exec(stdout)?.[1];
  return { ...deviceComparisonIdentity({ androidId }), ...(boot && !/^[0-]+$/.test(boot) && { boot }) };
}

const fail = (code, error) => ({ success: false, code, error });
const stale = () => fail('NETWORK_ADB_STALE_SOURCE', tr('USB 连接已变化，请重新打开该设备的 Wi-Fi 管理。'));
const unverified = () => fail('NETWORK_ADB_UNVERIFIED', tr('无法核实网络设备身份，请保持 USB 连接并刷新详情后重试。'));

function wifiAdbVerifier(address, { source, listDevices = knownDevices, wifiAdapter }, adb) {
  const [ip, port] = address.split(':');
  const wifi = createDeviceWifiService(wifiAdapter || makeWifiAdbAdapter({ run: adb }));
  function current() {
    return source && typeof source.deviceId === 'string' && typeof source.ssid === 'string' && source.ssid &&
      Number.isSafeInteger(source.generation) && typeof source.transportId === 'string' && /^[1-9]\d{0,19}$/.test(source.transportId) &&
      listDevices().some(device => device.id === source.deviceId && device.generation === source.generation &&
        device.status === 'device' && device.transport === 'adb');
  }
  async function checkAddress() {
    if (port !== '5555' || !current()) return stale();
    const result = await wifi.details({ deviceId: source.deviceId, expectedTransportId: source.transportId });
    if (!current() || result.code === 'DEVICE_UNAVAILABLE') return stale();
    if (!result.ok || result.transportId !== source.transportId || result.details.ssid !== source.ssid ||
        !result.details.ipv4?.includes(ip)) {
      return fail('NETWORK_ADB_STALE_ADDRESS', tr('Wi-Fi 地址已变更或无法确认，请刷新详情后连接当前地址。'));
    }
    return null;
  }
  async function verify() {
    if (!current()) return stale();
    try {
      const [error, usb, network] = await Promise.all([
        checkAddress(), readIdentity(adb, '-t', source.transportId), readIdentity(adb, '-s', address)
      ]);
      if (error) return error;
      if (!current()) return stale();
      const shared = Object.keys(usb).filter(key => network[key]);
      if (!shared.length) return unverified();
      if (shared.some(key => usb[key] !== network[key])) {
        return fail('NETWORK_ADB_IDENTITY_MISMATCH', tr('该地址对应另一台设备，请核对 USB 设备和 Wi-Fi 地址。'));
      }
      return null;
    } catch { return unverified(); }
  }
  return { checkAddress, verify };
}

module.exports = { wifiAdbVerifier, parseIdentity, IDENTITY };
