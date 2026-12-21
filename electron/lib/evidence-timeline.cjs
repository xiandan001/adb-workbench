const path = require('node:path');
const { assetPath } = require('./evidence-zip.cjs');
const { automaticLogKind } = require('./reproduction-auto-logs.cjs');
const { isHarmonyDevice } = require('./device-platform.cjs');
const { measuredFps } = require('./performance-fps.mjs');

const ROOT = 'evidence/';
const RUN = ROOT + 'run-result.json';
const LIMIT = 8 * 1024 * 1024;
const MAX_EVENTS = 400;
const MAX_INPUT_EVENTS = 20_000;
const MAX_OFFSET = 7 * 24 * 60 * 60 * 1000;
const text = (value, max = 480) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const fileLink = name => ({ name });
const array = value => Array.isArray(value) ? value : [];
const time = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) ? Date.parse(value) : NaN;
const offset = value => Number.isFinite(value) && value >= 0 && value <= MAX_OFFSET ? value : null;

function resolveEvidenceName(root, candidate, entries) {
  if (typeof candidate !== 'string' || !candidate || candidate.length > 1024 || candidate.includes('\\') && candidate.includes('/') ||
      candidate.split(/[\\/]/).some(part => part === '.' || part === '..') || /^[\\/]{2}/.test(candidate)) return null;
  const windowsAbsolute = /^[a-z]:[\\/]/i.test(candidate);
  const semantics = windowsAbsolute ? path.win32 : path.posix;
  let relative = candidate;
  if (windowsAbsolute || path.posix.isAbsolute(candidate)) {
    if (typeof root !== 'string' || !root || root.length > 1024 || root.split(/[\\/]/).some(part => part === '.' || part === '..') ||
        (windowsAbsolute ? !/^[a-z]:[\\/]/i.test(root) : !path.posix.isAbsolute(root) || /^[\\/]{2}/.test(root))) return null;
    relative = semantics.relative(root, candidate);
  }
  try {
    const name = ROOT + relative.replaceAll('\\', '/');
    assetPath(name);
    return entries.has(name) ? name : null;
  } catch { return null; }
}

function collect() {
  const events = [];
  let partial = false, sequence = 0, firstAnomaly = null;
  return {
    limited() { partial = true; },
    add(value) {
      const row = { id: `event-${sequence++}`, ...value };
      if (row.anomaly && row.offsetMs !== null && (!firstAnomaly || row.offsetMs < firstAnomaly.offsetMs)) firstAnomaly = row;
      if (events.length >= MAX_INPUT_EVENTS) { partial = true; return; }
      events.push(row);
    },
    finish(unaligned = []) {
      if (firstAnomaly && !events.includes(firstAnomaly)) events.push(firstAnomaly);
      events.sort((a, b) => (a.offsetMs ?? Infinity) - (b.offsetMs ?? Infinity));
      const visible = events.length > MAX_EVENTS && firstAnomaly ? events.slice(Math.max(0, events.indexOf(firstAnomaly) - 45)) : events;
      return { events: visible.slice(0, MAX_EVENTS), firstAnomalyId: firstAnomaly?.id ?? null, unaligned,
        partial: partial || events.length > MAX_EVENTS };
    }
  };
}

const unavailable = (entry, limit = LIMIT) => !entry || entry.kind !== 'text' || entry.bytes > limit;
const failed = status => status === 'failed' || status === 'error';
const previewable = entry => ['image', 'text', 'video'].includes(entry?.kind);

function taskReferences(root, artifacts, entries) {
  const files = [...new Set(artifacts.map(value => resolveEvidenceName(root, value, entries)).filter(name => name && previewable(entries.get(name))))];
  return (files.length ? files : [RUN]).map(fileLink);
}

