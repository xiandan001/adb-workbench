import assert from 'node:assert/strict';
import test from 'node:test';
import { createSerialTerminalSearch } from '../src/shared/serialTerminalSearch.js';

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
