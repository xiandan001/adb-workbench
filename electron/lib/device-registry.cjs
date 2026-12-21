const { tr } = require('./localization.cjs');
const { isHarmonyDevice, hdcDeviceId, deviceTarget } = require('./device-platform.cjs');
const registry = new Map();
const confirmed = new Map();
const observers = new Set();

function onConnectionChange(listener) {
  observers.add(listener);
  return () => observers.delete(listener);
}

function store(ref) {
  const previous = registry.get(ref.id);
  registry.set(ref.id, ref);
  if (previous && previous.generation !== ref.generation) {
    for (const listener of observers) listener(ref, previous);
  }
}

function normalizeDeviceDescriptor(value) {
  if (!value || typeof value.id !== 'string' || !value.id) throw new Error(tr('设备信息无效。'));
  const harmony = isHarmonyDevice(value.id), targetKey = deviceTarget(value.id);
  if (value.transport && value.transport !== (harmony ? 'hdc' : 'adb') || value.targetKey && value.targetKey !== targetKey) {
    throw Object.assign(new Error(tr('设备通道与目标不匹配。')), { code: 'DEVICE_TRANSPORT_MISMATCH', safe: true });
  }
  return Object.freeze({ ...value, targetKey, displayId: targetKey, transport: harmony ? 'hdc' : 'adb',
    platform: harmony ? 'harmony' : 'android', status: value.status || 'device',
    generation: Number.isSafeInteger(value.generation) && value.generation >= 0 ? value.generation : 0,
    capabilities: Object.freeze({ ...(value.capabilities || {}) }) });
}
function registerDiscoveredDevices(transport, devices) {
  if (!['adb', 'hdc'].includes(transport) || !Array.isArray(devices)) throw new Error(tr('设备列表无效。'));
  const current = new Set();
  const result = devices.map(value => {
    const id = transport === 'hdc' ? hdcDeviceId(value.targetKey || deviceTarget(value.id)) : value.id;
    const previous = registry.get(id);
    const lastStatus = previous?.status === 'unconfirmed' ? previous.confirmedStatus : previous?.status;
    const changed = previous && (lastStatus !== value.status || previous.transportId !== value.transportId ||
      previous.serverSession !== value.serverSession || previous.connectionType !== value.connectionType ||
      previous.identityKey && value.identityKey && previous.identityKey !== value.identityKey);
    const generation = (previous?.generation || 0) + (changed ? 1 : 0);
    const retained = previous?.generation === generation ? previous : {};
    const { confirmedStatus: _confirmedStatus, lastConfirmedAt: _lastConfirmedAt, ...metadata } = retained;
    const last = confirmed.get(id);
    const previousChannel = changed && last && value.status === 'device' ? {
      generation:last.generation, transportId:last.transportId || '', endpoint:last.endpoint || id,
      reason:last.serverSession !== value.serverSession ? 'server' : last.transportId !== value.transportId ? 'transport' : 'identity'
    } : undefined;
    const ref = normalizeDeviceDescriptor({ ...metadata, ...value, id, transport, generation,
      ...(previousChannel && {previousChannel}) });
    if (ref.status === 'device') confirmed.set(id, { at:Date.now(), generation, endpoint:ref.endpoint, transportId:ref.transportId, serverSession:ref.serverSession });
    current.add(id); store(ref); return ref;
  });
  for (const [id, previous] of registry) if (previous.transport === transport && !current.has(id) && previous.status !== 'disconnected') {
    const { confirmedStatus: _confirmedStatus, ...metadata } = previous;
    store(normalizeDeviceDescriptor({ ...metadata, status: 'disconnected', generation: previous.generation + 1 }));
  }
  return result;
}
function markDeviceDiscoveryUnconfirmed(transport) {
  const retained = [];
  for (const [id, previous] of registry) {
    if (previous.transport !== transport || previous.status === 'disconnected') continue;
    const ref = previous.status === 'unconfirmed' ? previous : normalizeDeviceDescriptor({
      ...previous, status: 'unconfirmed', confirmedStatus: previous.status, lastConfirmedAt: confirmed.get(id)?.at
    });
    registry.set(id, ref);
    retained.push(ref);
  }
  return retained;
}
function assertDeviceDiscoveryConfirmed(deviceId) {
  if (registry.get(deviceId)?.status === 'unconfirmed') {
    throw Object.assign(new Error(tr('暂时无法确认设备连接，请等待刷新后重试。')), { code: 'DEVICE_UNCONFIRMED', safe: true });
  }
}
function resolveDeviceRef(deviceId, { deviceRef, allowOffline = false, requireBinding = false } = {}) {
  if (!allowOffline) assertDeviceDiscoveryConfirmed(deviceId);
  const current = registry.get(deviceId);
  let ref = current;
  if (deviceRef) {
    ref = normalizeDeviceDescriptor(deviceRef);
    if (ref.id !== deviceId) throw Object.assign(new Error(tr('设备通道与目标不匹配。')), { code: 'DEVICE_TRANSPORT_MISMATCH', safe: true });
    if ((!allowOffline || requireBinding) && current) {
      if (deviceRef.generation !== current.generation || ref.transportId !== current.transportId ||
          ref.serverSession !== current.serverSession || ref.targetKey !== current.targetKey) {
        throw Object.assign(new Error(tr('设备连接已变化，请重新核对目标后重试。')), { code: 'DEVICE_CHANGED', safe:true });
      }
      ref = current;
    }
  }
  if (requireBinding && (!current || current.transport === 'adb' && !current.transportId)) {
    throw Object.assign(new Error(tr('无法确认当前连接编号，请刷新设备后重试。')), { code: 'DEVICE_BINDING_UNKNOWN', safe:true });
  }
  if (!ref && !isHarmonyDevice(deviceId)) ref = normalizeDeviceDescriptor({ id: deviceId, status: 'device' });
  if (!ref) throw Object.assign(new Error(tr('尚未识别此鸿蒙设备，请刷新设备列表。')), { code: 'DEVICE_UNKNOWN', safe: true });
  if (!allowOffline && ref.status !== 'device') throw Object.assign(new Error(tr('所选设备尚未连接或未获授权。')), { code: 'DEVICE_OFFLINE', safe: true });
  return ref;
}
function knownDevices() { return [...registry.values()]; }
function registeredDevice(id) { return registry.get(id); }
module.exports = { normalizeDeviceDescriptor, registerDiscoveredDevices, markDeviceDiscoveryUnconfirmed, assertDeviceDiscoveryConfirmed, resolveDeviceRef, knownDevices, registeredDevice, onConnectionChange };
