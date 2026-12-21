import { tr } from './i18n.js';
export const PINNED_DEVICES_KEY = 'adb-workbench.pinned-devices.v1';

// Send only the generation proof, never cached capabilities or display names.
export function connectionTarget({ id, generation, transportId, serverSession }) {
  return { id, generation, transportId, serverSession };
}

export function channelLabel(channel) {
  return [channel.endpoint || channel.id, channel.transportId && 'T' + channel.transportId,
    'v' + channel.generation].filter(Boolean).join(' / ');
}

export function normalizePinnedDevices(value) {
  if (!Array.isArray(value) || value.length > 1000 || value.some(id => typeof id !== 'string'
    || !id.trim() || id.length > 300 || [...id].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))) {
    throw new Error(tr("常用设备数据无效"));
  }
  return [...new Set(value)];
}

function readStoredPins(storage) {
  const raw = storage.getItem(PINNED_DEVICES_KEY);
  if (raw === null || raw === undefined) return [];
  try { return normalizePinnedDevices(JSON.parse(raw)); }
  catch { throw new Error(tr("常用设备数据异常，原数据已保留，请通过数据迁移恢复后重试")); }
}

export function readPinnedDevices(storage = globalThis.localStorage) {
  try { return readStoredPins(storage); }
  catch { return []; }
}

export function togglePinnedDevice(deviceId, storage = globalThis.localStorage) {
  normalizePinnedDevices([deviceId]);
  const previous = readStoredPins(storage);
  const next = normalizePinnedDevices(previous.includes(deviceId)
    ? previous.filter(id => id !== deviceId) : [...previous, deviceId]);
  storage.setItem(PINNED_DEVICES_KEY, JSON.stringify(next));
  return next;
}

// Membership eligibility is resolved by the caller before this presentation-only step.
export function filterDeviceCards(devices, { query = '', names = {}, pinnedIds = [] } = {}) {
  const search = query.trim().toLowerCase();
  const pins = new Set(pinnedIds);
  const pinned = device => device.assetPinned ?? pins.has(device.id);
  return devices.filter(device => !search || [names[device.id], device.model, device.id, device.ip,
    device.assetName,device.assetKey,device.proof?.version,...(device.channels || []).map(peer=>peer.id)]
    .some(value => typeof value === 'string' && value.toLowerCase().includes(search)))
    .sort((a, b) => Number(pinned(b)) - Number(pinned(a)));
}
