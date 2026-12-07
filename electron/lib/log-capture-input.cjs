const { setImmediate } = require('node:timers');

// Process at most one bounded turn before giving IPC, archive I/O and stop requests a turn.
// Node's paused stdout is the queue: retain only the current delivered chunk in addition to it.
function createCaptureInput(stream, consume) {
  const byteLimit = 64 * 1024, rowLimit = 512;
  let bytesLeft = byteLimit, rowsLeft = 128, chunk = null, offset = 0, receivedAt = 0;
  let received = 0, processed = 0, scheduled = false, pressured = false, held = false;
  let cutoff = null, done, finishDone, ended = false, sealedIndex = 0;
  const sealed = [], checkpoints = [];
  function schedule() {
    if (scheduled || ended) return;
    scheduled = true;
    setImmediate(() => {
      scheduled = false; bytesLeft = byteLimit; rowsLeft = rowLimit;
      pump();
    });
  }
  function hold(value) {
    if (value === held) return;
    held = value;
    if (value) stream.pause(); else stream.resume();
  }
  function accept(buffer) {
    chunk = buffer; offset = 0; received += buffer.length; receivedAt = Date.now();
  }
  function commitCheckpoints() {
    while (checkpoints.length && processed >= checkpoints[0].end) {
      const point = checkpoints.shift();
      try { point.resolve(point.commit()); } catch (error) { point.reject(error); }
    }
  }
  function pump() {
    if (ended) return;
    commitCheckpoints();
    if (!chunk && sealedIndex < sealed.length && !pressured && bytesLeft) {
      accept(sealed[sealedIndex]); sealed[sealedIndex++] = null;
    }
    if (chunk && !pressured && bytesLeft && rowsLeft) {
      const untilCheckpoint = checkpoints.length ? checkpoints[0].end - processed : Infinity;
      const slice = chunk.subarray(offset, offset + Math.min(bytesLeft, untilCheckpoint));
      const { bytes, rows } = consume(slice, rowsLeft, receivedAt);
      offset += bytes; processed += bytes; bytesLeft -= bytes; rowsLeft -= rows;
      if (offset === chunk.length) chunk = null;
      schedule();
    }
    commitCheckpoints();
    if (cutoff !== null && processed >= cutoff) {
      ended = true; sealed.length = 0; finishDone();
      return;
    }
    hold(cutoff !== null || !!chunk || pressured || !rowsLeft || !bytesLeft);
    if (!pressured && (chunk || cutoff !== null)) schedule();
  }
  function data(buffer) { if (buffer.length) { accept(buffer); pump(); } }
  stream.on('data', data);
  return {
    setArchivePressure(value) {
      pressured = value;
      if (value) hold(true); else schedule();
    },
    checkpoint(commit) {
      const end = cutoff ?? (received + stream.readableLength);
      return new Promise((resolve, reject) => {
        checkpoints.push({ end, commit, resolve, reject });
        commitCheckpoints();
      });
    },
    finish() {
      if (done) return done;
      hold(true); stream.off('data', data);
      // Take ownership before killing the child: pipe destruction may discard its readable buffer.
      // Never read beyond what was present at the stop boundary, even if a producer is still writing.
      cutoff = received;
      for (let remaining = stream.readableLength; remaining > 0;) {
        const part = stream.read(Math.min(remaining, byteLimit));
        if (!part) break;
        sealed.push(part); remaining -= part.length; cutoff += part.length;
      }
      done = new Promise(resolve => { finishDone = resolve; });
      pump(); return done;
    },
  };
}

module.exports = { createCaptureInput };
