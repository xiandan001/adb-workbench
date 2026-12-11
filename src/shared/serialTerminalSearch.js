import { createSerialSearchIndex } from './serialTerminalSearchIndex.js';

export function createSerialTerminalSearch({ term, onResult, onSearchSelection, onHighlight }) {
  let query = '';
  let matches;
  let ordinal = 0;
  let refresh;
  let anchor;
  let dirty = false;
  let complete = false;
  let locateFirst = false;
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

  function discardIndex() {
    anchor?.marker.dispose();
    anchor = null;
    matches = undefined;
    ordinal = 0;
    dirty = complete = false;
  }

  function rebuild(maxRows) {
    if (dirty) {
      const start = anchor?.marker.line;
      if (anchor && !anchor.marker.isDisposed && start >= 0 && start <= anchor.row && start <= term.buffer.active.baseY) {
        matches.rescanFrom(start, anchor.row - start);
      } else discardIndex();
      dirty = false;
    }
    matches ??= createSerialSearchIndex(term, query);
    complete = matches.scan?.(maxRows) ?? true;
    anchor?.marker.dispose();
    anchor = matches.anchor?.();
  }

  function refreshSlice() {
    refresh = undefined;
    if (disposed || !query) return;
    try {
      rebuild(2000);
      if (!complete) { refresh = setTimeout(refreshSlice, 0); return; }
      if (locateFirst) { find(query); return; }
      ordinal = currentOrdinal(matches);
      if (!ordinal) setOwnedSelection(false);
      report(ordinal, matches.count);
    } catch { discardIndex(); onResult('unavailable', null); }
  }

  function invalidate() {
    if (!query || disposed) return;
    dirty = true;
    ordinal = 0;
    // Throttle, don't debounce: sustained output must still refresh the counter.
    refresh ??= setTimeout(refreshSlice, 120);
  }

  function reset() {
    discardIndex();
    if (query && !disposed) refresh ??= setTimeout(refreshSlice, 0);
  }

  function start(value) {
    if (disposed || !value.trim()) return;
    query = value;
    locateFirst = true;
    reset();
  }
  const hooks = [term.onWriteParsed(invalidate), term.onResize(reset)];
  if (term.buffer.onBufferChange) hooks.push(term.buffer.onBufferChange(reset));

  function selectionChanged() {
    if (selecting) return false;
    if (ownsSelection) {
      setOwnedSelection(false);
      if (complete && !dirty) report(0, matches.count);
    }
    return true;
  }

  function clear() {
    query = '';
    discardIndex();
    locateFirst = false;
    clearTimeout(refresh);
    refresh = undefined;
    if (ownsSelection) {
      setOwnedSelection(false);
      term.clearSelection();
    }
    onResult('', null);
  }

  function find(value, previous = false) {
    if (disposed || !value.trim()) return;
    clearTimeout(refresh);
    refresh = undefined;
    locateFirst = false;
    const sameQuery = query === value;
    try {
      if (!sameQuery) discardIndex();
      query = value;
      if (!complete || dirty) rebuild();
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
    } catch { discardIndex(); onResult('unavailable', null); }
  }

  return { find, start, reset, clear, selectionChanged, hasSearchSelection: () => ownsSelection,
    dispose() { disposed = true; clearTimeout(refresh); discardIndex(); hooks.forEach(hook => hook.dispose()); } };
}
