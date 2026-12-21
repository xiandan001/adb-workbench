// Holds the checked copy between jobs, never a USB target or an armed writer.
// A fresh trusted click and an empty-bus check are required for every board.
function createFirmwareBatch({ platform, firmwareId, mode, size, review, verify }) {
  let completed = 0, jobId, phase, code, timer, deadline, copy;
  const serials = new Set();
  const idle = () => phase === 'preparing' || phase === 'ready';

  function end(next, reason) {
    clearTimeout(timer);
    phase = next;
    code = reason;
    const held = copy;
    copy = null;
    if (held?.release) void Promise.resolve().then(held.release).catch(() => {});
  }

  function expire() {
    if (idle() && Date.now() >= deadline) end('stopped', 'flash-wait-expired');
  }

  async function prepareNext() {
    phase = 'preparing';
    deadline = Date.now() + 300000;
    timer = setTimeout(() => end('stopped', 'flash-wait-expired'), 300000);
    timer.unref?.();
    let failure;
    try { failure = await verify(copy.firmware); }
    catch { failure = 'flash-preparation-failed'; }
    expire();
    if (phase !== 'preparing') return;
    if (failure) end('failed', failure);
    else phase = 'ready';
  }

  return {
    platform,
    snapshot() {
      expire();
      return { firmwareId, mode, size, completed, phase, ...(code ? { code } : {}) };
    },
    canContinue(previousJobId, ticket, strategy, count) {
      expire();
      return phase === 'ready' && jobId === previousJobId && review === ticket && mode === strategy && size === count;
    },
    start(id) {
      clearTimeout(timer);
      phase = 'running';
      jobId = id;
      return { batchIndex: completed + 1, batchSize: size };
    },
    // The first job hands over ownership on success. Later jobs borrow it.
    sealed: () => copy?.firmware,
    seen: target => [target.serial, target.vendorSerial].some(value => value && serials.has(value.toLowerCase())),
    finish(job, target) {
      if (job.id !== jobId) return;
      if (job.phase !== 'written') {
        end(job.phase === 'cancelled' ? 'stopped' : 'failed', job.code);
        return;
      }
      completed++;
      if (phase === 'stopped' || completed >= size) {
        end(phase === 'stopped' ? phase : 'completed');
        return;
      }
      // Maskrom can re-enumerate as Loader with a different serial.
      for (const row of [target, job.plan?.checkedTarget]) {
        for (const value of [row?.serial, row?.vendorSerial]) if (value) serials.add(value.toLowerCase());
      }
      if (!copy) {
        copy = job.staged;
        job.staged = null;
      }
      void prepareNext();
    },
    stop(id) {
      if (id !== undefined && id !== jobId) return false;
      // A protected writer borrows the seal until the vendor returns.
      if (phase === 'running') phase = 'stopped';
      else if (idle()) end('stopped');
      else return false;
      return true;
    },
  };
}

module.exports = { createFirmwareBatch };
