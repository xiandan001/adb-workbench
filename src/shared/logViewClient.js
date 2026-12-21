import { tr } from './i18n.js';
import { createLogQuery, LOG_WORKBENCH_LIMIT } from './logWorkbenchModel.js';
import { boundLogWindow, logWindowAppend } from './logStream.js';

const empty = () => ({ rows: [], windowRows: [], matchingIds: [], counts: { V: 0, D: 0, I: 0, W: 0, E: 0, F: 0, A: 0 }, issues: [], total: 0,
  pending: false, selectionPending: false, error: '', errorCode: '', pendingCount: 0, timeWarnings: [], unknownTimeCount: 0, ungroupedIssueCount: 0, omittedRows: 0 });
const browserWorker = () => typeof Worker === 'function' ? new Worker(new URL('../workers/log-view-worker.js', import.meta.url), { type: 'module' }) : null;
const querySignature = config => JSON.stringify([config.filter || {}, config.timeRange || { kind: 'all' }, config.rules || []]);

// Only used while paused. Preserve the original ID-based count even if an imported
// window replaces rows, or an ID is removed and reappears in the same batch.
function pausedAdditions(initial) {
  const counts = new Map();
  const add = id => counts.set(id, (counts.get(id) || 0) + 1);
  let previous = initial;
  for (const row of previous) add(row.id);
  return rows => {
    const delta = logWindowAppend(previous, rows);
    const start = delta?.kept ?? 0;
    let added = 0;
    for (let i = start; i < rows.length; i++) if (!counts.has(rows[i].id)) added++;
    if (!delta) counts.clear();
    else for (let i = 0; i < delta.head; i++) {
      const id = previous[i].id, n = counts.get(id) - 1;
      if (n) counts.set(id, n); else counts.delete(id);
    }
    for (let i = start; i < rows.length; i++) add(rows[i].id);
    previous = rows;
    return added;
  };
}

