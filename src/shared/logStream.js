export const LOG_VIEW_LIMIT = 50000;
export const LOG_VIEW_BYTES = 100 * 1024 * 1024;
const encoder = new TextEncoder(), rowSizes = new WeakMap(), boundedWindows = new WeakMap();
const appends = new WeakMap();

export function logWindowAppend(previous, rows) {
  const delta = appends.get(rows);
  return delta?.parent.deref() === previous ? delta : null;
}

export function logRowByteLength(row) {
  const raw = typeof row?.raw === 'string' ? row.raw : '';
  if (!raw) return 0;
  const cached = rowSizes.get(row);
  if (cached?.raw === raw) return cached.bytes;
  const bytes = encoder.encode(raw).byteLength;
  rowSizes.set(row, { raw, bytes }); return bytes;
}

// Inputs are immutable log windows. Cache whole-window results and each row's UTF-8 size,
// so repeated display bursts never re-encode the retained 100 MiB of original text.
export function boundLogWindow(rows, { limit = LOG_VIEW_LIMIT, maxBytes = LOG_VIEW_BYTES } = {}) {
  const cached = boundedWindows.get(rows);
  if (cached?.limit === limit && cached.maxBytes === maxBytes) return cached.result;
  let bytes = 0; const tail = [];
  for (let index = rows.length - 1; index >= 0 && tail.length < limit; index--) {
    const row = rows[index], size = logRowByteLength(row);
    if (size > maxBytes) continue;
    if (bytes + size > maxBytes) break;
    tail.push(row); bytes += size;
  }
  const entries = tail.length === rows.length ? rows : tail.reverse();
  const result = { entries, bytes, omittedRows: rows.length - entries.length };
  boundedWindows.set(rows, { limit, maxBytes, result });
  if (entries !== rows) boundedWindows.set(entries, { limit, maxBytes, result: { entries, bytes, omittedRows: 0 } });
  return result;
}

export function appendLogWindow(previous, incoming, limit = LOG_VIEW_LIMIT, maxBytes = LOG_VIEW_BYTES) {
  if (!incoming.length) return boundLogWindow(previous, { limit, maxBytes }).entries;
  // A previously bounded window has known size. Count new rows and evict only the
  // necessary prefix. Retained arrays stay immutable for pause, export and React.
  const known = boundedWindows.get(previous);
  if (!known || known.limit !== limit || known.maxBytes !== maxBytes || known.result.entries !== previous) return boundLogWindow(previous.concat(incoming), { limit, maxBytes }).entries;
  const added = boundLogWindow(incoming, { limit, maxBytes });
  let head = 0, bytes = known.result.bytes + added.bytes;
  // A valid incoming row excluded by the tail budget also cuts off all older rows.
  const cutsPrefix = added.entries.length < incoming.length &&
    incoming.reduce((n, row) => n + Number(logRowByteLength(row) <= maxBytes), 0) > added.entries.length;
  if (cutsPrefix) { head = previous.length; bytes = added.bytes; }
  else while (head < previous.length && (previous.length - head + added.entries.length > limit || bytes > maxBytes)) bytes -= logRowByteLength(previous[head++]);
  const kept = previous.length - head;
  if (!head && !added.entries.length) return previous;
  const entries = new Array(kept + added.entries.length);
  for (let i = 0; i < kept; i++) entries[i] = previous[i + head];
  for (let i = 0; i < added.entries.length; i++) entries[kept + i] = added.entries[i];
  boundedWindows.set(entries, { limit, maxBytes, result: { entries, bytes, omittedRows: 0 } });
  appends.set(entries, { parent: new globalThis.WeakRef(previous), head, kept });
  return entries;
}

