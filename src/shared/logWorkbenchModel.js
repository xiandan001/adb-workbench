import { levelOrder } from './logTypes.js';
import { compileLogText } from './logSearchTerms.js';
import { createIssueBuckets } from './logIssueBuckets.js';
import { incidentSignature, addTime, emptyDistribution } from '../../electron/lib/incident-clusters.mjs';
import { LOG_VIEW_BYTES, logRowByteLength } from './logStream.js';

export const LOG_WORKBENCH_LIMIT = 50000;
export const LOG_WORKBENCH_BYTES = LOG_VIEW_BYTES;
export const LOG_ISSUE_LIMIT = 100;
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 512 || Number.isFinite(id);
export function applyLogRowFilter(filter, { field, value, mode = 'include' }) {
  if (!['pkg', 'tag', 'pid'].includes(field) || !['include', 'remove'].includes(mode)
    || field === 'pid' && (!Number.isSafeInteger(value) || value < 0)
    || field !== 'pid' && (typeof value !== 'string' || !value || value.length > 2000)) throw new Error('ROW_FILTER_INVALID');
  const next = { ...filter };
  if (mode === 'include') next[field] = value;
  else if (next[field] === value) delete next[field];
  return next;
}
export function logEntryTimestamp(entry, requested = 'source') {
  if (requested === 'received') return { value: Number.isFinite(entry?.receivedAt) ? entry.receivedAt : null, basis: 'received', reliableDate: true };
  const basis = entry?.clockBasis;
  const known = typeof basis === 'string' && !['unknown', 'received', 'host-received'].includes(basis);
  return { value: known && Number.isFinite(entry?.ts) ? entry.ts : null, basis: basis || 'unknown', reliableDate: known && !basis.includes('year-unknown') };
}
function compile(filter = {}, allowRegex = true) {
  for (const key of ['text', 'excludeText', 'pkg', 'tag', 'domain', 'regex']) if (filter[key] && (typeof filter[key] !== 'string' || filter[key].length > 5000)) throw new Error('LOG_FILTER_INVALID');
  if (filter.regex && !allowRegex) throw Object.assign(new Error('WORKER_REQUIRED'), { code: 'WORKER_REQUIRED' });
  const regex = filter.regex ? new RegExp(filter.regex, filter.regexFlags || 'i') : null;
  const lower = key => filter[key]?.toLocaleLowerCase();
  const pkg = lower('pkg'), tag = lower('tag'), domain = lower('domain'), text = compileLogText(filter.text), exclude = lower('excludeText');
  const foreground = pkg && Array.isArray(filter.foregroundPids)
    ? new Set(filter.foregroundPids.filter(pid => Number.isSafeInteger(pid) && pid > 0)) : null;
  const subprocess = foreground && filter.pkg + ':';
  return entry => {
    if (!filter.level && filter.minLevel && entry.level && levelOrder[entry.level] < levelOrder[filter.minLevel]) return false;
    if (Number.isFinite(filter.pid) && entry.pid !== filter.pid) return false;
    if (foreground) {
      const owner = entry.pkg || entry.processName;
      if (owner ? owner !== filter.pkg && !owner.startsWith(subprocess) : !foreground.has(entry.pid)) return false;
    } else if (pkg && !(entry.pkg || entry.processName || '').toLocaleLowerCase().includes(pkg)) return false;
    if (tag && !(entry.tag || '').toLocaleLowerCase().includes(tag)) return false;
    if (domain && !(entry.domain || '').toLocaleLowerCase().includes(domain)) return false;
    if ((text && !text(entry)) || (exclude && String(entry.raw || '').toLocaleLowerCase().includes(exclude))) return false;
    if (regex) { regex.lastIndex = 0; if (!regex.test(entry.raw || '')) return false; }
    return true;
  };
}
function timeWindow(rows, range = { kind: 'all' }) {
  const warnings = new Set(); let unknownTimeCount = 0;
  if (!range || range.kind === 'all') return { accept: () => true, warnings, unknown: () => 0 };
  const basis = range.basis === 'received' ? 'received' : 'source';
  const duration = range.kind === 'around' ? range.windowMs : range.durationMs;
  if (!['recent', 'around'].includes(range.kind) || !Number.isFinite(duration) || duration < 0 || duration > 86400000) throw new Error('LOG_TIME_RANGE_INVALID');
  let anchor = null;
  for (const entry of rows) {
    const time = logEntryTimestamp(entry, basis);
    if (range.kind === 'around' ? entry.id === range.entryId : time.value !== null && (anchor === null || time.value > anchor)) anchor = time.value;
  }
  if (anchor === null) warnings.add('TIME_ANCHOR_UNKNOWN');
  const from = anchor === null ? null : anchor - duration, to = range.kind === 'around' && anchor !== null ? anchor + duration : anchor;
  return { warnings, unknown: () => unknownTimeCount, accept: entry => {
    const time = logEntryTimestamp(entry, basis);
    if (time.value === null) { unknownTimeCount++; warnings.add('UNKNOWN_TIME_EXCLUDED'); return false; }
    if (basis === 'source' && time.basis !== 'explicit-offset') warnings.add(time.reliableDate ? 'SOURCE_LOCAL_TIME' : 'SOURCE_YEAR_UNKNOWN');
    return anchor !== null && time.value >= from && time.value <= to;
  } };
}
function compileRules(rules = [], allowRegex) {
  if (!Array.isArray(rules) || rules.length > 500) throw Object.assign(new Error('RULE_INVALID'), { code: 'RULE_INVALID' });
  return rules.filter(rule => rule.enabled === true).map(rule => {
    if (!allowRegex) throw Object.assign(new Error('WORKER_REQUIRED'), { code: 'WORKER_REQUIRED' });
    if (typeof rule.id !== 'string' || typeof rule.pattern !== 'string' || !rule.pattern || rule.pattern.length > 5000) throw Object.assign(new Error('RULE_INVALID'), { code: 'RULE_INVALID' });
    let regex; try { regex = new RegExp(rule.pattern, rule.flags || 'i'); } catch { throw Object.assign(new Error('RULE_INVALID'), { code: 'RULE_INVALID' }); }
    const keywords = Array.isArray(rule.keywords) ? rule.keywords.slice(0, 100).map(value => String(value).toLocaleLowerCase()) : [];
    return { id: rule.id, severity: rule.severity, kind: rule.type || 'rule', label: rule.label || '', needsLower: keywords.length > 0, test(entry, lowerRaw) {
      const raw = String(entry.raw || '');
      if (keywords.length && !keywords.some(keyword => lowerRaw.includes(keyword))) return false;
      regex.lastIndex = 0; return regex.test(raw);
    } };
  });
}
function signatureId(value) { let hash = 2166136261; for (let index = 0; index < value.length; index++) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619); return (hash >>> 0).toString(16); }

