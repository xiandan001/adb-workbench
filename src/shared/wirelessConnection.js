import { tr } from './i18n.js';
export function historyConnectionAddress(entry) {
  return String(entry.ip || (entry.type === 'wifi' ? entry.deviceId : '') || '').trim().replace(/^hdc:/, '');
}

// A connected device stays successful even if the optional history write fails.
export async function connectWirelessDevice(address, { api, refreshDevices, historyEntry, adbOnly = false }) {
  const target = String(address || '').trim();
  if (!target) return { success: false, message: tr("请输入设备 IP 地址和端口") };
  if (!api?.adbConnect) return { success: false, message: tr("连接功能需要 Electron 环境") };
  let connected;
  try {
    const result = adbOnly ? await api.adbConnect(target, { adbOnly: true }) :
      await api.adbConnect(historyEntry?.deviceId?.startsWith('hdc:') ? `hdc:${target}` : target);
    if (!result.success) return { success: false, address: target, code: result.code || '', message: result.error || tr("设备连接失败") };
    connected = result;
  } catch (error) {
    return { success: false, address: target, code: error.code || '', message: error.message || tr("设备连接失败") };
  }
  const result = { success: true, address: target, deviceId: connected.deviceId || target, transport: connected.transport || 'adb', message: tr("已连接 {0}", { 0: target }) };
  const warnings = [];
  try {
    await refreshDevices();
  } catch {
    warnings.push(tr("设备列表刷新失败，可手动刷新"));
  }
  try {
    const saved = await api.saveConnectionHistory({
      deviceId: connected.deviceId || target,
      transport: connected.transport || 'adb',
      deviceName: historyEntry?.deviceName || target,
      ip: target,
      type: 'wifi'
    });
    if (!saved.success) throw new Error(saved.error);
    const loaded = await api.loadConnectionHistory();
    if (!loaded.success) throw new Error(loaded.error);
    result.history = loaded.data;
  } catch {
    warnings.push(tr("连接历史未保存"));
  }
  if (warnings.length) result.message += `；${warnings.join('；')}`;
  return result;
}