// Retain bounded chunks until the next display update instead of copying the full view per IPC.
export function createLogBatchBuffer(onFlush, {
  limit = LOG_VIEW_LIMIT, maxBytes = LOG_VIEW_BYTES, interval = 100, schedule = setTimeout, cancel = clearTimeout,
  deferDisplay, now = () => performance.now()
} = {}) {
  let chunks = [];
  let head = 0, count = 0, bytes = 0;
  let truncated = false;
  let timer = null, lastDisplay = null;
  let capture = false, first = false, gap = false, sliceRows = 2048;

  function reset() {
    if (timer !== null) cancel(timer);
    timer = null; lastDisplay = null;
    chunks = [];
    head = 0; count = 0; bytes = 0;
    truncated = false;
    capture = first = gap = false; sliceRows = 2048;
  }

  function drain(rowsLimit, bytesLimit, paced) {
    if (timer !== null) cancel(timer);
    timer = null;
    const entries = [];
    let used = 0;
    while (count && entries.length < rowsLimit) {
      const chunk = chunks[head], row = chunk.entries[chunk.start], size = logRowByteLength(row);
      if (entries.length && used + size > bytesLimit) break;
      entries.push(row); used += size; bytes -= size; count--; chunk.entries[chunk.start++] = null;
      if (chunk.start === chunk.entries.length) chunks[head++] = null;
    }
    if (!count) { chunks = []; head = 0; }
    const batch = { entries, truncated, ...(capture && gap && { replaceWindow: true }) };
    truncated = gap = false;
    if (entries.length || batch.truncated) {
      if (entries.length) first = false;
      lastDisplay = now();
      onFlush(batch, paced);
    }
  }

  // Explicit stop: drain all received data immediately, independent of paint.
  function flush() { drain(Infinity, Infinity, false); }

  function display() {
    // Pace display, not capture. Continue accepting bounded chunks, and leave
    // manual flushes (stop/save) immediate even if the previous query is busy.
    const catchup = capture && (count > 2048 || bytes > 2 * 1024 * 1024);
    if (deferDisplay?.()) { timer = schedule(display, catchup ? 16 : interval); return; }
    if (!catchup) { sliceRows = 2048; flush(); return; }
    drain(sliceRows, sliceRows * 1024, true);
    sliceRows = count ? Math.min(8192, sliceRows * 2) : 2048;
    if (count) timer = schedule(display, 0);
  }

  function push(payload) {
    const entries = Array.isArray(payload) ? payload : payload?.entries;
    if (!Array.isArray(entries)) return;
    truncated ||= payload?.truncated === true;
    if (entries.length) {
      let incomingChunk;
      for (const entry of entries) {
        const size = logRowByteLength(entry);
        if (size > maxBytes || limit <= 0) { truncated = true; continue; }
        if (!incomingChunk) { incomingChunk = { entries: [], start: 0 }; chunks.push(incomingChunk); }
        incomingChunk.entries.push(entry); count++; bytes += size;
        while (count > limit || bytes > maxBytes) {
          const chunk = chunks[head], removed = chunk.entries[chunk.start];
          bytes -= logRowByteLength(removed); count--; truncated = true; gap = true;
          chunk.entries[chunk.start++] = null; // Release evicted raw text before the delayed flush.
          if (chunk.start === chunk.entries.length) chunks[head++] = null;
          else if (chunk.start > 1024 && chunk.start * 2 > chunk.entries.length) { chunk.entries = chunk.entries.slice(chunk.start); chunk.start = 0; }
        }
      }
      if (head > 64 && head * 2 > chunks.length) { chunks = chunks.slice(head); head = 0; }
    }
    if (first && count) drain(128, 128 * 1024, true);
    if (timer === null && (count || truncated)) {
      const remaining = lastDisplay === null ? interval : Math.max(0, Math.ceil(interval - (now() - lastDisplay)));
      timer = schedule(display, capture && (count > 2048 || bytes > 2 * 1024 * 1024) ? 0 : remaining);
    }
  }

  return { push, flush, reset, beginCapture() { reset(); capture = first = true; },
    get isCapture() { return capture; },
    get pendingBytes() { return bytes; }, get pendingCount() { return count; } };
}
