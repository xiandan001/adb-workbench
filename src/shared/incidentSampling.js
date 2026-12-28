import { tr } from './i18n.js';
import { logRowByteLength } from './logStream.js';
import { normalSamples } from '../../electron/lib/incident-clusters.mjs';

// Build a bounded, ordered sample from only the approved *filter* range. In
// particular, the issue inspector's unfiltered neighbors cannot leak in here.
export function sampleIncidents(rows, incidents, overflow, maxLines, maxBytes) {
  if (!incidents?.some(issue => issue.count > 1) && !(incidents?.length && rows.length > maxLines)) return null;
  const positions = new Map();
  let originalBytes = Math.max(rows.length - 1, 0);
  for (let i = 0; i < rows.length; i++) {
    positions.set(rows[i].id, i);
    originalBytes += logRowByteLength(rows[i]);
  }
  const groups = incidents.filter(item => positions.has(item.representativeId)).map(item =>
    ({ ...item, representative: rows[positions.get(item.representativeId)] }));
  if (!groups.length) return null;
  const normal = normalSamples(rows, groups), labels = new Map();
  let bytes = 0, lines = 0, clipped = false;
  function include(id, label = '', required = false) {
    if (labels.has(id) || !positions.has(id)) return;
    const row = rows[positions.get(id)], length = logRowByteLength(row) + label.length + 11;
    const height = row.raw.split(/\r\n|\n|\r/).length;
    if (lines + height > maxLines || bytes + length > maxBytes) {
      if (required) throw new Error(tr('问题代表行超出分析预算，请缩小筛选范围；未发送。'));
      clipped = true;
      return;
    }
    bytes += length; lines += height;
    labels.set(id, label);
  }
  // Metadata is ASCII, accounted for before adding an unmodified evidence line.
  groups.forEach((group, i) => include(group.representativeId, '(group=' + (i + 1) + ' first count=' + group.count + ') ', true));
  groups.forEach((group, i) => {
    include(group.lastId, '(group=' + (i + 1) + ' last) ');
    const success = normal.get(group.representativeId);
    if (success) include(success.id, '(same-module success candidate) ');
  });
  // Preserve stack continuations even when Caused by is outside the five-line preview.
  // Only follow records from this filter and from the same input and process.
  for (const group of groups) {
    for (const id of group.contextIds) include(id);
    const anchor = group.representative;
    if (!/exception|fatal|tombstone|signal \d|crash|backtrace/i.test(anchor.raw)) continue;
    let gap = 0;
    for (let i = positions.get(anchor.id) + 1; i < rows.length && gap < 6; i++) {
      const row = rows[i];
      if (row.fileId !== anchor.fileId || (row.pid && anchor.pid && row.pid !== anchor.pid)) { gap++; continue; }
      if (!/^\s*(?:at\s+|Caused by:|Suppressed:|\.\.\. \d+ more|#\d+\s+pc|backtrace:|[\w.$]+(?:Exception|Error)\b)/i.test(row.message || row.raw)) { gap++; continue; }
      gap = 0;
      include(row.id);
      if (clipped) break;
    }
  }
  const selected = [...labels.keys()].sort((a,b) => positions.get(a) - positions.get(b)).map(id => rows[positions.get(id)]);
  return { rows: selected, scope: { originalBytes, totalEntries: rows.length, incidentCount: groups.length, clipped, overflow,
    firstEntry: positions.get(selected[0].id) + 1, lastEntry: positions.get(selected.at(-1).id) + 1,
    prefixes: Object.freeze(selected.map(row => labels.get(row.id))) } };
}
