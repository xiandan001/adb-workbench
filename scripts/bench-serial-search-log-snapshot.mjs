// Run against a source directory (including a frozen pre-change tree). No device or model I/O.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const root = resolve(process.argv[2] || '.');
const shared = name => import(pathToFileURL(resolve(root, 'src/shared', name + '.js')));
const { createSerialTerminalSearch } = await shared('serialTerminalSearch');
const markerFns = await shared('logMarkers');
const snapshots = await shared('logSessionSnapshot');
const median = durations => Number(durations.toSorted((a, b) => a - b)[Math.floor(durations.length / 2)].toFixed(3));
const rows = 50000;
const sha = value => createHash('sha256').update(value).digest('hex').slice(0, 16);

function serial(query) {
  const values = Array.from({ length: rows + 6 * 30 }, (_, i) =>
    ('[' + i + '] display ' + (i % 100 ? 'dsi' : 'edp') + ' panel status=on, refresh=60Hz, received output for test progress.').padEnd(90, 'x'));
  const digest = sha(values.join('\n'));
  let first = 0, reads = 0, parsed, result, selection;
  const buffer = {
    type: 'normal', baseY: rows - 24, cursorY: 23, viewportY: 0, length: rows,
    getLine(row) {
      if (row < 0 || row >= rows) return undefined;
      const text = values[row + first];
      return { length: text.length, isWrapped: false, translateToString() { reads++; return text; },
        getCell(col) { return { getWidth: () => 1, getChars: () => text[col], getCode: () => text.charCodeAt(col) }; } };
    },
  };
  const term = {
    cols: 90, rows: 24, buffer: { active: buffer },
    registerMarker(offset) {
      const absolute = first + buffer.baseY + buffer.cursorY + offset;
      return { get line() { return absolute - first; }, get isDisposed() { return absolute < first; }, dispose() {} };
    },
    select(x, y) { selection = { start: { x, y } }; },
    getSelectionPosition() { return selection; }, clearSelection() { selection = null; },
    onWriteParsed(fn) { parsed = fn; return { dispose() {} }; }, onResize() { return { dispose() {} }; },
    scrollToLine(y) { buffer.viewportY = y; },
  };
  const search = createSerialTerminalSearch({ term, onResult: (_, value) => { result = value; }, onSearchSelection() {} });
  const firstAt = performance.now();
  search.find(query, true);
  const initialMs = performance.now() - firstAt;
  const elapsed = [], touched = [], counts = [];
  for (let batch = 0; batch < 6; batch++) {
    first += 30;
    if (selection) selection.start.y -= 30;
    reads = 0;
    const start = performance.now();
    parsed();
    search.find(query, true);
    const ms = performance.now() - start;
    if (batch) { elapsed.push(ms); touched.push(reads); }
    const expected = values.slice(first, first + rows).reduce((n, text) => n + text.split(query).length - 1, 0);
    assert.equal(result.total, expected);
    counts.push([result.current, result.total, selection.start.x, selection.start.y]);
  }
  search.dispose();
  return { query, rows, digest, firstSearchMs: +initialMs.toFixed(3), medianLiveNextMs: median(elapsed), medianRowsScanned: median(touched), outputDigest: sha(JSON.stringify(counts)), finalMatches: counts.at(-1)[1] };
}

function logs(bytes) {
  const entries = Array.from({ length: rows }, (_, id) => ({ id, ts: 1700000000000 + id, source: 'main', raw: (id + ' request completed ').padEnd(bytes, 'x') }));
  const markers = [6, 103, 4096, 47011].map(id => markerFns.captureLogMarker(entries[id], entries, 'device-A', 'marker', 'mark-' + id, 1));
  const value = { documentId: 'fixture', sourceIdentity: 'capture', deviceId: 'device-A', markers, entries, windowRows: entries,
    filtered: entries.filter(row => row.id % 2 === 0), source: 'live', name: 'Test', buffers: ['main'], evidence: [], selectedIssue: { context: [entries[103]] } };
  const source = readFileSync(resolve(root, 'src/components/LogAnalyzer.jsx'), 'utf8');
  const body = source.slice(source.indexOf('  function getSnapshot('), source.indexOf('  function sessionSaved('));
  assert.ok(body.includes('freezeLogSessionSnapshot'), 'LogAnalyzer snapshot method changed');
  const get = vm.runInNewContext(body + '\ngetSnapshot', {
    ...markerFns, ...snapshots, latestDocument: { current: value }, aiTurnsRef: { current: [] }, aiContentVersionRef: { current: { revision: 1 } },
    captureSessionRef: { current: {} }, tr: text => text,
  });
  const stats = {};
  for (const scope of ['loaded', 'filtered', 'issue']) {
    const elapsed = [];
    let snapshot;
    for (let i = 0; i < 6; i++) {
      const t = performance.now();
      snapshot = get(scope);
      if (i) elapsed.push(performance.now() - t);
    }
    const ids = snapshot.markers.map(m => m.entry.id);
    assert.deepEqual(ids, scope === 'loaded' ? [6, 103, 4096, 47011] : scope === 'filtered' ? [6, 4096] : [103]);
    const hash = createHash('sha256');
    for (const row of snapshot.entries) hash.update(row.raw);
    hash.update(JSON.stringify([snapshot.markers, snapshot.evidence, snapshot.uiRevision]));
    stats[scope] = { medianMs: median(elapsed), rows: snapshot.entries.length, markerIds: ids, digest: hash.digest('hex').slice(0, 16) };
  }
  return { bytes, ...stats };
}

console.log(JSON.stringify({ node: process.version, serial: ['e', 'edp'].map(serial), snapshots: [256, 1024].map(logs) }, null, 2));
