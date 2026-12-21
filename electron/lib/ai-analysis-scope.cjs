const { tr } = require('./localization.cjs');
const { validatePlannedCitations } = require('./ai-workspace-request-plan.cjs');
const { materialInfo } = require('./ai-material-manifest.cjs');
const fail = () => Object.assign(Error(tr('未获得有效分析样本，请调整材料或改用全量分析。')), { code: 'AI_SAMPLE_EMPTY', safe: true });

const SIGNAL = /\b(anr|fatal(?: exception)?|crash|exception|panic|timeout|error|fail(?:ure|ed)?|denied|oom|watchdog|warning|warn)\b|无响应|超时|错误|异常|失败|崩溃|卡顿/i;
const severe = /fatal|anr|crash|panic|oom|watchdog|崩溃|无响应/i;
const anomaly = /^A(\d+),([a-z-]+),[\d.-]+,([\d.]+),[\d-]+,\d+,/i;

// Worker-side reduction. Keep one strongest representative per signature,
// local temporal coverage, and (deep mode) neighbouring lines for anomalies.
function rankScope({ text, traceLine, mode, limit, trace }, check = () => {}) {
  const summary = { count: 0, groups: {}, samples: [] };
  const candidates = new Map(), byType = new Map(), anchors = new Map();
  const lines = text.split('\n');
  let last = null, keepNext = false;
  function add(line, value, kind, score, key) {
    const position = ++summary.count;
    const point = { line, value, score, position, key, kind };
    if (kind) {
      if (Object.keys(summary.groups).length < 64 || Object.hasOwn(summary.groups, kind)) {
        summary.groups[kind] = (summary.groups[kind] || 0) + 1;
      }
      if (byType.size < 64 || byType.has(kind)) {
        if (!byType.has(kind) || byType.get(kind).score < score) byType.set(kind, point);
      }
    }
    if (mode === 'focus' && kind && last) anchors.set(last.key, last);
    if (keepNext || position === 1) anchors.set(key, point);
    keepNext = mode === 'focus' && Boolean(kind);
    if (!candidates.has(key) || candidates.get(key).score < score) candidates.set(key, point);
    if (candidates.size > limit * 4) {
      const best = [...candidates.values()].sort((a,b) => b.score - a.score || a.position-b.position).slice(0, limit);
      candidates.clear();
      for (const row of best) candidates.set(row.key, row);
    }
    if (anchors.size > limit * 2) anchors.delete(anchors.keys().next().value);
    last = point;
  }
  for (let index = 0; index < lines.length; index++) {
    if (index % 256 === 0) check();
    const match = /^\[L(\d+)\] (.*)$/s.exec(lines[index]);
    const line = traceLine || Number(match?.[1]) || index + 1;
    const value = match ? match[2] : lines[index];
    if (trace) {
      if (line === 1 && !traceLine) continue;
      let i = 0;
      for (const record of value.split(';')) {
        if (++i % 512 === 0) check();
        const fields = anomaly.exec(record);
        if (!fields) continue;
        const kind = fields[2];
        add(line, record, kind, Number(fields[3]) || 0, kind + ':' + fields[1]);
      }
    } else {
      const excerpt = value.length > 3000 ? value.slice(0, 1500) + ' … ' + value.slice(-1500) : value;
      const kind = SIGNAL.exec(excerpt)?.[0]?.toLowerCase();
      const signature = excerpt.replace(/\b(?:0x[\da-f]+|\d+)\b/gi,'#').slice(0, 144);
      add(line, excerpt, kind, kind ? severe.test(kind) ? 30 : 20 : 1, mode === 'focus' ? String(line) : signature);
    }
  }
  const chosen = new Map();
  function choose(point) {
    if (point && chosen.size < limit) chosen.set(point.position, point);
  }
  for (const point of byType.values()) choose(point);
  choose(last);
  const ranked = [...candidates.values()].sort((a,b) => b.score - a.score || a.position-b.position);
  for (const point of ranked.slice(0, Math.ceil(limit * 0.6))) choose(point);
  if (mode === 'focus') for (const point of anchors.values()) choose(point);
  for (const point of ranked) choose(point);
  summary.samples = [...chosen.values()].map(({ line, value, score, kind }) => ({ line, value, score, kind }));
  return summary;
}

// Keep rare categories represented even across thousands of spool chunks.
function selectSamples(samples, limit, trace) {
  const ranked = samples.sort((a,b) => b.score - a.score);
  const byKind = new Map();
  for (const item of ranked) if (item.kind && !byKind.has(item.kind)) byKind.set(item.kind, item);
  const selected = new Map();
  for (const row of [...byKind.values(), ...ranked]) {
    // A trace packs many distinct anomalies into one line. A spooled log may
    // instead split a single very long line across several adjacent chunks.
    const id = trace ? row.value : row.line;
    if (!selected.has(id)) selected.set(id, row);
    if (selected.size === limit) break;
  }
  return [...selected.values()];
}