function taskDevice(result, run, sink, entries, elapsed) {
  const deviceId = text(run.originalDeviceId || run.deviceId, 240);
  const seen = new Set();
  function addStep(step, round = null) {
    if (!step || typeof step !== 'object' || !['running', 'success', 'failed', 'error', 'cancelled', 'skipped'].includes(step.status)) return;
    const key = JSON.stringify([round, text(step.id, 240), Number.isInteger(step.index) ? step.index : null]);
    if ((step.id || Number.isInteger(step.index)) && seen.has(key)) return;
    seen.add(key);
    const source = step.type === 'rs232Query' ? 'serial' : step.type === 'ipControlQuery' ? 'ip-control' : step.type === 'perfSnapshot' ? 'performance' : step.type === 'waitLog' ? 'logs' : 'task';
    const ended = elapsed(step.endedAt);
    sink.add({ kind: 'step', source, status: step.status, anomaly: failed(step.status), offsetMs: ended ?? (failed(step.status) ? null : elapsed(step.startedAt)),
      timing: 'host', round, deviceId, label: text(step.label, 160), detail: text(step.error || step.output),
      references: taskReferences(result.artifactDir, [step.artifact, step.screenshotArtifact], entries) });
  }
  // The flat run copy can retain steps older than the displayed round summaries, and vice versa.
  for (const step of array(run.steps)) addStep(step, Number.isSafeInteger(step?.roundIndex) ? step.roundIndex : null);
  for (const round of array(run.stressRounds)) {
    if (!round || !Number.isSafeInteger(round.index) || round.index < 1) continue;
    for (const step of array(round.steps)) addStep(step, round.index);
    for (const warning of array(round.warnings)) {
      if (!warning || !warning.label) continue;
      const source = warning.type === 'deviceRebind' ? 'connection' : ['crash', 'anr', 'collection'].includes(warning.type) ? 'logs' : 'performance';
      sink.add({ kind: 'warning', source, anomaly: warning.fail === true, offsetMs: elapsed(round.endedAt), timing: 'approximate',
        round: round.index, deviceId, label: text(warning.label, 160), detail: text(warning.detail), references: [fileLink(RUN)] });
    }
  }
}

async function taskTimeline({ entries, readText }) {
  const sink = collect();
  try {
    if (unavailable(entries.get(RUN))) throw new Error();
    const result = JSON.parse(await readText(RUN, LIMIT));
    if (result?.schemaVersion !== 1 || !Array.isArray(result.deviceRuns)) throw new Error();
    const start = time(result.startedAt);
    const elapsed = stamp => offset(time(stamp) - start);
    for (const run of result.deviceRuns) if (run && typeof run === 'object') taskDevice(result, run, sink, entries, elapsed);
    if (failed(result.status) && text(result.error)) sink.add({ kind: 'warning', source: 'task', anomaly: true, offsetMs: elapsed(result.endedAt),
      timing: 'host', label: text(result.scriptName, 160), detail: text(result.error), references: [fileLink(RUN)] });
  } catch { sink.limited(); }
  return sink.finish();
}

function scanLines(contents, visit) {
  let start = 0, line = 0;
  while (start < contents.length) {
    const end = contents.indexOf('\n', start);
    if (visit(contents.slice(start, end === -1 ? contents.length : end).replace(/\r$/, ''), ++line) === false || end === -1) break;
    start = end + 1;
  }
}

function parseRecords(contents, visit, invalid) {
  scanLines(contents, (line, index) => {
    if (index > MAX_INPUT_EVENTS) { invalid(); return false; }
    if (!line.trim()) return;
    let row;
    try { row = JSON.parse(line); } catch { invalid(); return; }
    if (!row || typeof row !== 'object' || Array.isArray(row)) { invalid(); return; }
    visit(row, index);
  });
}

const metric = value => Number.isFinite(value) && value >= 0 && value <= 10000 ? Math.round(value * 10) / 10 : null;

