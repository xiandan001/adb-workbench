import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { createSerialTerminalSearch } from '../src/shared/serialTerminalSearch.js';
import { buildSerialSearchIndex } from '../src/shared/serialTerminalSearchIndex.js';

function fixture(rows = ['one t then t', 'last t']) {
  const highlights = [], reports = [], selects = [], scrolls = [];
  let selection, writes;
  const cols = 24;
  let search;
  const term = {
    cols, rows: 2,
    buffer: { active: {
      viewportY: 0,
      get length() { return rows.length; },
      getLine(row) {
        if (rows[row] == null) return undefined;
        const text = rows[row].padEnd(cols, ' ');
        return {
          length: cols, isWrapped: false,
          translateToString(trim, start = 0, end = cols) { const value = text.slice(start, end); return trim ? value.trimEnd() : value; },
          getCell(column) { const char = text[column]; return { getWidth: () => 1, getChars: () => char, getCode: () => char.charCodeAt(0) }; },
        };
      },
      getNullCell() { return {}; },
    } },
    select(x, y, length) {
      selection = { start: { x, y }, end: { x: x + length, y } };
      selects.push({ x, y });
      assert.equal(search.selectionChanged(), false, 'search selection is not manual evidence');
    },
    getSelectionPosition() { return selection; },
    clearSelection() { selection = undefined; },
    scrollToLine(row) { scrolls.push(row); },
    onWriteParsed(listener) { writes = listener; return { dispose() { writes = undefined; } }; },
    onResize() { return { dispose() {} }; },
  };
  search = createSerialTerminalSearch({ term, onResult: (result, value) => reports.push({ result, value }),
    onSearchSelection() {}, onHighlight: value => highlights.push(value) });
  return { search, term, highlights, reports, selects, scrolls,
    append(line) { rows.push(line); writes?.(); },
    count: () => reports.at(-1)?.value,
  };
}

test('numbering follows full navigation, resets on query change and wraps in both directions', t => {
  const { search, count } = fixture(['key key', 'key']);
  t.after(() => search.dispose());
  search.find('key');
  assert.deepEqual(count(), { current: 1, total: 3 });
  search.find('key');
  assert.deepEqual(count(), { current: 2, total: 3 });
  search.find('key');
  assert.deepEqual(count(), { current: 3, total: 3 });
  search.find('key');
  assert.deepEqual(count(), { current: 1, total: 3 });
  search.find('key', true);
  assert.deepEqual(count(), { current: 3, total: 3 });
  search.find('missing');
  assert.deepEqual(count(), { current: 0, total: 0 });
  search.clear();
  assert.equal(count(), null);
});

test('only search-owned selections use strong highlight and clear preserves manual selection', t => {
  const { search, highlights, term, count } = fixture(['panel[0] panel[0]']);
  t.after(() => search.dispose());
  search.find('panel[0]');
  assert.deepEqual(count(), { current: 1, total: 2 });
  search.find('panel[0]');
  assert.deepEqual(highlights, [true]);
  assert.equal(search.selectionChanged(), true);
  assert.deepEqual(highlights, [true, false]);
  search.clear();
  assert.ok(term.getSelectionPosition());
});

test('appended output recounts without moving selection or viewport', async t => {
  const { search, count, append, selects, scrolls } = fixture(['key']);
  t.after(() => search.dispose());
  search.find('key');
  append('another key');
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.deepEqual(count(), { current: 1, total: 2 });
  assert.equal(selects.length, 1);
  assert.deepEqual(scrolls, []);
});

function liveFixture(values) {
  let removed = 0, reads = 0, parsed, resized, selected, count;
  const markers = new Set();
  const buffer = {
    type: 'normal', cursorY: 2, viewportY: 0,
    get baseY() { return values.length - 3; },
    get length() { return values.length; },
    getLine(i) {
      if (!values[i]) return undefined;
      const [text, isWrapped = false] = values[i];
      return { isWrapped, length: text.length, translateToString() { reads++; return text; },
        getCell(col) { return { getChars: () => text[col], getWidth: () => 1, getCode: () => text.charCodeAt(col) }; } };
    },
  };
  const term = {
    cols: 8, rows: 3, buffer: { active: buffer },
    registerMarker(n) {
      const absolute = removed + buffer.baseY + buffer.cursorY + n;
      const marker = { get line() { return absolute - removed; }, get isDisposed() { return absolute < removed; }, dispose() { markers.delete(marker); } };
      markers.add(marker); return marker;
    },
    getSelectionPosition: () => selected, select(x, y) { selected = { start: { x, y } }; },
    clearSelection() { selected = null; }, scrollToLine() {},
    onWriteParsed(listener) { parsed = listener; return { dispose() {} }; },
    onResize(listener) { resized = listener; return { dispose() {} }; },
  };
  const search = createSerialTerminalSearch({ term, onResult: (_status, numbers) => { count = numbers; }, onSearchSelection() {} });
  return { term, search, markers, count: () => count, readCount() { const n = reads; reads = 0; return n; },
    trim(amount, ...next) { removed += amount; values.splice(0, amount); values.push(...next);
      if (selected && (selected.start.y -= amount) < 0) selected = null;
      parsed(); }, write() { parsed(); }, resize() { resized(); } };
}

