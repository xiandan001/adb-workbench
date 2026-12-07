export const emptyPaths = () => ({ screenshotPath: '', screenRecordPath: '', inspectionPath: '', performancePath: '', taskCenterPath: '', qualityCenterPath: '' });

export function createPathPreferences({ save, saveOnClose, onChange, onError, schedule = setTimeout, cancel = clearTimeout }) {
  let draft = emptyPaths(), applied, version = 0, timer, flight;
  const edited = new Set(), persisted = new Map(), pending = new Map(), listeners = new Set();
  const notify = () => { for (const fn of listeners) fn(); };
  const publish = () => { if (draft !== applied) { applied = draft; onChange(draft); } };
  const stopTimer = () => { if (timer !== undefined) cancel(timer); timer = undefined; };
  const patch = entries => Object.fromEntries(entries.map(([key, row]) => [key, row.value]));

  function hydrate(values) {
    const next = { ...draft };
    for (const key of Object.keys(draft)) {
      if (edited.has(key)) continue; // A slow startup read cannot replace newer edits, even already-saved ones.
      next[key] = typeof values[key] === 'string' ? values[key] : '';
      persisted.set(key, { value: next[key], version: 0 });
    }
    draft = next; notify(); publish();
  }

  function edit(key, value) {
    if (!Object.hasOwn(draft, key) || typeof value !== 'string') return;
    edited.add(key); draft = { ...draft, [key]: value }; notify();
    if (!flight && persisted.get(key)?.value === value) pending.delete(key);
    else pending.set(key, { version: ++version, value });
    stopTimer();
    if (pending.size) timer = schedule(flush, 400);
  }

  function acknowledge(entries) {
    for (const [key, row] of entries) {
      if ((persisted.get(key)?.version ?? -1) < row.version) persisted.set(key, row);
      if (pending.get(key)?.version === row.version) pending.delete(key);
    }
  }

  function flush() {
    stopTimer();
    if (flight) {
      const active = flight;
      return active.promise.then(ok => pending.size && version > active.version ? flush() : ok);
    }
    publish();
    if (!pending.size) return Promise.resolve(true);
    const entries = [...pending], current = { version };
    flight = current;
    // Dispatch immediately so an unload flush is ordered after any normal write.
    current.promise = (async () => {
      try {
        if (!(await save(patch(entries)))?.success) throw new Error();
        acknowledge(entries); return true;
      } catch { onError(); return false; }
    })().finally(() => { if (flight === current) flight = undefined; });
    return current.promise;
  }

  function flushOnClose() {
    stopTimer();
    if (!pending.size) return true;
    if (!saveOnClose) { void flush(); return true; }
    const entries = [...pending];
    try {
      if (!saveOnClose(patch(entries))?.success) throw new Error();
      acknowledge(entries); return true;
    } catch { onError(); return false; }
  }

  return { hydrate, edit, flush, flushOnClose, value: key => draft[key],
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } };
}