function reproductionRecord(source, name, row, line, sink, aligned, deviceId) {
  const hostTimed = source === 'performance' ? row.sourceTime === 'host-sample' : row.sourceTime === 'host-receipt';
  const offsetMs = aligned && hostTimed ? offset(row.offsetMs) : null;
  const fields = { source, offsetMs, timing: offsetMs === null ? 'unknown' : source === 'performance' ? 'host' : 'approximate',
    deviceId, references: [{ name, line }] };
  if (source === 'serial') {
    if (typeof row.text !== 'string') { sink.limited(); return; }
    parseRecords(row.text, record => {
      if (!['TX', 'RX'].includes(record.direction)) { sink.limited(); return; }
      sink.add({ ...fields, kind: record.direction.toLowerCase(), detail: text(record.text), anomaly: false });
    }, sink.limited);
  } else if (source === 'logs') {
    if (typeof row.text !== 'string') { sink.limited(); return; }
    sink.add({ ...fields, kind: 'log', detail: text(row.text), anomaly: Boolean(automaticLogKind(row.text.slice(0, 8192), isHarmonyDevice(deviceId))) });
  } else if (row.snapshot && typeof row.snapshot === 'object') {
    const snap = row.snapshot;
    sink.add({ ...fields, kind: 'sample', anomaly: false, metrics: { cpu: metric(snap.cpu?.usage), memory: metric(snap.memory?.usage),
      fps: metric(measuredFps(snap.fps?.foreground) ?? measuredFps(snap.fps?.surfaceFlinger)) } });
  } else sink.limited();
}

async function reproductionTimeline({ entries, info, readText, videoName }) {
  const sink = collect();
  if (!info) { sink.limited(); return sink.finish(); }
  const deviceId = text(info.deviceId, 240);
  const aligned = info.clockBasis === 'host-monotonic';
  for (const marker of info.markers) {
    const seekMs = offset(marker.videoOffsetMs);
    sink.add({ kind: 'marker', source: 'marker', offsetMs: aligned ? offset(marker.offsetMs) : null, timing: aligned ? 'host' : 'unknown',
      anomaly: info.automatic === true, deviceId, detail: text(marker.note, 240), references: videoName && seekMs !== null ? [{ name: videoName, seekMs }] : [] });
  }
  const sources = [['serial-rs232.jsonl', 'serial'], ['serial-terminal.jsonl', 'serial'],
    ['device-timeline.jsonl', 'logs'], ['performance.jsonl', 'performance']];
  const captured = new Map(info.files.map(item => [item.name, item]));
  for (const [filename, source] of sources) {
    if (!captured.has(filename)) continue;
    const name = ROOT + filename;
    if (captured.get(filename).truncated) sink.limited();
    try {
      if (unavailable(entries.get(name))) throw new Error();
      parseRecords(await readText(name, LIMIT), (row, line) => reproductionRecord(source, name, row, line, sink, aligned, deviceId), sink.limited);
    } catch { sink.limited(); }
  }
  const unaligned = entries.has(`${ROOT}device.log`) ? [`${ROOT}device.log`] : [];
  if (info.status === 'partial' || info.status === 'interrupted' || array(info.warnings).length) sink.limited();
  return sink.finish(unaligned);
}

async function createEvidenceTimeline(options) {
  if (options.type === 'task') return taskTimeline(options);
  if (options.type === 'reproduction') return reproductionTimeline(options);
  return null;
}

// Sparse offsets keep the index bounded even for a file consisting only of newlines.
const STRIDE = 128;
function indexContextLines(contents) {
  const offsets = [0];
  let next = 0, line = 0;
  while ((next = contents.indexOf('\n', next)) !== -1) {
    next++;
    if (++line % STRIDE === 0) offsets.push(next);
  }
  return Uint32Array.from(offsets);
}

function readContextLines(contents, target, offsets) {
  const startLine = Math.max(1, target - 2), selected = [];
  const block = offsets ? Math.floor((startLine - 1) / STRIDE) : 0;
  let start = offsets ? offsets[block] : 0, number = block * STRIDE + 1, present = false;
  while (start < contents.length && number <= target + 2) {
    const end = contents.indexOf('\n', start);
    const stop = end === -1 ? contents.length : end;
    if (number >= startLine) {
      const length = stop - start - Number(contents[stop - 1] === '\r');
      selected.push(contents.slice(start, start + Math.min(4096, Math.max(0, length))) + (length > 4096 ? '…' : ''));
    }
    if (number === target) present = true;
    if (end === -1) break;
    start = end + 1; number++;
  }
  return present ? { startLine, text: selected.join('\n') } : null;
}

module.exports = { createEvidenceTimeline, resolveEvidenceName, readContextLines, indexContextLines, TIMELINE_READ_LIMIT: LIMIT };