function createRowEvaluator(filter, rules, allowRegex) {
  const matches = compile(filter, allowRegex), compiledRules = compileRules(rules, allowRegex), needsLower = compiledRules.some(rule => rule.needsLower);
  const split = new Set(filter?.splitIncidents);
  return entry => {
    if (!matches(entry)) return { matches: false };
    // Level chips count all otherwise eligible rows, but never generate issues from hidden rows.
    if (filter.level && filter.level !== entry.level) return { matches: false, countOnly: true };
    const lowerRaw = needsLower ? entry.raw.toLocaleLowerCase() : '', rule = compiledRules.find(candidate => candidate.test(entry, lowerRaw));
    const kind = rule?.kind || (['E', 'F', 'A'].includes(entry.level) ? 'error' : '');
    const signature = !kind ? '' : filter?.disableIncidents ? JSON.stringify([entry.id]) : incidentSignature(entry, kind, rule?.id, split);
    return { matches: true, rule, kind, signature };
  };
}

const levelCounts = () => ({ V: 0, D: 0, I: 0, W: 0, E: 0, F: 0, A: 0 });
function issueClock(entry) {
  const source = logEntryTimestamp(entry);
  return source.value !== null ? source : logEntryTimestamp(entry, 'received');
}
function issueGroups(contextIds, page) {
  const groups = new Map(); let ungroupedIssueCount = 0;
  return { visit(entry, index, { kind, rule, signature }, timestamp = issueClock(entry), count = 1,
    basis = timestamp.basis, min = timestamp.value, max = timestamp.value, memberIds, distribution) {
    let group = groups.get(signature);
    if (!group) {
      if (groups.size === LOG_ISSUE_LIMIT) { ungroupedIssueCount += count; return; }
      group = { id: `issue-${signatureId(signature)}-${groups.size}`, signature, severity: rule?.severity, kind, ruleId: rule?.id || '', label: rule?.label || '', count: 0, firstTime: null, lastTime: null, timeBasis: timestamp.value === null ? 'unknown' : timestamp.basis,
        reliableDate: timestamp.reliableDate, representativeId: entry.id, distribution: emptyDistribution(), contextIds: contextIds(index) };
      groups.set(signature, group);
    }
    if (page?.signature === signature) {
      group.memberIds ??= [];
      const from = Math.max(0, page.offset - group.count), to = Math.min(count, page.offset + 8 - group.count);
      for (let i = from; i < to; i++) group.memberIds.push(memberIds ? memberIds[i] : entry.id);
    }
    group.count += count;
    group.lastId = memberIds ? memberIds[memberIds.length - 1] : entry.id;
    if (distribution) for (let i = 0; i < distribution.length; i++) group.distribution[i] += distribution[i];
    else addTime(group.distribution, timestamp.value);
    if (min !== null && group.timeBasis === basis && !(count > 1 && basis === 'mixed')) {
      group.firstTime = group.firstTime === null ? min : Math.min(group.firstTime, min);
      group.lastTime = group.lastTime === null ? max : Math.max(group.lastTime, max);
    } else if (min !== null) { group.timeBasis = 'mixed'; group.firstTime = null; group.lastTime = null; }
  }, finish: () => ({ issues: [...groups.values()], ungroupedIssueCount }) };
}

