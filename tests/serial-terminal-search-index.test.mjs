import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSerialSearchIndex } from '../src/shared/serialTerminalSearchIndex.js';

const cell = (chars = '', width = 1) => ({
  getChars: () => chars,
  getWidth: () => width,
  getCode: () => chars.codePointAt(0) || 0,
});

function line(input, isWrapped = false) {
  const cells = typeof input === 'string' ? [...input].map(char => cell(char)) : input;
  return {
    isWrapped,
    length: cells.length,
    getCell: column => cells[column],
    translateToString(trimRight, from = 0, to = cells.length) {
      const visible = cells.slice(from, to).filter(entry => entry.getWidth() > 0);
      if (trimRight) while (visible.length && visible.at(-1).getCode() === 0) visible.pop();
      return visible.map(entry => entry.getChars() || ' ').join('');
    },
  };
}

const term = (cols, lines) => ({
  cols,
  buffer: { active: { getLine: row => lines[row], length: lines.length } },
});

test('counts literal same-line matches in reading order and returns exact ordinals', () => {
  const terminal = term(24, [line('before T t t'), line('nothing'), line('a t and t')]);
  const index = buildSerialSearchIndex(terminal, 't');
  assert.equal(index.count, 6);
  assert.deepEqual(index.at(1), { row: 0, col: 7, length: 1 });
  assert.deepEqual(index.at(3), { row: 0, col: 11, length: 1 });
  assert.deepEqual(index.at(5), { row: 2, col: 2, length: 1 });
  assert.deepEqual(index.at(6), { row: 2, col: 8, length: 1 });
  assert.equal(index.ordinalAt({ x: 2, y: 2 }), 5);
  assert.equal(index.ordinalAt({ x: 3, y: 2 }), 0);
  assert.equal(index.at(0), null);
  assert.equal(index.at(7), null);
});

test('treats regex syntax literally, starts a new search cleanly and counts non-overlapping matches', () => {
  const terminal = term(25, [line('xxx aaaa [EdP] [edp]')]);
  const literal = buildSerialSearchIndex(terminal, '[edp]');
  assert.equal(literal.count, 2);
  assert.deepEqual(literal.at(2), { row: 0, col: 15, length: 5 });
  const overlap = buildSerialSearchIndex(terminal, 'aa');
  assert.equal(overlap.count, 2);
  assert.deepEqual(overlap.at(2), { row: 0, col: 6, length: 2 });
  for (const query of ['missing', ' ', '\\']) {
    const empty = buildSerialSearchIndex(terminal, query);
    assert.equal(empty.count, 0);
    assert.equal(empty.at(1), null);
    assert.equal(empty.ordinalAt({ x: 0, y: 0 }), 0);
  }
});

test('matches across wrapped CJK text and does not count a wide-character padding cell', () => {
  const terminal = term(4, [
    line([cell('A'), cell('B'), cell('C'), cell()]),
    line([cell('界', 2), cell('', 0), cell('T'), cell('X')], true),
    line('NEXT'),
  ]);
  const joined = buildSerialSearchIndex(terminal, 'C界t');
  assert.equal(joined.count, 1);
  assert.deepEqual(joined.at(1), { row: 0, col: 2, length: 5 });
  assert.equal(joined.ordinalAt({ x: 2, y: 0 }), 1);
  const wide = buildSerialSearchIndex(terminal, '界');
  assert.deepEqual(wide.at(1), { row: 1, col: 0, length: 2 });
  assert.equal(wide.ordinalAt({ x: 0, y: 1 }), 1);
  assert.equal(wide.ordinalAt({ x: 3, y: 0 }), 0);
  assert.deepEqual(buildSerialSearchIndex(terminal, 'ABC').at(1), { row: 0, col: 0, length: 3 });
  assert.equal(buildSerialSearchIndex(terminal, 'XNEXT').count, 0);
});

test('preserves column offsets with combined/emoji cells and case-insensitive Unicode', () => {
  const terminal = term(12, [line([cell('İ'), cell('🧪', 2), cell('', 0), cell('T'), cell('e\u0301'), cell('t')])]);
  const index = buildSerialSearchIndex(terminal, 't');
  assert.deepEqual(index.at(1), { row: 0, col: 3, length: 1 });
  assert.deepEqual(index.at(2), { row: 0, col: 5, length: 1 });
  assert.equal(index.ordinalAt({ x: 5, y: 0 }), 2);
  const accent = buildSerialSearchIndex(terminal, '\u0301');
  assert.deepEqual(accent.at(1), { row: 0, col: 4, length: 1 });
  assert.equal(accent.ordinalAt({ x: 4, y: 0 }), 1);
});

test('counts larger retained buffers without the addon’s decoration limit', () => {
  const terminal = term(10, Array.from({ length: 1007 }, (_, i) => line('boot t', i === 0)));
  const index = buildSerialSearchIndex(terminal, 't');
  assert.equal(index.count, 2014);
  assert.deepEqual(index.at(1001), { row: 500, col: 3, length: 1 });
  assert.equal(index.ordinalAt({ x: 5, y: 1006 }), 2014);
});