function traceContext(entry) {
  if (entry.provenance?.trust !== 'server-snapshot' || !['perfetto','perfetto-batches'].includes(entry.provenance.origin)) return;
  const header = entry.text.slice(0, 16384).split('\n',1)[0].replace(/^\[L1\] /,'');
  let parsed;
  try { parsed = JSON.parse(header); } catch { return; }
  if (!['perfetto-batches','all-anomalies'].includes(parsed.scope)) return;
  const { clock, offsetUnit, alignedToHost, startMs, endMs, unverified, clipped, thresholds, anomalyCount } = parsed;
  return { clock, offsetUnit, alignedToHost, startMs, endMs, unverified, clipped, thresholds, anomalyCount };
}

async function sampleAnalysis({ payload, trace, mode, signal, rank }) {
  if (!['quick','focus'].includes(mode)) throw fail();
  const max = mode === 'quick' ? 36 : 168;
  const limit = Math.max(1, Math.floor(max / payload.evidence.length));
  const evidence = [], mappings = [];
  const coverage = { scope: mode, included: 0, total: 0, groups: {} };
  for (const entry of payload.evidence) {
    const info = materialInfo(entry);
    const perfetto = traceContext(entry);
    const isTrace = Boolean(trace || perfetto);
    let picked = [];
    let count = 0;
    const visit = async (text, traceLine) => {
      const reduced = await rank({ text, traceLine, trace: isTrace, mode, limit });
      count += reduced.count;
      for (const [group, amount] of Object.entries(reduced.groups)) {
        if (!Object.hasOwn(coverage.groups, group) && Object.keys(coverage.groups).length === 64) continue;
        coverage.groups[group] = (coverage.groups[group] || 0) + amount;
      }
      picked.push(...reduced.samples);
      if (picked.length > limit * 3) picked = selectSamples(picked, limit, isTrace);
    };
    if (trace) {
      for await (const part of require('./performance-trace-material.cjs').materialParts(entry, trace, signal)) {
        await visit(part.text, 2 + Math.floor(part.index / trace.span));
      }
    } else if (info) {
      const dir = require('./ai-material-freeze.cjs').materialDir(entry.provenance.binding);
      for await (const part of require('./ai-material-spool.cjs').readTextParts(dir, info, { signal })) {
        await visit(part.text);
        if (part.continuedBefore) count--;
      }
    } else if (entry.text) await visit(entry.text);
    if ((trace && trace.total !== count) || (perfetto?.anomalyCount && perfetto.anomalyCount !== count)) throw fail();
    if (!count && !entry.unavailable) continue;
    const selected = selectSamples(picked, limit, isTrace).sort((a,b) => a.line - b.line);
    const lines = new Map();
    for (const item of selected) lines.set(item.line, (lines.has(item.line) ? lines.get(item.line) + ';' : '') + item.value);
    for (const line of lines.keys()) mappings.push({ evidenceId: entry.id, lineStart: line, lineEnd: line });
    coverage.included += selected.length;
    coverage.total += count;
    evidence.push({ id: entry.id, source: entry.source, label: entry.label, capturedAt: entry.capturedAt,
      timeBasis: entry.timeBasis, numbered: true, unavailable: entry.unavailable, truncated: true, sampled: true,
      ...(perfetto && { perfetto }),
      sampleCount: selected.length, totalCount: count, text: [...lines].map(([line, value]) => '[L' + line + '] ' + value).join('\n') });
  }
  if (!coverage.included) throw fail();
  return { coverage, payload: { ...payload, evidence, coverage },
    validate: result => validatePlannedCitations(result, mappings) };
}

function analysisEstimate(coverage, requestCount, bytes, continuation) {
  const calls = Math.max(0, requestCount - (continuation?.reusedMaps || 0));
  const size = Math.ceil(bytes * calls / requestCount);
  const reused = continuation?.replay || 0;
  let remaining=requestCount, summaries=0;
  while (remaining>1) {
    remaining=Math.ceil(remaining/32);
    summaries+=remaining;
  }
  summaries=Math.max(0,summaries-(reused-(continuation?.reusedMaps||0)));
  const outputPerRequest=3000;
  return { ...coverage, min: Math.ceil(size / 5), max: size, calls, reused, summaries,
    outputLimit:(calls+summaries)*outputPerRequest,
    summaryInput:summaries ? (requestCount+summaries-1)*outputPerRequest : 0 };
}
module.exports = { rankScope, sampleAnalysis, analysisEstimate };