// Full queries and the non-regex UI fallback still use exactly the same issue grouping policy.
export function createLogQuery(rows, { filter = {}, timeRange, rules = [], allowRegex = true, evaluateEntry } = {}) {
  const evaluate = evaluateEntry || createRowEvaluator(filter, rules, allowRegex), time = timeWindow(rows, timeRange), ids = [], counts = levelCounts();
  const groups = issueGroups(index => rows.slice(Math.max(0, index - 5), index + 6).map(row => row.id), filter.incidentPage);
  const repeated = filter.hideRepeats ? new Set() : null;
  return { visit(entry, index) {
    if (!time.accept(entry)) return;
    const result = evaluate(entry);
    if (!result.matches && !result.countOnly) return;
    if (repeated) {
      const key = JSON.stringify([entry.pid, entry.tag, entry.level, entry.pkg, entry.message ?? entry.raw]);
      if (repeated.has(key)) return;
      repeated.add(key);
    }
    if (Object.hasOwn(counts, entry.level)) counts[entry.level]++;
    if (result.countOnly) return;
    ids.push(entry.id);
    if (result.kind) groups.visit(entry, index, result);
  }, finish: () => ({ ids, counts, ...groups.finish(), total: rows.length, unknownTimeCount: time.unknown(), timeWarnings: [...time.warnings] }) };
}

// A fixed filter over all times is row-local. Track matching IDs and counts in
// order; only issue rows participate in grouping. Raw neighbors, including
// non-matches, remain available for the same representative/context policy.
function createAppendProjection(level) {
  const issueRows = createIssueBuckets(issueClock), counts = levelCounts();
  const countedOnly = level ? new WeakSet() : null;
  let ordered = [], head = 0, offset = 0, matches = [], matchHead = 0, lastSentEnd = 0, dropped = 0;
  return { append(row, result) {
    const at = offset + ordered.length;
    ordered.push(row);
    if (result.countOnly && Object.hasOwn(counts, row.level)) {
      countedOnly.add(row);
      counts[row.level]++;
    }
    if (!result.matches) return;
    matches.push(row.id);
    if (Object.hasOwn(counts, row.level)) counts[row.level]++;
    if (result.kind) issueRows.append(row, at, result);
  }, drop(id) {
    const row = ordered[head];
    if (!row || row.id !== id) return false;
    const at = offset + head;
    ordered[head++] = null;
    if (head > 1024 && head * 2 >= ordered.length) { ordered = ordered.slice(head); offset += head; head = 0; }
    if (countedOnly?.delete(row)) counts[row.level]--;
    if (matchHead < matches.length && matches[matchHead] === id) {
      if (matchHead < lastSentEnd) dropped++;
      matches[matchHead++] = null;
      if (Object.hasOwn(counts, row.level)) counts[row.level]--;
      issueRows.drop(id, at);
      if (matchHead > 1024 && matchHead * 2 >= matches.length) {
        matches = matches.slice(matchHead); lastSentEnd = Math.max(0, lastSentEnd - matchHead); matchHead = 0;
      }
    }
    return true;
  }, finish(delta, page) {
    const groups = issueGroups(at => {
      const context = [];
      const position = at - offset;
      for (let i = Math.max(head, position - 5); i < Math.min(ordered.length, position + 6); i++) context.push(ordered[i].id);
      return context;
    }, page);
    issueRows.visit(groups.visit);
    const output = { ...(delta ? { droppedMatches: dropped, addedIds: matches.slice(Math.max(matchHead, lastSentEnd)) } : { ids: matches.slice(matchHead) }),
      counts: { ...counts }, total: ordered.length - head, ...groups.finish(), unknownTimeCount: 0, timeWarnings: [] };
    lastSentEnd = matches.length; dropped = 0;
    return output;
  } };
}
// A busy device can fill the entire rolling buffer in less than a minute.
// When all dated rows fit, only undated rows need excluding. Check both
// limits (not just the first/last row), since device clocks can jump.
function coveredRecent(rows, range) {
  const basis = range.basis === 'received' ? 'received' : 'source';
  const warnings = new Set();
  let min = Infinity, max = -Infinity, unknownTimeCount = 0;
  if (!Number.isFinite(range.durationMs) || range.durationMs < 0 || range.durationMs > 86400000) return null;
  for (const row of rows) {
    const time = logEntryTimestamp(row, basis);
    if (time.value === null) {
      unknownTimeCount++; warnings.add('UNKNOWN_TIME_EXCLUDED'); continue;
    }
    if (basis === 'source' && time.basis !== 'explicit-offset') warnings.add(time.reliableDate ? 'SOURCE_LOCAL_TIME' : 'SOURCE_YEAR_UNKNOWN');
    min = Math.min(min, time.value);
    max = Math.max(max, time.value);
    if (max - min > range.durationMs) return null;
  }
  return Number.isFinite(max) ? { basis, unknownTimeCount, timeWarnings: [...warnings] } : null;
}

