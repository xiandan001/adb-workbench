import { tr } from './i18n.js';
import { connectionTarget } from './deviceDiscovery.js';
export function historyConnectionAddress(entry) {
  return String(entry.ip || (entry.type === 'wifi' ? entry.deviceId : '') || '').trim().replace(/^hdc:/, '');
}

// A connected device stays successful even if the optional history write fails.
export async function connectWirelessDevice(address, { api, refreshDevices, refreshHistory, historyEntry, adbOnly = false, source, onWarning, bindHistory = false }) {
  const target = String(address || '').trim();
  if (!target) return { success: false, message: tr("请输入设备 IP 地址和端口") };
  if (!api?.adbConnect) return { success: false, message: tr("连接功能需要 Electron 环境") };
  let connected;
  try {
    const result = adbOnly ? await api.adbConnect(target, { adbOnly: true, source }) :
      await api.adbConnect(historyEntry?.deviceId?.startsWith('hdc:') ? `hdc:${target}` : target);
    if (!result.success) return { success: false, address: target, code: result.code || '', message: result.error || tr("设备连接失败") };
    connected = result;
  } catch (error) {
    return { success: false, address: target, code: error.code || '', message: error.message || tr("设备连接失败") };
  }
  const result = { success: true, address: target, deviceId: connected.deviceId || target, transport: connected.transport || 'adb', message: tr("已连接 {0}", { 0: target }) };
  const refresh = Promise.resolve().then(refreshDevices);
  const save = async () => {
    const rows = bindHistory && await refresh.catch(()=>null);
    const device = Array.isArray(rows) && rows.find(row=>row.id===result.deviceId && row.status==='device' && row.serverSession);
    const saved = await api.saveConnectionHistory({
      deviceId: connected.deviceId || target,
      transport: connected.transport || 'adb',
      deviceName: historyEntry?.deviceName || target,
      ip: target,
      ...(device && { binding:connectionTarget(device) }),
      type: 'wifi'
    });
    if (!saved.success) throw new Error(saved.error);
    if (refreshHistory) return refreshHistory();
    const loaded = await api.loadConnectionHistory();
    if (!loaded.success) throw new Error(loaded.error);
    return loaded.data;
  };
  const update = Promise.allSettled([refresh, Promise.resolve().then(save)]).then(([devices, history]) => {
    const warnings = [];
    if (devices.status === 'rejected') warnings.push(tr("设备列表刷新失败，可手动刷新"));
    if (history.status === 'rejected') warnings.push(tr("连接历史未保存"));
    return { warning: warnings.join('；'), history: history.value };
  });
  // Authorization and identity have already been checked by the main process.
  // Don't keep the details card spinning while optional discovery runs.
  if (adbOnly) {
    void update.then(({ warning }) => { if (warning) onWarning?.(warning); });
    return result;
  }
  const { warning, history } = await update;
  if (history) result.history = history;
  if (warning) result.message += `；${warning}`;
  return result;
}
