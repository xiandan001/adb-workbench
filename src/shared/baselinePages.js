import { tr } from './i18n.js';

const filters = { query: '', project: '', source: '' };
const noRows = { rows: [], total: 0, nextCursor: null, page: 1 };
export const emptyBaselinePage = {
  ...filters, ...noRows, selected: null, deviceId: '', platform: '',
  issues: [], issueCount: 0, projects: [], sources: [], loading: false, cancelled: false, error: ''
};

// Only hold the visible page, the explicit selection and prior opaque cursors.
// Stop also invalidates a reply from a backend which has already finished.
export function createBaselinePages(api, publish) {
  let state = emptyBaselinePage, cursors = [], pending;
  function update(changes) {
    state = { ...state, ...changes };
    publish(state);
  }
  function stop() {
    const old = pending;
    pending = null;
    if (old?.timer) clearTimeout(old.timer);
    else if (old) void api?.regressionCancelBaselines?.(old.requestId)?.catch(() => {});
  }
  function request(changes, stack = [], refresh = false, delay = 0) {
    stop();
    update({ ...changes, loading: true, cancelled: false, error: '' });
    const ticket = pending = { requestId: crypto.randomUUID(), timer: null };
    const fetchPage = async () => {
      ticket.timer = null;
      const { deviceId, platform, selectedPath, source, query, project } = state;
      try {
        const response = await api?.regressionListBaselines?.({
          requestId: ticket.requestId, deviceId, platform, limit: 20, refresh,
          ...(selectedPath && { selectedPath }), ...(query.trim() && { query: query.trim() }),
          ...(project && { project }), ...(source && { source }), ...(stack.length && { cursor: stack.at(-1) })
        });
        if (ticket !== pending) return;
        if (response?.cancelled) return update({ cancelled:true });
        if (!response?.ok) return update({ error: response?.error || tr('基线列表加载失败') });
        const rows = response.baselines.filter(item => item.deviceId === deviceId);
        const matched = response.selected?.deviceId === deviceId && response.selected.path === selectedPath
          ? response.selected : rows.find(item => item.path === selectedPath);
        // A search must not silently retarget a comparison. Keep the path so a
        // hidden selection becomes available again when the filter is cleared.
        const selected = matched || (!selectedPath && rows[0]) || null;
        cursors = stack;
        update({
          rows, selected, selectedPath: selected?.path || selectedPath || '', total: response.total ?? rows.length,
          nextCursor: response.nextCursor || null, page: cursors.length + 1, issues: response.issues || [],
          issueCount: response.issueCount || 0, projects: response.projects || [], sources: response.sources || [],
        });
      } catch {
        if (ticket === pending) update({ error: tr('基线列表加载失败') });
      } finally {
        if (ticket === pending) {
          pending = null;
          update({ loading: false });
        }
      }
    };
    if (!delay) return fetchPage();
    ticket.timer = setTimeout(fetchPage, delay);
  }
  return {
    open(deviceId, platform, initialPath = '') {
      if (!deviceId) {
        stop();
        return update(emptyBaselinePage);
      }
      if (state.deviceId === deviceId && state.platform === platform) return request({});
      return request({ ...emptyBaselinePage, deviceId, platform, selectedPath: initialPath });
    },
    stop,
    cancel() {
      stop();
      update({ loading: false, cancelled: true });
    },
    refresh: () => state.deviceId && request({}, [], true),
    filter: (change, delay) => request({ ...noRows, ...change, selected: null }, [], false, delay),
    select: item => {
      if (!pending && item.deviceId === state.deviceId) update({ selected: item, selectedPath: item.path });
    },
    next: () => !pending && state.nextCursor && request({}, [...cursors, state.nextCursor]),
    previous: () => !pending && cursors.length && request({}, cursors.slice(0, -1)),
    captured: item => request({ ...filters, ...noRows, selected: item, selectedPath: item.path }, [], true),
    deleted: path => request({ ...noRows, ...(path === state.selectedPath && { selectedPath: '', selected: null }) }, [], true)
  };
}
