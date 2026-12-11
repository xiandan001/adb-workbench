const test = require('node:test');
const assert = require('node:assert/strict');
const { STRESS_LOOP_LIMITS, normalizeStressLoop, stressPlan } = require('../electron/lib/task-stress-loop.cjs');

test('protocol schedules and ordinary runners interpret round, duration, and legacy inputs alike', () => {
  for (const [loop, attempts] of [[{ times: 101, intervalMs: 0 }, 101], [{ count: 0, durationMs: 60000, intervalMs: 61000 }, null],
    [{ count: 0, durationMs: 0 }, 1], [STRESS_LOOP_LIMITS, STRESS_LOOP_LIMITS.count]]) {
    const normalized = normalizeStressLoop(loop);
    assert.equal(stressPlan({ type: 'stress', stress: loop }).attempts, attempts);
    assert.equal(stressPlan({ mode: 'stress', loop: normalized }).attempts, attempts);
  }
  assert.equal(stressPlan({ mode: 'replay', loop: { count: 500 } }).attempts, 1);
  for (const [field, max] of Object.entries(STRESS_LOOP_LIMITS)) {
    for (const value of [-1, max + 1, 0.5, Number.NaN]) assert.equal(stressPlan({ mode: 'stress', loop: { [field]: value } }), null);
  }
});
