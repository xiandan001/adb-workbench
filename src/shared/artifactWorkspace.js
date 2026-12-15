import { tr } from './i18n.js';
export function formatBytes(value) {
  if (!Number.isFinite(value)) return tr("容量未知");
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let bytes = value / 1024;
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return `${bytes.toFixed(bytes >= 10 ? 1 : 2)} ${units[unit]}`;
}

export function sortArtifacts(items, order) {
  // Parse each timestamp only once, not on every comparison of a size batch.
  return items.map(item => ({ item, time: new Date(item.updatedAt || item.createdAt || 0).getTime() })).sort((a, b) => {
    if (order === 'size') {
      const size = (b.item.sizeBytes ?? -1) - (a.item.sizeBytes ?? -1);
      if (size) return size;
    }
    const difference = b.time - a.time;
    return order === 'oldest' ? -difference : difference;
  }).map(row => row.item);
}

export function resolveArtifactPreviewRequest(items, request, handledKey, busy = false) {
  if (!request?.id || busy) return null;
  const key = `${request.id}:${request.requestId || ''}`;
  if (key === handledKey) return null;
  return { key, item: items.find(item => item.id === request.id) || null };
}
