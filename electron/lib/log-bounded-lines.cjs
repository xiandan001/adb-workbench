const MAX_LOG_LINE_BYTES = 1024 * 1024;

function createBoundedLines(onLine, maxLineBytes = MAX_LOG_LINE_BYTES) {
  const pieces = [];
  let bytes = 0, oversized = false, consumed = 0;
  const stats = { lineCount: 0, omittedLines: 0, omittedBytes: 0, maxPendingBytes: 0 };
  function finish(chunk, start = 0, end) {
    stats.lineCount++;
    if (oversized) { stats.omittedLines++; stats.omittedBytes += bytes; }
    else {
      const raw = chunk ?? (pieces.length === 1 ? pieces[0] : Buffer.concat(pieces, bytes));
      const stop = end ?? raw.length;
      onLine(raw.toString('utf8', start, stop > start && raw[stop - 1] === 13 ? stop - 1 : stop), stats.lineCount, consumed);
    }
    consumed += bytes + 1;
    pieces.length = 0; bytes = 0; oversized = false;
  }
  return {
    push(input, maxLines = Infinity) {
      const chunk = Buffer.isBuffer(input) ? input : Buffer.from(input);
      const until = stats.lineCount + maxLines;
      let offset = 0;
      while (offset < chunk.length && stats.lineCount < until) {
        const newline = chunk.indexOf(10, offset), end = newline < 0 ? chunk.length : newline;
        const complete = bytes === 0 && newline >= 0;
        bytes += end - offset;
        if (bytes > maxLineBytes) { oversized = true; pieces.length = 0; }
        else if (end > offset) {
          // Decode a complete line in place; join bytes only for records spanning chunks.
          if (!complete) pieces.push(chunk.subarray(offset, end));
          stats.maxPendingBytes = Math.max(stats.maxPendingBytes, bytes);
        }
        if (newline >= 0) {
          if (complete) finish(chunk, offset, end);
          else finish();
        }
        offset = newline >= 0 ? end + 1 : end;
      }
      return offset;
    },
    end() { if (bytes || oversized) finish(); },
    stats: () => ({ ...stats, pendingBytes: oversized ? 0 : bytes })
  };
}
module.exports = { MAX_LOG_LINE_BYTES, createBoundedLines };