export function createLogViewIndex({ limit = LOG_WORKBENCH_LIMIT, maxBytes = LOG_WORKBENCH_BYTES } = {}) {
  const rows = new Map(), sizes = new Map(); let bytes = 0, omittedRows = 0, evaluatorKey = '', evaluator, evaluated = new WeakMap();
  let incremental, lastRequest, activeKey = '', changed = [];
  const invalidate = () => { incremental = null; changed = []; lastRequest = null; };
  const track = change => { if (incremental) { if (changed.length >= limit * 2) invalidate(); else changed.push(change); } };
  const remove = id => { if (rows.delete(id)) { bytes -= sizes.get(id) || 0; sizes.delete(id); track({ id }); } };
  return { sync({ reset = false, removedIds = [], upsertRows = [] } = {}) {
    if (reset) { invalidate(); rows.clear(); sizes.clear(); bytes = 0; omittedRows = 0; }
    for (const id of removedIds) remove(id);
    for (const row of upsertRows) {
      if (!validId(row?.id) || typeof row.raw !== 'string') continue;
      const size = logRowByteLength(row);
      if (size > maxBytes) { remove(row.id); omittedRows++; continue; }
      if (rows.has(row.id)) { bytes -= sizes.get(row.id) || 0; invalidate(); }
      track({ row });
      rows.set(row.id, row); sizes.set(row.id, size); bytes += size;
      while (rows.size > limit || bytes > maxBytes) { remove(rows.keys().next().value); omittedRows++; }
    }
    return { size: rows.size, bytes, omittedRows };
  }, query(options = {}, wire) {
    const { incidentPage, ...predicate } = options.filter || {};
    const key = JSON.stringify([predicate, options.rules || [], options.allowRegex !== false]);
    if (key !== evaluatorKey) { evaluator = createRowEvaluator(options.filter || {}, options.rules || [], options.allowRegex !== false); evaluated = new WeakMap(); evaluatorKey = key; }
    let evaluatedRows = 0;
    const evaluateEntry = entry => { let value = evaluated.get(entry); if (!value) { value = evaluator(entry); evaluated.set(entry, value); evaluatedRows++; } return value; };
    const recent = wire && options.timeRange?.kind === 'recent' ? coveredRecent(rows.values(),options.timeRange) : null;
    if (wire && !predicate.hideRepeats && (recent || !options.timeRange || options.timeRange.kind === 'all')) {
      const projectionKey = recent ? JSON.stringify([key,recent.basis,options.timeRange.durationMs]) : key;
      // Only incoming rows are evaluated on this path. Caching every predicate
      // object separately would add a 50k-entry allocation on each filter edit.
      const append = row => {
        if (recent && logEntryTimestamp(row,recent.basis).value === null) {
          incremental.append(row, { matches:false });
          return;
        }
        incremental.append(row, evaluator(row)); evaluatedRows++;
      };
      let reusable = incremental && activeKey === projectionKey;
      if (reusable) for (const change of changed) {
        if (change.row) append(change.row);
        else if (!incremental.drop(change.id)) { reusable = false; break; }
      }
      if (!reusable) {
        incremental = createAppendProjection(predicate.level); activeKey = projectionKey;
        for (const entry of rows.values()) append(entry);
      }
      changed = [];
      const delta = Boolean(reusable && wire.base === lastRequest && Number.isSafeInteger(lastRequest));
      const result = incremental.finish(delta, incidentPage);
      if (recent) {
        result.unknownTimeCount=recent.unknownTimeCount;
        result.timeWarnings=recent.timeWarnings;
      }
      lastRequest = wire.request;
      return { ...result, ...(delta && { baseRequest: wire.base }), retainedBytes: bytes, omittedRows, evaluatedRows };
    }
    invalidate();
    const snapshot = [...rows.values()], query = createLogQuery(snapshot, { ...options, evaluateEntry });
    snapshot.forEach(query.visit); return { ...query.finish(), retainedBytes: bytes, omittedRows, evaluatedRows };
  }, get size() { return rows.size; }, get bytes() { return bytes; } };
}
