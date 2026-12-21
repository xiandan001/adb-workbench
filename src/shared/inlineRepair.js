// Carry only local view state. Never carry a write approval, session proof or
// a result fingerprint through a repair trip.
export function repairReturnView(value = {}) {
  return {
    stationId: value.stationId || '',
    scrollTop: Math.max(0, value.scrollTop || 0),
    section: value.section || '',
    stepIndex: Number.isInteger(value.stepIndex) && value.stepIndex >= 0 ? value.stepIndex : null,
    serialPath: value.serialPath || '',
    ipEndpoint: value.ipEndpoint || '',
  };
}

export function reviewTargets(ids, devices, activeDeviceId) {
  if (!ids.length) return '';
  return JSON.stringify([activeDeviceId, ids.map(id => {
    const device = devices.find(row => row.id === id);
    return [id, device?.generation ?? 0, device?.status ?? 'missing'];
  })]);
}

export function closeInlinePanel(panel, trigger) {
  if (!panel.open) return;
  const restore = panel.contains(panel.ownerDocument.activeElement);
  panel.close();
  if (restore && trigger?.isConnected && !trigger.disabled) trigger.focus({ preventScroll:true });
}
