import { createSerialSearchIndex } from './serialTerminalSearchIndex.js';

export const SSH_SCROLLBACK = 50_000;

// The overlay never selects terminal text. Ctrl+C, copy-on-select and AI handoff
// therefore continue to use only the operator's original, explicit selection.
function createHighlights(term, host) {
  let canvas;
  function draw(index, current) {
    const screen = host?.querySelector('.xterm-screen');
    if (!screen || !index?.count || !screen.clientWidth || !screen.clientHeight) {
      canvas?.remove();
      canvas = undefined;
      return;
    }
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.className = 'ssh-search-highlights';
      canvas.setAttribute('aria-hidden', 'true');
      screen.appendChild(canvas);
    }
    const scale = window.devicePixelRatio || 1;
    const width = Math.round(screen.clientWidth * scale);
    const height = Math.round(screen.clientHeight * scale);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);
    const top = term.buffer.active.viewportY;
    const cellWidth = width / term.cols, cellHeight = height / term.rows;
    index.visitRows(top, top + term.rows, (row, from, to, position) => {
      const x = Math.round(from * cellWidth), y = Math.round((row - top) * cellHeight);
      const w = Math.round(to * cellWidth) - x, h = Math.round((row - top + 1) * cellHeight) - y;
      ctx.fillStyle = position === current ? 'rgba(255, 137, 16, .55)' : 'rgba(250, 204, 21, .27)';
      ctx.fillRect(x, y, w, h);
      if (position === current) {
        ctx.lineWidth = scale; ctx.strokeStyle = '#ff9b16';
        ctx.strokeRect(x + scale / 2, y + scale / 2, w - scale, h - scale);
      }
    });
  }
  return draw;
}

export function createSshTerminalSearch({ term, host, onResult, schedule = setTimeout, cancel = clearTimeout }) {
  let query = '', sensitive = true, current = 0, delta = 0;
  let index, cursor, anchor, timer, frame;
  let disposed = false, dirty = false, complete = false, first = false;
  const draw = createHighlights(term, host);
  function paint() {
    if (!host || !query || frame != null || disposed) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (complete && !dirty) draw(index, current);
    });
  }
  function dropIndex() {
    anchor?.marker.dispose(); anchor = undefined;
    index = undefined;
    complete = dirty = false;
  }
  function dropCursor() {
    cursor?.marker.dispose();
    cursor = undefined;
  }
  function show() {
    const total = index.count;
    const navigate = first || delta !== 0;
    if (!total) current = 0;
    else if (navigate) {
      const initial = current || (delta < 0 ? 1 : 0);
      current = ((initial - 1 + (delta || 1)) % total + total) % total + 1;
    } else if (cursor) {
      current = cursor.marker.isDisposed ? 0 : index.ordinalAt({ x:cursor.col, y:cursor.marker.line });
    } else current = Math.min(current, total);
    first = false; delta = 0;
    if (navigate || !current) dropCursor();
    if (current && (navigate || !cursor)) {
      const hit = index.at(current);
      const buffer = term.buffer.active;
      if (hit && buffer.type === 'normal') {
        const marker = term.registerMarker?.(hit.row - buffer.baseY - buffer.cursorY);
        if (marker) cursor = { marker, col:hit.col };
      }
      if (hit && navigate && (hit.row < buffer.viewportY || hit.row >= buffer.viewportY + term.rows)) {
        term.scrollToLine(Math.max(0, hit.row - Math.floor(term.rows / 3)));
      }
    }
    onResult({ current, total });
    paint();
  }
  function scan() {
    timer = undefined;
    if (disposed || !query) return;
    try {
      if (dirty) {
        const start = anchor?.marker.line;
        if (anchor && !anchor.marker.isDisposed && start >= 0 && start <= anchor.row && start <= term.buffer.active.baseY) {
          index.rescanFrom(start, anchor.row - start);
        } else dropIndex();
        dirty = false;
      }
      index ??= createSerialSearchIndex(term, query, { caseSensitive:sensitive });
      complete = index.scan(2000);
      anchor?.marker.dispose();
      anchor = index.anchor();
      if (complete) show();
      else timer = schedule(scan, 0);
    } catch {
      dropIndex(); dropCursor(); draw(); onResult({ unavailable:true });
    }
  }
  function reset() {
    if (disposed || !query) return;
    dropCursor(); dropIndex(); draw();
    cancel(timer);
    timer = schedule(scan, 0);
  }
  function update(text, caseSensitive = true) {
    if (disposed) return;
    query = text.trim() ? text : '';
    sensitive = caseSensitive;
    delta = current = 0; first = true;
    dropCursor(); dropIndex(); draw(); cancel(timer);
    onResult(null);
    timer = query ? schedule(scan, 100) : undefined;
  }
  function move(previous = false) {
    if (!query || disposed) return;
    delta += previous ? -1 : 1;
    if (complete && !dirty) show();
    else { cancel(timer); scan(); }
  }
  function invalidate() {
    if (!query || disposed) return;
    dirty = true;
    timer ??= schedule(scan, 120);
  }
  const events = [term.onWriteParsed(invalidate), term.onResize(reset), term.onScroll(paint),
    term.buffer.onBufferChange(reset)];
  return { update, move, reset, clear: () => update(''), dispose() {
    disposed = true; cancel(timer);
    if (frame != null) cancelAnimationFrame(frame);
    dropCursor(); dropIndex(); draw();
    events.forEach(item => item.dispose());
  } };
}
