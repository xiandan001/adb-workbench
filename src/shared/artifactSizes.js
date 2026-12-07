import { formatBytes } from './artifactWorkspace.js';
import { tr } from './i18n.js';

export function nextSizeIds(filtered, selected, visibleCount, sortOrder) {
  const ids = new Set();
  const add = item => { if (item.sizeBytes === undefined && ids.size < 32) ids.add(item.id); };
  for (const item of selected) { add(item); if (ids.size === 32) break; }
  const limit = sortOrder === 'size' ? filtered.length : Math.min(filtered.length, visibleCount);
  for (let i = 0; i < limit && ids.size < 32; i++) add(filtered[i]);
  return [...ids];
}

export function totalSizeLabel(items) {
  const known = items.filter(item => Number.isFinite(item.sizeBytes));
  const unknown = items.length - known.length;
  if (!known.length) return formatBytes(null);
  return formatBytes(known.reduce((sum, item) => sum + item.sizeBytes, 0)) +
    (unknown ? tr('（另 {0} 项容量未知）', { 0: unknown }) : '');
}

export async function measureSizes(token, ids, api = window.electronAPI) {
  if (!token || !ids.length || !api?.artifactMeasureSizes) return new Map();
  const result = await api.artifactMeasureSizes({ token, ids });
  return new Map((result?.ok ? result.sizes : []).map(({ id, bytes }) => [id, Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null]));
}