export function createLogViewController({ createWorker = browserWorker, timeoutMs = 1200 } = {}) {
  let state = empty(), worker = null, generation = 0, revision = 0, requestId = 0, timer = null, fallbackTimer = null;
  let indexedRows = [], latestRows = [], lastGoodRows = [], paused = false, scope = null, filter = {}, rules = [], timeRange, queryKey = '', blockedKey = '', dirty = false, inflight = null, disposed = false;
  const rowMap = new Map(), positions = new Map(), listeners = new Set(); let sequence = 0;
  let hasGood = false, acceptedScope = null, acceptedQueryKey = '';
  let sourceOmittedRows = 0;
  let acceptedRequest = null, deferredProjection = null;
  let replacement = 0, countPausedRows = null;
  const publish = patch => { if (!disposed) { state = { ...state, ...patch }; for (const listener of listeners) listener(); } };
  function stop() {
    clearTimeout(timer); clearTimeout(fallbackTimer); timer = null; fallbackTimer = null; generation++; inflight = null; dirty = false;
    acceptedRequest = null; deferredProjection = null;
    if (worker) { worker.onmessage = null; worker.onerror = null; worker.terminate(); worker = null; }
  }
  function failure(code, message) { blockedKey = queryKey; stop(); publish({ pending: false, errorCode: code, error: message }); }
  function accepted(result, rows, resultRequest = null) {
    const delta = Array.isArray(result.addedIds);
    if (delta && (result.baseRequest !== acceptedRequest || !Number.isSafeInteger(result.droppedMatches) ||
        result.droppedMatches < 0 || result.droppedMatches > state.matchingIds.length)) {
      acceptedRequest = null; dispatch(); return;
    }
    const extend = (before, added) => {
      if (!result.droppedMatches && !added.length) return before;
      const kept = before.length - result.droppedMatches, next = new Array(kept + added.length);
      for (let i = 0; i < kept; i++) next[i] = before[result.droppedMatches + i];
      for (let i = 0; i < added.length; i++) next[kept + i] = added[i];
      return next;
    };
    const ids = delta ? extend(state.matchingIds, result.addedIds) : result.ids;
    const matched = result.total === rows.length && ids.length === rows.length ? rows
      : delta ? extend(state.rows, result.addedIds.map(id => rowMap.get(id))) : ids.map(id => rowMap.get(id)).filter(Boolean);
    acceptedRequest = resultRequest;
    lastGoodRows = rows; hasGood = true; acceptedScope = scope; acceptedQueryKey = queryKey;
    publish({ ...result, ids, omittedRows: Math.max(result.omittedRows || 0, sourceOmittedRows), pending: false, selectionPending: false, error: '', errorCode: '', matchingIds: ids, rows: matched, windowRows: rows,
      issues: result.issues.map(group => Object.freeze({ ...group, representative: rowMap.get(group.representativeId), last: rowMap.get(group.lastId),
        members: group.memberIds?.map(id => rowMap.get(id)).filter(Boolean),
        context: Object.freeze(group.contextIds.map(id => rowMap.get(id)).filter(Boolean)) })) });
  }
  function currentPrefix(sent) {
    // A pure append does not invalidate a completed snapshot of the same filter.
    // Evictions, replacements and moving time windows must still wait for a fresh result.
    return sent.replacement === replacement && sent.rows.length > 0 &&
      sent.queryKey === queryKey && (!timeRange || timeRange.kind === 'all');
  }
  function receive(message, owner) {
    if (disposed || owner !== worker || message.generation !== generation || !inflight || message.requestId !== inflight.requestId) return;
    clearTimeout(timer); timer = null; const sent = inflight; inflight = null;
    if (message.type === 'error') { failure(message.code || 'QUERY_FAILED', message.code === 'RULE_INVALID' ? tr('日志诊断规则无效，请修改或停用规则；上一视图已保留。') : tr('日志过滤失败，请修改条件后重试；上一视图已保留。')); return; }
    let result = message.result;
    // A newer batch can arrive while the worker is replying. Carry the wire
    // baseline forward, but never publish stale counts, rows or evidence.
    if (deferredProjection && result.baseRequest === deferredProjection.request) {
      const previous = deferredProjection.result;
      if (previous.ids) {
        result = { ...result, ids: previous.ids.slice(result.droppedMatches).concat(result.addedIds) };
        delete result.addedIds; delete result.droppedMatches; delete result.baseRequest;
      } else {
        const retained = state.matchingIds.length - previous.droppedMatches;
        result = { ...result, baseRequest: previous.baseRequest,
          droppedMatches: previous.droppedMatches + Math.min(retained, result.droppedMatches),
          addedIds: previous.addedIds.slice(Math.max(0, result.droppedMatches - retained)).concat(result.addedIds) };
      }
    }
    if (dirty || sent.revision !== revision || sent.queryKey !== queryKey) {
      dirty = false;
      if (currentPrefix(sent)) {
        deferredProjection = null; accepted(result, sent.rows, sent.requestId);
      } else deferredProjection = { result, request: sent.requestId };
      if (!inflight) dispatch();
      return;
    }
    deferredProjection = null;
    accepted(result, sent.rows, sent.requestId);
  }
  function ensureWorker() {
    if (worker) return true;
    try { worker = createWorker(); } catch { worker = null; }
    if (!worker) return false;
    const owner = worker;
    worker.onmessage = event => receive(event.data, owner);
    worker.onerror = () => { if (owner === worker) failure('WORKER_FAILED', tr('日志过滤线程已停止，上一视图已保留，请重试。')); };
    worker.postMessage({ type: 'sync', generation, revision, reset: true, upsertRows: indexedRows, removedIds: [] }); return true;
  }
  function fallback(sent) {
    if (filter.regex || rules.some(rule => rule.enabled === true)) { failure('WORKER_REQUIRED', tr('正则过滤需要独立线程，当前环境不可用；未在界面线程执行。')); return; }
    let query;
    try { query = createLogQuery(sent.rows, { filter, timeRange, rules, allowRegex: false }); }
    catch { failure('QUERY_FAILED', tr('日志过滤失败，请修改条件后重试；上一视图已保留。')); return; }
    let offset = 0;
    const chunk = () => {
      if (disposed || inflight !== sent) return;
      for (const end = Math.min(sent.rows.length, offset + 100); offset < end; offset++) query.visit(sent.rows[offset], offset);
      if (offset < sent.rows.length) { fallbackTimer = setTimeout(chunk, 0); return; }
      clearTimeout(timer); timer = null; inflight = null;
      if (dirty || sent.revision !== revision || sent.queryKey !== queryKey) {
        dirty = false;
        if (currentPrefix(sent)) accepted(query.finish(), sent.rows);
        dispatch(); return;
      }
      accepted(query.finish(), sent.rows);
    };
    fallbackTimer = setTimeout(chunk, 0);
  }
  function dispatch() {
    if (disposed || blockedKey === queryKey && blockedKey) return;
    if (inflight) { dirty = true; return; }
    const sent = { requestId: ++requestId, revision, replacement, queryKey, rows: indexedRows };
    publish({ pending: true, selectionPending: !hasGood || acceptedScope !== scope || acceptedQueryKey !== queryKey, error: '', errorCode: '' }); inflight = sent;
    timer = setTimeout(() => { if (inflight === sent) {
      const ruleTimeout = !filter.regex && rules.some(rule => rule.enabled === true);
      failure(ruleTimeout ? 'RULE_TIMEOUT' : 'QUERY_TIMEOUT', ruleTimeout ? tr('日志规则匹配超时，已终止独立线程并保留上一视图；请修改或停用相关规则。') : tr('日志过滤超时，已终止独立线程并保留上一视图；请缩小范围或修改正则。'));
    } }, timeoutMs);
    try {
      if (ensureWorker()) worker.postMessage({ type: 'query', generation, revision, requestId: sent.requestId,
        baseRequest: deferredProjection?.request ?? acceptedRequest, filter, timeRange, rules });
      else fallback(sent);
    } catch { failure('WORKER_FAILED', tr('日志过滤线程已停止，上一视图已保留，请重试。')); }
  }
  function sync(rows, reset = false) {
    if (reset) {
      replacement++;
      rowMap.clear(); positions.clear(); sequence = 0;
      for (const row of rows) { if (!row || !(typeof row.id === 'string' || Number.isFinite(row.id))) continue; positions.set(row.id, sequence++); rowMap.set(row.id, row); }
      indexedRows = rows; revision++;
      if (worker) worker.postMessage({ type: 'sync', generation, revision, reset: true, upsertRows: rows, removedIds: [] });
      return true;
    }
    // The normal ring path retains object identities in order. Check overlap by reference,
    // not by numeric/sorted IDs, then touch only evicted/new records in the maps and IPC.
    if (indexedRows === rows) return false;
    if (!reset && indexedRows.length && rows.length) {
      const delta = logWindowAppend(indexedRows, rows);
      const start = delta ? delta.head : indexedRows.indexOf(rows[0]), retained = start < 0 ? 0 : indexedRows.length - start;
      if (retained > 0 && retained <= rows.length && rows[retained - 1] === indexedRows.at(-1)) {
        let same = true;
        if (!delta) for (let index = 0; index < retained; index++) if (rows[index] !== indexedRows[start + index]) { same = false; break; }
        if (same) {
          const removedIds = indexedRows.slice(0, start).map(row => row.id), upsertRows = rows.slice(retained);
          if (!removedIds.length && !upsertRows.length) return false;
          if (removedIds.length || upsertRows.some(row => rowMap.has(row.id))) replacement++;
          for (const id of removedIds) { rowMap.delete(id); positions.delete(id); }
          for (const row of upsertRows) { if (!positions.has(row.id)) positions.set(row.id, sequence++); rowMap.set(row.id, row); }
          indexedRows = rows; revision++;
          if (worker) worker.postMessage({ type: 'sync', generation, revision, reset: false, upsertRows, removedIds });
          return true;
        }
      }
    }
    const upsertRows = [], removedIds = [], keep = new Set(); let lastPosition = -1, newSeen = false, reorder = false;
    for (const row of rows) {
      if (!row || !(typeof row.id === 'string' || Number.isFinite(row.id))) continue;
      keep.add(row.id);
      if (!rowMap.has(row.id)) newSeen = true;
      else { const at = positions.get(row.id); if (newSeen || at < lastPosition) reorder = true; lastPosition = at; }
      if (rowMap.get(row.id) !== row) upsertRows.push(row);
    }
    for (const id of rowMap.keys()) if (!keep.has(id)) removedIds.push(id);
    reset ||= reorder;
    const changed = reset || upsertRows.length > 0 || removedIds.length > 0;
    if (!changed) return false;
    replacement++;
    if (reset) { rowMap.clear(); positions.clear(); sequence = 0; }
    for (const id of removedIds) { rowMap.delete(id); positions.delete(id); }
    for (const row of reset ? rows : upsertRows) { if (!positions.has(row.id)) positions.set(row.id, sequence++); rowMap.set(row.id, row); }
    indexedRows = rows; revision++;
    if (worker) worker.postMessage({ type: 'sync', generation, revision, reset, upsertRows: reset ? rows : upsertRows, removedIds: reset ? [] : removedIds });
    return true;
  }
  function update(config) {
    if (disposed) return;
    const rows = Array.isArray(config.entries) ? config.entries : [], bounded = boundLogWindow(rows, { limit: LOG_WORKBENCH_LIMIT }), nextRows = bounded.entries;
    const nextScope = String(config.scopeKey || ''), nextKey = querySignature(config);
    const changedScope = nextScope !== scope, changedQuery = nextKey !== queryKey, nextPaused = config.paused === true;
    if (changedScope) { stop(); rowMap.clear(); positions.clear(); indexedRows = []; latestRows = []; lastGoodRows = []; hasGood = false; acceptedScope = null; acceptedQueryKey = ''; scope = nextScope; paused = false; blockedKey = ''; revision = 0; state = empty(); sourceOmittedRows = 0; }
    sourceOmittedRows = Math.max(sourceOmittedRows, bounded.omittedRows);
    if (changedQuery) { if (inflight) stop(); blockedKey = ''; }
    filter = { ...(config.filter || {}) }; rules = config.rules || []; timeRange = config.timeRange ? { ...config.timeRange } : undefined; queryKey = nextKey;
    if (nextPaused) {
      if (!paused) {
        stop(); paused = true; sync(hasGood ? lastGoodRows : nextRows, true);
        countPausedRows = pausedAdditions(indexedRows);
        publish({ pendingCount: indexedRows === nextRows ? 0 : countPausedRows(nextRows) });
      } else if (nextRows !== latestRows) publish({ pendingCount: state.pendingCount + countPausedRows(nextRows) });
      latestRows = nextRows;
      if (changedQuery || changedScope || !hasGood) dispatch();
      return;
    }
    const resumed = paused; paused = false; countPausedRows = null; latestRows = nextRows;
    const changedRows = sync(nextRows, changedScope || resumed);
    if (resumed) publish({ pendingCount: 0 });
    if (changedRows || changedQuery || changedScope) dispatch();
  }
  return { update, getSnapshot: () => state, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    isSelectionCurrent: config => hasGood && acceptedScope === String(config.scopeKey || '') && acceptedQueryKey === querySignature(config),
    activate() { if (disposed) { disposed = false; scope = null; blockedKey = ''; } },
    cancel() { blockedKey = queryKey; stop(); publish({ pending: false, errorCode: 'QUERY_CANCELLED', error: tr('已取消过滤，上一视图保持不变。') }); },
    retry() { blockedKey = ''; stop(); dispatch(); }, dispose() { disposed = true; stop(); listeners.clear(); } };
}
