const EMPTY = Object.freeze({ count: 0, at: () => null, ordinalAt: () => 0 });

function literalPattern(text) {
  return new RegExp(text.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'giu');
}

function lowerBound(length, isBefore) {
  let left = 0;
  let right = length;
  while (left < right) {
    const middle = (left + right) >>> 1;
    if (isBefore(middle)) left = middle + 1;
    else right = middle;
  }
  return left;
}

function cellTextLength(cell) {
  return cell?.getWidth() ? cell.getChars().length || 1 : 0;
}

function columnAt(line, cols, offset, end, reuseCell) {
  const limit = Math.min(line.length, cols);
  let read = 0;
  for (let col = 0; col < limit; col++) {
    const cell = line.getCell(col, reuseCell);
    const len = cellTextLength(cell);
    if (!len) continue;
    if (offset === read) return col;
    if (offset < read + len) return end ? col + cell.getWidth() : col;
    read += len;
    if (offset === read) return col + cell.getWidth();
  }
  return limit;
}

function coordinatesAt(buffer, group, cols, offset, end, reuseCell) {
  const { offsets } = group;
  // A start at a wrap boundary is in the next row. An end at that
  // boundary stays on the preceding row so it never highlights padding.
  const rowOffset = lowerBound(offsets.length - 1,
    i => end ? offsets[i + 1] < offset : offsets[i + 1] <= offset);
  const row = group.row + rowOffset;
  const line = buffer.getLine(row);
  return line ? { row, col: columnAt(line, cols, offset - offsets[rowOffset], end, reuseCell) } : null;
}

function logicalLine(buffer, row, cols) {
  const chunks = [];
  const offsets = [];
  let length = 0;
  let line = buffer.getLine(row);
  while (line) {
    const next = buffer.getLine(row + 1);
    const wrapped = next?.isWrapped === true;
    let endColumn = Math.min(line.length, cols);
    if (wrapped && endColumn) {
      const last = line.getCell(endColumn - 1);
      // xterm leaves one null cell here if a double-width character
      // could not fit at the end of this screen row.
      if (last?.getCode() === 0 && last.getWidth() === 1 && next.getCell(0)?.getWidth() === 2) endColumn--;
    }
    const text = line.translateToString(!wrapped, 0, endColumn);
    offsets.push(length);
    chunks.push(text);
    length += text.length;
    row++;
    line = wrapped ? next : undefined;
  }
  return { text: chunks.join(''), offsets, nextRow: row };
}

/** Literal, case-insensitive search of the current visible/retained xterm buffer. */
export function buildSerialSearchIndex(term, query) {
  const buffer = term.buffer?.active;
  const cols = term.cols;
  if (!buffer || !Number.isInteger(cols) || cols < 1 || typeof query !== 'string' || !query.trim()) return EMPTY;
  const groups = [];
  let count = 0;
  const pattern = literalPattern(query);
  for (let row = 0; row < buffer.length;) {
    const { text, offsets, nextRow } = logicalLine(buffer, row, cols);
    const matches = [];
    pattern.lastIndex = 0;
    let found;
    while ((found = pattern.exec(text))) matches.push(found.index, pattern.lastIndex);
    if (matches.length) {
      // Keep compact pairs of UTF-16 offsets, not decorations, DOM nodes
      // or duplicated text. Number of pairs is bounded by retained cells.
      groups.push({ row, nextRow, offsets, textLength: text.length, preceding: count, matches: Uint32Array.from(matches) });
      count += matches.length / 2;
    }
    row = Math.max(row + 1, nextRow);
  }
  const reuseCell = buffer.getNullCell?.();

  function at(index) {
    if (!Number.isInteger(index) || index < 1 || index > count) return null;
    const group = groups[lowerBound(groups.length, i => groups[i].preceding + groups[i].matches.length / 2 < index)];
    const local = (index - group.preceding - 1) * 2;
    const start = coordinatesAt(buffer, group, cols, group.matches[local], false, reuseCell);
    const end = coordinatesAt(buffer, group, cols, group.matches[local + 1], true, reuseCell);
    if (!start || !end) return null;
    return { ...start, length: Math.max(1, (end.row - start.row) * cols + end.col - start.col) };
  }

  function ordinalAt(position) {
    const { x, y } = position || {};
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= cols || y < 0) return 0;
    const group = groups[lowerBound(groups.length, i => groups[i].nextRow <= y)];
    if (!group || y < group.row) return 0;
    const line = buffer.getLine(y);
    if (!line || x >= line.length) return 0;
    const rowOffset = y - group.row;
    const rowLimit = group.offsets[rowOffset + 1] ?? group.textLength;
    let offset = group.offsets[rowOffset];
    for (let col = 0; col < x; col++) offset += cellTextLength(line.getCell(col, reuseCell));
    const len = cellTextLength(line.getCell(x, reuseCell));
    const local = lowerBound(group.matches.length / 2, i => group.matches[i * 2] < offset);
    return group.matches[local * 2] < Math.min(rowLimit, offset + len) ? group.preceding + local + 1 : 0;
  }

  return { count, at, ordinalAt };
}
