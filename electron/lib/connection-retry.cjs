// Each successful connection owns its own timer. A new connection must never
// inherit an old callback, task lease, queued packet or terminal keypress.
function createConnectionRetry(onChange, delays = [1000, 2000, 4000, 8000, 16000]) {
  let plan;
  function publish() {
    onChange({ autoReconnect: !!plan, reconnecting: !!plan?.attempt, reconnectAttempt: plan?.attempt || 0 });
  }
  function cancel() {
    if (!plan) return;
    clearTimeout(plan.timer);
    plan = null;
    publish();
  }
  function arm(open) {
    if (plan) clearTimeout(plan.timer);
    plan = { open, attempt: 0 };
    publish();
  }
  function schedule(owner) {
    if (owner !== plan) return;
    if (owner.attempt === delays.length) return cancel();
    const delay = delays[owner.attempt++];
    owner.timer = setTimeout(async () => {
      if (owner !== plan) return;
      try {
        if (await owner.open()) {
          if (owner === plan) { owner.attempt = 0; publish(); }
          return;
        }
      } catch { /* Opening a missing port or unreachable endpoint can fail. */ }
      schedule(owner);
    }, delay);
    owner.timer.unref?.();
    publish();
  }
  function lost() {
    if (plan && !plan.attempt) schedule(plan);
  }
  return { cancel, arm, lost, pending: () => !!plan?.attempt };
}

module.exports = { createConnectionRetry };
