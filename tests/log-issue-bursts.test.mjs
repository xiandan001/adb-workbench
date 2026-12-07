import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogQuery, createLogViewIndex } from '../src/shared/logWorkbenchModel.js';

test('persistent error bursts keep exact clocks, representative, contexts and group overflow without rescanning old rows', () => {
  let reads = 0, request = 0;
  const make = id => ({ id, raw: 'fixture', message: id < 300 ? 'early-' + id : 'error-' + id % 9,
    level: id % 17 === 0 ? 'I' : 'E', receivedAt: id % 4 ? undefined : 900 - id,
    get clockBasis() { reads++; return id % 7 ? 'explicit-offset' : 'received'; }, ts: id % 567 });
  let rows = Array.from({ length: 5000 }, (_, i) => make(i));
  const index = createLogViewIndex(), query = () => index.query({}, { base: request, request: ++request });
  index.sync({ reset: true, upsertRows: rows }); query();
  for (let round = 0; round < 5; round++) {
    const n = round === 1 ? 400 : 17, added = Array.from({ length: n }, (_, i) => make(rows.at(-1).id + 1 + i));
    index.sync({ removedIds: rows.slice(0, n).map(r => r.id), upsertRows: added });
    rows = rows.slice(n).concat(added);
    reads = 0; const fast = query();
    assert.ok(reads < 1000, `re-read ${reads} old timestamps`);
    const full = createLogQuery(rows); rows.forEach(full.visit); const expected = full.finish();
    for (const key of ['issues', 'ungroupedIssueCount', 'counts', 'total']) assert.deepEqual(fast[key], expected[key], key);
  }
});