test('retained search reuses closed rows across eviction, terminal rewrites, and navigation', t => {
  const values = Array.from({ length: 5000 }, () => ['key']);
  const live = liveFixture(values);
  t.after(() => live.search.dispose());
  live.search.find('key', true);
  assert.deepEqual(live.count(), { current: 5000, total: 5000 });
  live.readCount();
  live.trim(30, ...Array.from({length:30}, () => ['key key']));
  live.search.find('key');
  assert.deepEqual(live.count(), { current: 4971, total: 5030 });
  assert.ok(live.readCount() <= 36, 'only new output and prior mutable screen should be read');
  values[4999] = ['replace'];
  live.write(); live.search.find('key', true);
  assert.deepEqual(live.count(), { current: 4970, total: 5028 });
  assert.ok(live.readCount() <= 5);
  live.search.clear();
  assert.equal(live.markers.size, 0);
});

test('continuous writes cannot postpone a visible updated match count indefinitely', async t => {
  const values = Array.from({ length: 100 }, () => ['key']);
  const live = liveFixture(values); t.after(() => live.search.dispose());
  live.search.find('key');
  for (let i = 0; i < 5; i++) {
    values.push(['key']); live.write();
    await new Promise(resolve => setTimeout(resolve, 45));
  }
  assert.ok(live.count().total > 100);
  assert.equal(live.count().current, 1);
});

test('eviction of a wrapped prefix, resize and reset preserve exact matching', t => {
  const values = [['xxxxxxaa'], ['ab',true], ['aab'], ['fill'], ['fill'], ['tail'], ['tail'], ['tail']];
  const live = liveFixture(values); t.after(() => live.search.dispose());
  live.search.find('aab');
  assert.deepEqual(live.count(), { current: 1, total: 2 });
  live.trim(1, ['aab']); live.search.find('aab');
  assert.deepEqual(live.count(), { current: 1, total: 2 });
  assert.deepEqual(live.term.getSelectionPosition().start, { x: 0, y: 1 });
  values[0] = ['aab']; live.resize(); live.search.find('aab');
  assert.deepEqual(live.count(), { current: 3, total: 3 });
  live.trim(values.length, ['x'], ['y'], ['aab']); live.search.find('aab');
  assert.deepEqual(live.count(), { current: 1, total: 1 });
});

test('typed query is chunked and clear cancels pending chunks without resurrecting old counts', async t => {
  const values = Array.from({ length: 5001 }, () => ['key']);
  const live = liveFixture(values); t.after(() => live.search.dispose());
  live.search.start('key');
  assert.equal(live.readCount(), 0);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(live.readCount(), 2000);
  live.search.clear();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(live.count(), null);
  assert.equal(live.markers.size, 0);
  live.search.start('key');
  for (let turns = 0; !live.count() && turns < 50; turns++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(live.count(), { current: 1, total: values.length });
});

test('real xterm scrollback markers match a full scan through partial wraps, ANSI rewrites, rollover and alternate screen', async t => {
  const { Terminal } = createRequire(import.meta.url)('@xterm/xterm');
  const terminal = new Terminal({ cols: 13, rows: 4, scrollback: 52 });
  const write = value => new Promise(resolve => terminal.write(value, resolve));
  let selected, result;
  const term = {
    get cols() { return terminal.cols; }, get rows() { return terminal.rows; }, buffer: terminal.buffer,
    registerMarker: offset => terminal.registerMarker(offset), onWriteParsed: fn => terminal.onWriteParsed(fn), onResize: fn => terminal.onResize(fn),
    select(x, y, length) {
      this.clearSelection();
      const { cursorY, baseY } = terminal.buffer.active;
      selected = { x, length, marker: terminal.registerMarker(y - baseY - cursorY) };
    },
    getSelectionPosition() { return selected && !selected.marker.isDisposed ? { start: { x: selected.x, y: selected.marker.line } } : null; },
    clearSelection() { selected?.marker.dispose(); selected = undefined; },
    scrollToLine() {},
  };
  const search = createSerialTerminalSearch({ term, onResult: (_status, value) => { result = value; }, onSearchSelection() {} });
  t.after(() => { search.dispose(); term.clearSelection(); terminal.dispose(); });
  await write('key note 界 🧪 key\r\n'.repeat(60));
  search.find('key');
  const check = () => {
    const full = buildSerialSearchIndex(term, 'key');
    const current = full.ordinalAt(term.getSelectionPosition()?.start);
    const next = full.count ? current % full.count + 1 : 0;
    search.find('key');
    assert.deepEqual(result, { current: next, total: full.count });
    if (next) assert.deepEqual({ row: selected.marker.line, col: selected.x, length: selected.length }, full.at(next));
  };
  for (const next of ['key', '\r\x1b[2Kgone', '\x1b[2A\rkey', '\r\nkey 界 1234567890 key\r\n'.repeat(4),
    '0123456789'.repeat(5) + 'key', '\r\nnew key\r\n'.repeat(83), '\x1b[3J', '\x1b[?1049halt key', '\x1b[?1049l']) {
    await write(next);
    check();
  }
  terminal.resize(17, 6); check();
  terminal.reset(); search.reset(); check();
});
