import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createLogQuery, createLogViewIndex } from '../src/shared/logWorkbenchModel.js';
import { normalizeLogFilter, saveLogPreset, readLogPresets } from '../src/shared/logWorkspace.js';
import { defaultLogView, defaultLogViewPreferences, normalizeLogViewPreferences } from '../src/shared/logViewPreferences.js';
import { filterEntries } from '../src/shared/filter.js';

const require = createRequire(import.meta.url);
const row = (id, level, extra) => ({ id, level, raw: 'sample', ...extra });
const query = (rows, options) => {
  const q = createLogQuery(rows, options);
  rows.forEach(q.visit);
  return q.finish();
};

test('one exact level limits rows and issues, not sibling counts after text, deduplication and time filters', () => {
  const rows = [row(1, 'D'), row(2, 'E'), row(3, 'E'), row(4, 'F'), row(5, 'I', { raw: 'hidden' }), row(6, 'W'), row(7, undefined)];
  const filter = { text: 'sample', level: 'D', minLevel: 'E', hideRepeats: true };
  const result = query(rows, { filter });
  assert.deepEqual(result.ids, [1]);
  assert.equal(result.issues.length, 0);
  assert.deepEqual(result.counts, { V: 0, D: 1, I: 0, W: 1, E: 1, F: 1, A: 0 });
  const recent = query(rows.map(item => ({ ...item, receivedAt: item.id })), {
    filter, timeRange: { kind: 'recent', durationMs: 4, basis: 'received' },
  });
  assert.deepEqual(recent.ids, []);
  assert.deepEqual(recent.counts, { ...result.counts, D: 0 });
});

test('exact level rolling counters evict hidden and visible rows without scanning existing rows', () => {
  const index = createLogViewIndex({ limit: 4 });
  const options = { filter: { level: 'W', tag: 'net' } };
  const make = (id, level) => row(id, level, { tag: 'net' });
  index.sync({ upsertRows: [make('a', 'D'), make('b', 'W'), make('c', 'F'), row('d', 'E')] });
  const first = index.query(options, { request: 1 });
  assert.deepEqual(first.ids, ['b']);
  assert.equal(first.counts.D, 1);
  index.sync({ upsertRows: [make('e', 'W'), make('f', 'E')] });
  const next = index.query(options, { request: 2, base: 1 });
  assert.equal(next.evaluatedRows, 2);
  assert.deepEqual(next.addedIds, ['e']);
  assert.equal(next.droppedMatches, 1);
  assert.deepEqual(next.counts, { V: 0, D: 0, I: 0, W: 1, E: 1, F: 1, A: 0 });
});

test('exact level and no live PIDs survive presets, sessions, preferences and worksets', () => {
  const expected = { level: 'W', pkg: 'com.example' };
  const source = { ...expected, foregroundPids: [55], minLevel: 'E' };
  const state = { deviceId: 'test', filter: expected, buffers: ['main'] };
  assert.deepEqual(normalizeLogFilter(source), expected);
  const cache = new Map();
  const storage = { getItem: key => cache.get(key), setItem: (key, value) => cache.set(key, value) };
  saveLogPreset(storage, [], { name: 'test', filter: source, buffers: ['main'] }, 'id1');
  const migrated = require('../electron/lib/data-migration-policy.cjs').normalizePreferences(Object.fromEntries(cache));
  assert.deepEqual(readLogPresets({ getItem: key => migrated[key] })[0].filter, expected);
  const session = require('../electron/lib/log-sessions.cjs').normalizeSession({
    name: 'test', source: 'realtime', filter: source, aiTurns: [], entries: [row('w', 'W')],
  });
  assert.deepEqual(session.filter, expected);
  const prefs = { ...defaultLogViewPreferences(), views: [{ ...defaultLogView(), ...state, source: 'realtime' }] };
  const normalized = normalizeLogViewPreferences(prefs);
  assert.deepEqual(normalized.views[0].filter, expected);
  assert.deepEqual(require('../electron/lib/log-view-preferences.cjs').normalizeLogViewPreferences(prefs), normalized);
  assert.deepEqual(require('../electron/lib/workbench-worksets-policy.cjs').normalizePart('logs', state), state);
});

test('exact filtering has the same results on the legacy worker and renderer', async () => {
  const { queryLogEntries } = require('../electron/lib/log-filter-client.cjs');
  const rows = [row('e', 'E'), row('w', 'W'), row('d', 'D'), row('u')];
  const filter = { level: 'W', minLevel: 'E' };
  assert.deepEqual(filterEntries(rows, filter), [rows[1]]);
  assert.deepEqual((await queryLogEntries(rows, filter)).entries, [rows[1]]);
});
