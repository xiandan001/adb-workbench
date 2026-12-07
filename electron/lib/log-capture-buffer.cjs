// Count- and byte-bounded rolling storage. Eviction never shifts the retained log array.
function createLogCaptureBuffer({ maxEntries, maxBytes, sizeOf = entry => Buffer.byteLength(entry?.raw || '', 'utf8') }) {
  const entries = [];
  const sizes = [];
  let start = 0;
  let length = 0;
  let bytes = 0;
  let truncated = false;
  let snapshot = null;

  function push(entry) {
    const size = sizeOf(entry);
    while (length && (length === maxEntries || bytes + size > maxBytes)) {
      bytes -= sizes[start];
      entries[start] = undefined;
      sizes[start] = undefined;
      start = (start + 1) % maxEntries;
      length -= 1;
      truncated = true;
    }
    snapshot = null;
    if (size > maxBytes) {
      truncated = true;
      return -1;
    }
    const index = (start + length) % maxEntries;
    entries[index] = entry;
    sizes[index] = size;
    length += 1;
    bytes += size;
    return length - 1;
  }

  function clear() {
    entries.length = sizes.length = 0;
    start = 0;
    length = 0;
    bytes = 0;
    truncated = false;
    snapshot = null;
  }

  function copyLast(count) {
    const result = new Array(count);
    const from = start + length - count;
    for (let index = 0; index < count; index += 1) {
      result[index] = entries[(from + index) % maxEntries];
    }
    return result;
  }
  function toArray() { return snapshot ??= copyLast(length); }
  function toTailArray(limit) { return copyLast(Math.min(length, limit)); }

  return {
    push, clear, toArray, toTailArray,
    get length() { return length; },
    get bytes() { return bytes; },
    get truncated() { return truncated; }
  };
}

module.exports = { createLogCaptureBuffer };
