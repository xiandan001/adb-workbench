import { buildSerialSearchIndex } from './serialTerminalSearchIndex.js';

export function createSerialTerminalSearch({ term, onResult, onSearchSelection, onHighlight }) {
  let query = '';
  let matches;
  let ordinal = 0;
  let refresh;
  let selecting = false;
  let ownsSelection = false;
  let disposed = false;

  function setOwnedSelection(value) {
    if (ownsSelection === value) return;
    ownsSelection = value;
    if (!value) ordinal = 0;
    onHighlight?.(value);
  }

  function report(current, total) {
    onResult(current ? 'found' : total ? '' : 'none', { current, total });
  }

  function currentOrdinal(index) {
    const start = ownsSelection && term.getSelectionPosition()?.start;
    return start ? ordinal || index.ordinalAt(start) : 0;
  }

  function invalidate() {
    matches = undefined;
    ordinal = 0;
    clearTimeout(refresh);
    if (!query) return;
    refresh = setTimeout(() => {
      if (disposed || !query) return;
      try {
        matches = buildSerialSearchIndex(term, query);
        const current = currentOrdinal(matches);
        ordinal = current;
        if (!current) setOwnedSelection(false);
        report(current, matches.count);
      } catch { onResult('unavailable', null); }
    }, 180);
  }
  const hooks = [term.onWriteParsed(invalidate), term.onResize(invalidate)];

  function selectionChanged() {
    if (selecting) return false;
    if (ownsSelection) {
      setOwnedSelection(false);
      if (matches) report(0, matches.count);
    }
    return true;
  }

  function clear() {
    query = '';
    matches = undefined;
    ordinal = 0;
    clearTimeout(refresh);
    if (ownsSelection) {
      setOwnedSelection(false);
      term.clearSelection();
    }
    onResult('', null);
  }

  function find(value, previous = false) {
    if (disposed || !value.trim()) return;
    clearTimeout(refresh);
    const sameQuery = query === value;
    try {
      if (!sameQuery || !matches) { matches = buildSerialSearchIndex(term, value); ordinal = 0; }
      query = value;
      const total = matches.count;
      if (!total) {
        if (ownsSelection) {
          setOwnedSelection(false);
          term.clearSelection();
        }
        report(0, 0);
        return;
      }
      const current = sameQuery ? currentOrdinal(matches) : 0;
      const next = previous ? (current > 1 ? current - 1 : total) : (current % total) + 1;
      const hit = matches.at(next);
      if (!hit) { onResult('unavailable', null); return; }
      selecting = true;
      try {
        term.select(hit.col, hit.row, hit.length);
        const first = term.buffer.active.viewportY;
        if (hit.row < first) term.scrollToLine(hit.row);
        else if (hit.row >= first + term.rows) term.scrollToLine(hit.row - term.rows + 1);
        setOwnedSelection(true);
        ordinal = next;
        onSearchSelection();
        report(next, total);
      } finally { selecting = false; }
    } catch { onResult('unavailable', null); }
  }

  return { find, clear, selectionChanged, hasSearchSelection: () => ownsSelection,
    dispose() { disposed = true; clearTimeout(refresh); hooks.forEach(hook => hook.dispose()); } };
}
