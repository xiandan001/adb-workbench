// Per-window feed: one subscription, shared snapshots and an initial read even if no task is running.
// A gap must be repaired from the authoritative main process before any more deltas are displayed.
const details = new WeakMap(), summaries = new WeakMap();
const full = event => Array.isArray(event?.activeTasks) && Array.isArray(event?.history);

function makeFeed(api, activity, feeds) {
  const subscribe = activity ? api.onTaskActivityUpdate : api.onTaskCenterUpdate;
  const read = activity ? api.taskActivityState : api.taskState;
  const listeners = new Set();
  let state = null, off, reading = false, closed = false, missed = 0, observed = false, retryTimer, retried = false;
  const queued = new Map();
  const page = globalThis.document;
  const view = page?.defaultView;
  let frame = null, dirty = false;
  const cancelFrame = () => {
    if (frame !== null) view.cancelAnimationFrame(frame);
    frame = null;
  };
  const flush = () => {
    cancelFrame();
    if (!dirty || closed) return;
    dirty = false;
    for (const cb of listeners) {
      try { cb(state); } catch (error) { console.error('Task update listener failed:', error); }
    }
  };
  const visibility = () => {
    if (page.hidden) cancelFrame();
    else {
      if (missed || queued.size) sync();
      flush();
    }
  };
  // Advance every cursor, but paint progress only once per visible frame.
  // Full snapshots (including completion) and failures bypass throttling.
  const notify = (event, progressOnly = false) => {
    state = event;
    dirty = true;
    if (!progressOnly || !view?.requestAnimationFrame) flush();
    else if (!page.hidden && frame === null) frame = view.requestAnimationFrame(flush);
  };
  function patch(event) {
    const rows = new Map(state.activeTasks.map(item => [item.id, item]));
    let progressOnly = true;
    for (const row of event.upserts) {
      const previous = rows.get(row.id);
      if (row.status !== 'running' || row.failedSteps > (previous?.failedSteps || 0)
        || row.deviceRuns?.some((run, index) => run.failedRounds > (previous?.deviceRuns?.[index]?.failedRounds || 0))) progressOnly = false;
      rows.set(row.id, row);
    }
    notify({ revision: event.revision, activeTasks: Array.from(rows.values()), history: state.history }, progressOnly);
  }
  function drain() {
    if (!state) return;
    for (const n of queued.keys()) if (n <= state.revision) queued.delete(n);
    missed = missed <= state.revision ? 0 : missed;
    while (!missed && queued.has(state.revision + 1)) {
      const event = queued.get(state.revision + 1);
      queued.delete(event.revision); patch(event);
    }
  }
  function accept(value) {
    if (closed || !value) return;
    const n = value.revision;
    if (full(value)) {
      if (state && Number.isSafeInteger(n) && n <= state.revision) return;
      notify({ ...value, revision: Number.isSafeInteger(n) ? n : 0 });
      drain();
    } else if (Number.isSafeInteger(n) && Array.isArray(value.upserts) && (!state || n > state.revision)) {
      if (!missed && state && n === state.revision + 1) { patch(value); drain(); }
      else {
        queued.set(n, value);
        if (queued.size > 8) { missed = Math.max(missed, ...queued.keys()); queued.clear(); }
      }
    }
    if (missed || queued.size) sync();
  }
  function sync() {
    if (reading || closed || !read) return;
    reading = true;
    const wanted = Math.max(missed, ...queued.keys(), 0);
    const request = async () => {
      if (activity || observed || !api.taskObserve) return read();
      const result = await api.taskObserve(true);
      observed = full(result);
      return result;
    };
    request().then(result => {
      if (!closed && full(result) && (!state || Number.isSafeInteger(result.revision))) accept(result);
    }).catch(() => {}).finally(() => {
      reading = false;
      if (closed) return;
      if (Math.max(missed, ...queued.keys(), 0) > wanted) sync();
      else if (!state && !retried) {
        retried = true; retryTimer = setTimeout(sync, 250);
      } else if (state && !state.progressGap && (missed || queued.size)) {
        notify({ revision:state.revision, activeTasks:state.activeTasks, history:state.history, progressGap:true });
      }
    });
  }
  return {
    refresh: sync,
    add(cb) {
      listeners.add(cb);
      if (listeners.size === 1) {
        page?.addEventListener?.('visibilitychange', visibility);
        off = subscribe?.(accept);
        sync();
      } else if (state) cb(state);
      return () => {
        listeners.delete(cb);
        if (!listeners.size) {
          page?.removeEventListener?.('visibilitychange', visibility);
          cancelFrame();
          closed = true; clearTimeout(retryTimer); off?.(); queued.clear(); feeds.delete(api);
          if (!activity) void api.taskObserve?.(false)?.catch(() => {});
        }
      };
    }
  };
}

export function subscribeTaskState(api, callback, activityOnly = false) {
  if (!api) return () => {};
  const activity = Boolean(activityOnly && api.taskActivityState && api.onTaskActivityUpdate);
  const feeds = activity ? summaries : details;
  if (!feeds.has(api)) feeds.set(api, makeFeed(api, activity, feeds));
  return feeds.get(api).add(callback);
}

export function refreshTaskState(api) {
  details.get(api)?.refresh();
}
