function validNumber(raw, min, max) {
  return /^\d+$/.test(raw) && Number(raw) >= min && Number(raw) <= max;
}

export function timedPlan(count, delay, interval) {
  if (!validNumber(count, 1, 99999) || !validNumber(delay, 0, 86400000)) return null;
  if (Number(count) !== 1 && !validNumber(interval, 100, 86400000)) return null;
  return { count:Number(count), delay:Number(delay), interval:Number(count) === 1 ? 0 : Number(interval) };
}

// There is at most one pending timeout OR write per run. No catch-up bursts.
// Identity, not just the port name, fences late confirmations and acknowledgements.
export function createTimedSender({ current, confirm, write, onUpdate, schedule = setTimeout, cancel = clearTimeout }) {
  let run = null;
  function startTimer(job, delay) {
    if (run !== job) return;
    job.update('waiting');
    job.timer = schedule(async () => {
      if (run !== job) return;
      job.timer = null;
      if (current() !== job.key) return stop();
      job.update('writing');
      let written = false;
      try { written = await write(job.message); } catch { /* A failed attempt must not retry. */ }
      if (run !== job) return;
      if (written !== true) return stop('failed');
      job.done++;
      if (job.done === job.count) return stop('completed');
      if (current() !== job.key) return stop();
      startTimer(job, job.interval);
    }, delay);
  }
  function stop(phase = 'stopped') {
    if (!run) return;
    const job = run;
    run = null;
    if (job.timer != null) cancel(job.timer);
    job.update(phase);
  }
  async function start(plan, message) {
    if (run || !plan || !message) return;
    const key = current();
    if (!key) return;
    const job = { ...plan, key, message: structuredClone(message), done:0,
      update:phase=>onUpdate({ phase, count:job.count, done:job.done }) };
    run = job;
    job.update('review');
    let approved = false;
    try { approved = await confirm(); } catch { /* No approval, no send. */ }
    if (run !== job) return;
    if (!approved) return stop('cancelled');
    if (current() !== key) return stop();
    startTimer(job, job.delay);
  }
  return { start, stop: () => stop() };
}
