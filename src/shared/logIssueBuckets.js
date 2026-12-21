import { addTime, emptyDistribution } from '../../electron/lib/incident-clusters.mjs';

// Fold common repeated issues inside small FIFO blocks. An eviction invalidates
// only the leading block; append only the tail. High-cardinality blocks stay
// uncompressed to avoid building another full-window group index.
const width = 256, groupLimit = 32;

function summarize(rows) {
  if (rows.size < 8) return null;
  const groups = new Map();
  for (const record of rows.values()) {
    const { signature } = record.result, { value, basis } = record.clock;
    // "mixed" is also the public sentinel. Preserve exact sequential behavior
    // if an imported row itself uses that clock name.
    if (basis === 'mixed') return null;
    let group = groups.get(signature);
    if (!group) {
      if (groups.size === groupLimit) return null;
      groups.set(signature, group = { record, count: 0, basis: null, min: null, max: null, distribution: emptyDistribution(), ids: [] });
    }
    group.count++;
    group.ids.push(record.row.id);
    addTime(group.distribution, value);
    if (value === null) continue;
    group.basis = group.basis === null || group.basis === basis ? basis : 'mixed';
    group.min = group.min === null ? value : Math.min(group.min, value);
    group.max = group.max === null ? value : Math.max(group.max, value);
  }
  return groups;
}

export function createIssueBuckets(clockOf) {
  const blocks = new Map();
  return {
    append(row, at, result) {
      const key = Math.floor(at / width);
      let block = blocks.get(key);
      if (!block) blocks.set(key, block = { rows: new Map() });
      block.rows.set(row.id, { row, at, result, clock: clockOf(row) });
      block.summary = undefined;
    },
    drop(id, at) {
      const key = Math.floor(at / width), block = blocks.get(key);
      if (!block?.rows.delete(id)) return;
      if (block.rows.size === 0) blocks.delete(key);
      else block.summary = undefined;
    },
    visit(collect) {
      for (const block of blocks.values()) {
        if (block.summary === undefined) block.summary = summarize(block.rows);
        if (block.summary) for (const { record, count, basis, min, max, ids, distribution } of block.summary.values()) {
          collect(record.row, record.at, record.result, record.clock, count, basis, min, max, ids, distribution);
        }
        else for (const { row, at, result, clock } of block.rows.values()) collect(row, at, result, clock);
      }
    },
  };
}
