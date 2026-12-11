'use strict';

const STRESS_LOOP_LIMITS = Object.freeze({ count: 10000, durationMs: 24 * 60 * 60 * 1000, intervalMs: 600000 });

function readLoop(raw) {
  const { durationMs = 0, intervalMs = 1000 } = raw || {};
  const count = raw?.count ?? raw?.times;
  return { count: Number(count === undefined ? 1 : count), durationMs: Number(durationMs), intervalMs: Number(intervalMs) };
}

function normalizeStressLoop(raw) {
  const loop = readLoop(raw);
  const defaults = readLoop();
  for (const [field, max] of Object.entries(STRESS_LOOP_LIMITS)) {
    if (!Number.isFinite(loop[field])) loop[field] = defaults[field];
    loop[field] = Math.max(0, Math.min(max, loop[field]));
  }
  if (!loop.count && !loop.durationMs) loop.count = 1;
  return { ...loop, continueOnError: raw?.continueOnError !== false };
}

function stressPlan(script) {
  const stress = script?.mode === 'stress' || script?.type === 'stress';
  const loop = readLoop(stress ? script.loop || script.stress : null);
  if (Object.entries(STRESS_LOOP_LIMITS).some(([field, max]) =>
    !Number.isSafeInteger(loop[field]) || loop[field] < 0 || loop[field] > max)) return null;
  return { stress, ...loop, attempts: loop.count || (loop.durationMs > 0 ? null : 1) };
}

module.exports = { STRESS_LOOP_LIMITS, normalizeStressLoop, stressPlan };
