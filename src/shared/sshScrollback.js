// xterm 6.0.0 stores three 32-bit words for every column, including empty
// padding. Only replace history in this SSH instance, never a global prototype.
// If the pinned storage layout changes, keep xterm's native 50k buffer.
import xterm from '@xterm/xterm/package.json' with { type: 'json' };

const EMPTY = 1 << 22; // width 1, no codepoint
const CELL = 3;
const BATCH = 2048;
const CELL_BUDGET = 256 * 1024;
const nativeBuffer = term => term?._core?._bufferService?.buffers?.normal;

function compatible(buffer) {
  const row = buffer?.lines?.get?.(0);
  return xterm.version === '6.0.0' && row?.length > 0 && row._data instanceof Uint32Array &&
    row._data.length === CELL * row.length && row._data[0] === EMPTY &&
    row._combined && row._extendedAttrs && typeof row.loadCell === 'function' &&
    typeof buffer.lines.set === 'function' && typeof buffer.lines.onTrim === 'function';
}

// The common case needs only a string. For wide/combined glyphs keep xterm's
// exact content words, and encode foreground/background as runs of equal style.
function encode(data, cols, scratch) {
  let used = cols;
  while (used) {
    const offset = (used - 1) * CELL;
    if (data[offset] !== EMPTY || data[offset + 1] || data[offset + 2]) break;
    used--;
  }
  let simple = true, fg = 0, bg = 0, runs;
  for (let i = 0; i < used; i++) {
    const offset = i * CELL;
    const content = data[offset];
    if ((content >>> 16) !== (EMPTY >>> 16)) simple = false;
    scratch[i] = content;
    if (data[offset + 1] !== fg || data[offset + 2] !== bg) {
      fg = data[offset + 1]; bg = data[offset + 2];
      (runs ??= []).push(i, fg, bg);
    }
  }
  if ((runs?.length || 0) + used >= data.length) return null;
  const cells = simple ? String.fromCharCode(...scratch.subarray(0, used)) : scratch.slice(0, used);
  return { cells, runs: runs && Uint32Array.from(runs) };
}

function expand(row, data) {
  const { cells, runs, length } = row;
  const simple = typeof cells === 'string';
  let fg = 0, bg = 0, r = 0;
  for (let i = 0; i < length; i++) {
    if (runs && i === runs[r]) {
      fg = runs[r + 1]; bg = runs[r + 2]; r += 3;
    }
    const offset = i * CELL;
    data[offset] = i >= cells.length ? EMPTY : simple ? EMPTY | cells.charCodeAt(i) : cells[i];
    data[offset + 1] = i < cells.length ? fg : 0;
    data[offset + 2] = i < cells.length ? bg : 0;
  }
  return data;
}

function lineFactory(native) {
  // Read-only operations use a single row of scratch storage per PTY. Scrolling,
  // selection and search must never inflate all of history as a side effect.
  const view = Object.create(native);
  let last, scratch = new Uint32Array(0);
  function read(row) {
    if (last !== row) {
      if (view.length !== row.length) view._data = new Uint32Array(row.length * CELL);
      expand(row, view._data);
      view.length = row.length;
      view.isWrapped = row.isWrapped;
      view._combined = row._combined;
      view._extendedAttrs = row._extendedAttrs;
      last = row;
    }
    return view;
  }
  function restore(row, data) {
    if (last === row) last = null;
    Object.setPrototypeOf(row, native);
    row._data = data;
    row.cells = row.runs = undefined;
    return row;
  }
  const packed = {
    __proto__: native,
    // Native mutators (including wrapped line reflow) get an independent,
    // writable array on first access. Normal lines and the alternate screen
    // never inherit this accessor.
    get _data() { return restore(this, expand(this, new Uint32Array(this.length * CELL)))._data; },
    set _data(data) { restore(this, data); },
    copyFrom(source) {
      // xterm recycles the oldest row by overwriting it with a blank line.
      restore(this, new Uint32Array(this.length * CELL)).copyFrom(source);
    },
    cleanupMemory() { return 0; },
    resize(cols, fill) {
      if (cols === this.length) return false;
      if (cols >= this.cells.length && (cols < this.length || (fill.content === EMPTY && !fill.fg && !fill.bg))) {
        this.length = cols;
        if (last === this) last = null;
        return false;
      }
      return native.resize.call(this, cols, fill);
    },
    getTrimmedLength() { return this.trimmed; },
    translateToString(trim, start = 0, end = this.length, columns) {
      if (typeof this.cells !== 'string' || columns || start < 0 || end > this.length) {
        return read(this).translateToString(trim, start, end, columns);
      }
      const stop = trim ? Math.min(end, this.trimmed) : end;
      if (stop <= start) return '';
      return this.cells.slice(start, stop).replaceAll('\0', ' ').padEnd(stop - start);
    }
  };
  for (const name of ['loadCell','get','getFg','getBg','getString','getCodePoint','getWidth','hasWidth',
    'hasContent','isProtected','isCombined','getNoBgTrimmedLength','clone']) {
    packed[name] = function (...args) { return read(this)[name](...args); };
  }
  return line => {
    if (Object.getPrototypeOf(line) !== native || line.length > 4096 || line._data.length !== line.length * CELL) return line;
    if (line.length > scratch.length) scratch = new Uint32Array(line.length);
    const encoded = encode(line._data, line.length, scratch);
    if (!encoded) return line;
    const row = Object.create(packed);
    row.length = line.length; row.isWrapped = line.isWrapped;
    row._combined = line._combined; row._extendedAttrs = line._extendedAttrs;
    row.trimmed = line.getTrimmedLength();
    row.cells = encoded.cells; row.runs = encoded.runs;
    return row;
  };
}

export function installSshScrollback(term) {
  const initial = nativeBuffer(term);
  if (!compatible(initial)) return { dispose() {}, settled:async () => {} };
  const pack = lineFactory(Object.getPrototypeOf(initial.lines.get(0)));
  let lines, trim, boundary, cursor = 0, timer, disposed = false;
  function compact() {
    if (disposed) return;
    const buffer = nativeBuffer(term);
    if (lines !== buffer.lines) {
      trim?.dispose();
      lines = buffer.lines; cursor = 0;
      trim = lines.onTrim(n => { cursor = Math.max(0, cursor - n); });
    }
    // clear() can refill the same circular list without emitting a trim.
    // Keep the live screen and a recent margin native.
    if (cursor && (cursor > lines.length || lines.get(cursor - 1) !== boundary)) cursor = 0;
    const stop = Math.max(0, buffer.ybase - Math.max(64, term.rows));
    cursor = Math.min(cursor, stop);
    const batch = Math.min(BATCH, Math.max(1, Math.floor(CELL_BUDGET / term.cols)));
    const limit = Math.min(stop, cursor + batch);
    for (; cursor < limit; cursor++) {
      const line = lines.get(cursor);
      const stored = pack(line);
      if (stored !== line) lines.set(cursor, stored);
    }
    boundary = cursor ? lines.get(cursor - 1) : null;
    if (cursor < stop && timer == null) timer = setTimeout(() => { timer = undefined; compact(); }, 0);
  }
  const events = [term.onWriteParsed(compact), term.onResize(() => {cursor = 0; compact();})];
  compact();
  return {
    async settled() { compact(); while (timer != null && !disposed) await new Promise(resolve=>setTimeout(resolve,0)); },
    dispose() { disposed = true; clearTimeout(timer); trim?.dispose(); events.forEach(event=>event.dispose()); }
  };
}
