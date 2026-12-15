const EMPTY = Object.freeze({ count: 0, at: () => null, ordinalAt: () => 0 });

function literalPattern(text, caseSensitive) {
  return new RegExp(text.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), caseSensitive ? 'gu' : 'giu');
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

function coordinatesAt(buffer, group, cols, offset, end, reuseCell, baseRow) {
  const { offsets } = group;
  // A start at a wrap boundary is in the next row. An end at that
  // boundary stays on the preceding row so it never highlights padding.
  const rowOffset = lowerBound(offsets.length - 1,
    i => end ? offsets[i + 1] < offset : offsets[i + 1] <= offset);
  const row = group.row + rowOffset - baseRow;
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

/** Closed rows use absolute row and match numbers, so a scroll never renumbers the retained lines. */
export function createSerialSearchIndex(term, query, { caseSensitive = false } = {}) {
  const buffer = term.buffer?.active;
  const cols = term.cols;
  if (!buffer || !Number.isInteger(cols) || cols < 1 || typeof query !== 'string' || !query.trim()) return EMPTY;
  const groups = [];
  let baseRow = 0, preceding = 0, scanned = 0;
  const pattern = literalPattern(query, caseSensitive);
  const endOf = group => group.preceding + group.matches.length / 2;
  const count = () => groups.length ? endOf(groups.at(-1)) - preceding : 0;

  function scanLine(row, prepend = false) {
    const { text, offsets, nextRow } = logicalLine(buffer, row, cols);
    const matches = [];
    pattern.lastIndex = 0;
    let found;
    while ((found = pattern.exec(text))) matches.push(found.index, pattern.lastIndex);
    if (matches.length) {
      // Keep compact pairs of UTF-16 offsets, not decorations, DOM nodes
      // or duplicated text. Number of pairs is bounded by retained cells.
      if (prepend) preceding -= matches.length / 2;
      const group = { row: baseRow + row, nextRow: baseRow + nextRow, offsets, textLength: text.length,
        preceding: prepend ? preceding : preceding + count(), matches: Uint32Array.from(matches) };
      if (prepend) groups.unshift(group); else groups.push(group);
    }
    return Math.max(row + 1, nextRow);
  }

  function rescanFrom(row, trimmed) {
    baseRow += trimmed;
    groups.length = lowerBound(groups.length, i => groups[i].nextRow <= baseRow + row);
    if (trimmed) {
      groups.splice(0, lowerBound(groups.length, i => groups[i].row < baseRow));
      preceding = groups[0]?.preceding || 0;
      // A match can straddle the evicted boundary, even for a literal search.
      if (row > 0 && buffer.getLine(0)?.isWrapped) scanLine(0, true);
    }
    scanned = row;
  }

  function scan(maxRows = Infinity) {
    const stop = Math.min(buffer.length, scanned + maxRows);
    while (scanned < stop) scanned = scanLine(scanned);
    return scanned >= buffer.length;
  }

  function anchor() {
    if (!Number.isInteger(buffer.baseY) || !Number.isInteger(buffer.cursorY) ||
        buffer.type !== 'normal' || !term.registerMarker) return null;
    // Every screen row can be rewritten by cursor controls. Include the preceding
    // logical line as well: it may be joined to the screen by a wrap.
    let row = Math.min(scanned, Math.max(0, buffer.baseY - 1));
    while (row > 0 && buffer.getLine(row)?.isWrapped) row--;
    const marker = term.registerMarker(row - buffer.baseY - buffer.cursorY);
    if (!marker) return null;
    return { marker, row };
  }

  const reuseCell = buffer.getNullCell?.();

  function at(index) {
    if (!Number.isInteger(index) || index < 1 || index > count()) return null;
    index += preceding;
    const group = groups[lowerBound(groups.length, i => endOf(groups[i]) < index)];
    const local = (index - group.preceding - 1) * 2;
    const start = coordinatesAt(buffer, group, cols, group.matches[local], false, reuseCell, baseRow);
    const end = coordinatesAt(buffer, group, cols, group.matches[local + 1], true, reuseCell, baseRow);
    if (!start || !end) return null;
    return { ...start, length: Math.max(1, (end.row - start.row) * cols + end.col - start.col) };
  }

  function ordinalAt(position) {
    const { x, y } = position || {};
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= cols || y < 0) return 0;
    const group = groups[lowerBound(groups.length, i => groups[i].nextRow <= y + baseRow)];
    if (!group || y + baseRow < group.row) return 0;
    const line = buffer.getLine(y);
    if (!line || x >= line.length) return 0;
    const rowOffset = y + baseRow - group.row;
    const rowLimit = group.offsets[rowOffset + 1] ?? group.textLength;
    let offset = group.offsets[rowOffset];
    for (let col = 0; col < x; col++) offset += cellTextLength(line.getCell(col, reuseCell));
    const len = cellTextLength(line.getCell(x, reuseCell));
    const local = lowerBound(group.matches.length / 2, i => group.matches[i * 2] < offset);
    return group.matches[local * 2] < Math.min(rowLimit, offset + len) ? group.preceding - preceding + local + 1 : 0;
  }

  // Visit only cells on screen, even for a very long wrapped logical line.
  function visitRows(first, end, paint) {
    let i = lowerBound(groups.length, n => groups[n].nextRow <= first + baseRow);
    for (; i < groups.length && groups[i].row < end + baseRow; i++) {
      const { row, nextRow, matches, offsets, textLength, preceding: before } = groups[i];
      for (let y = Math.max(row, first + baseRow); y < Math.min(nextRow, end + baseRow); y++) {
        const line = buffer.getLine(y - baseRow);
        if (!line) continue;
        const from = offsets[y - row], to = offsets[y - row + 1] ?? textLength;
        let n = lowerBound(matches.length / 2, k => matches[2 * k + 1] <= from);
        if (n * 2 >= matches.length || matches[n * 2] >= to) continue;
        let cursor = from, left = -1;
        for (let x = 0; x < Math.min(line.length, cols) && cursor < to && matches[2 * n] < to; x++) {
          const cell = line.getCell(x, reuseCell);
          const length = cellTextLength(cell);
          if (!length) continue;
          const after = cursor + length;
          while (matches[2 * n] < after) {
            if (left < 0) left = x;
            if (matches[2 * n + 1] > after && after < to) break;
            paint(y - baseRow, left, x + cell.getWidth(), before - preceding + n + 1);
            left = -1;
            n++;
          }
          cursor = after;
        }
      }
    }
  }

  return { get count() { return count(); }, at, ordinalAt, scan, anchor, rescanFrom, visitRows };
}

/** Literal, case-insensitive search of the current visible/retained xterm buffer. */
export function buildSerialSearchIndex(term, query) {
  const index = createSerialSearchIndex(term, query);
  index.scan?.();
  return index;
}
