import test from 'node:test';
import assert from 'node:assert/strict';
import { nextSizeIds, totalSizeLabel } from '../src/shared/artifactSizes.js';
test('measure selection and visible results first; size sorting eventually measures every matching row exactly once', () => {
  const rows = Array.from({length: 70}, (_, i) => ({id: String(i)}));
  rows[1].sizeBytes = null;
  assert.deepEqual(nextSizeIds(rows, [rows[69]], 3, 'newest'), ['69','0','2']);
  const seen = new Set();
  for (let ids = nextSizeIds(rows, [], 3, 'size'); ids.length; ids = nextSizeIds(rows, [], 3, 'size')) {
    assert.ok(ids.length <= 32);
    for (const id of ids) { assert.equal(seen.has(id), false); seen.add(id); rows[Number(id)].sizeBytes = 0; }
  }
  assert.equal(seen.size, 69);
  assert.equal(totalSizeLabel([{sizeBytes: null}]), '容量未知');
  assert.equal(totalSizeLabel([{sizeBytes: 0}]), '0 B');
});
