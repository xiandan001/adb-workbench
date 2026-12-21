'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { constants } = require('node:buffer');
const { tr } = require('./localization.cjs');

const FORMAT = 'per-run-v1';
const INDEX = 'task-center-history.json';
const DETAIL_DIR = 'task-center-details';
const COLD_LIMIT = 64 * 1024 * 1024;
const MAX_RECORDS = 100;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const invalid = () => new Error(tr('运行记录无效。'));

// The index never contains a path supplied by a task, an imported backup or an Agent.
function readJson(file, maximum, expectedDigest) {
  const first = fs.lstatSync(file, { bigint: true });
  const same = stat => stat.isFile() && stat.nlink === 1n && stat.dev === first.dev && stat.ino === first.ino &&
    stat.size === first.size && stat.mtimeNs === first.mtimeNs && stat.ctimeNs === first.ctimeNs;
  if (!same(first) || first.size > BigInt(maximum)) throw invalid();
  const fd = fs.openSync(file, 'r');
  try {
    if (!same(fs.fstatSync(fd, { bigint: true }))) throw invalid();
    const bytes = Buffer.allocUnsafe(Number(first.size));
    for (let offset = 0; offset < bytes.length;) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!n) throw invalid();
      offset += n;
    }
    if (!same(fs.fstatSync(fd, { bigint: true })) || !same(fs.lstatSync(file, { bigint: true })) ||
        expectedDigest && digest(bytes) !== expectedDigest) throw invalid();
    return JSON.parse(bytes.toString('utf8'));
  } finally { fs.closeSync(fd); }
}

function detailPath(root, hash, create = false) {
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw invalid();
  const dir = path.join(root, DETAIL_DIR);
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory() || path.relative(dir, fs.realpathSync(dir))) throw invalid();
  return path.join(dir, hash + '.json');
}

function summary(row) {
  const fields = ['id', 'scriptId', 'scriptName', 'scriptHash', 'inputHash', 'parentTaskId', 'targetPlatform', 'comparisonVersion',
    'mode', 'status', 'createdAt', 'startedAt', 'endedAt', 'error', 'completedSteps', 'failedSteps', 'unverifiedSteps', 'cancelledSteps', 'totalSteps', 'interrupted',
    'comparisonContext','stressPolicyHash',
    'artifactDir', 'artifactBaseDir', 'runResultPath', 'stressReportPath', 'stressResultPath'];
  const item = Object.fromEntries(fields.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]));
  if (row.simulated===true || row.source==='simulated' || row.protocolReview?.transactions?.some?.(item=>item.simulated===true)) item.simulated=true;
  item.historySummary = true;
  if (row.mode==='replay') item.replayComplete=row.historySummary ? row.replayComplete===true : Boolean(row.scriptSteps?.length && row.deviceRuns?.length &&
    row.deviceRuns.every(run=>run.steps?.length===row.scriptSteps.length && run.steps.every((step,i)=>
      step.id===row.scriptSteps[i].id && ['success','failed'].includes(step.status))));
  item.deviceRuns = (row.deviceRuns || []).map(({ deviceId, originalDeviceId, comparisonIdentity, status, startedAt, endedAt,
    completedRounds, failedRounds, unverifiedRounds, cancelledRounds,firmwareBuild }) => ({ deviceId, originalDeviceId, comparisonIdentity, status, startedAt, endedAt,
    ...(firmwareBuild && {firmwareBuild}),
    completedRounds, failedRounds, unverifiedRounds, cancelledRounds }));
  if (row.scriptSteps) item.scriptSteps = row.scriptSteps.map(({ id, type }) => ({ id, type }));
  if (row.analysisOrigin) {
    const { caseId, turnId, casebookId, historyId, findingIndex } = row.analysisOrigin;
    item.analysisOrigin = { caseId, turnId, casebookId, historyId, findingIndex };
  }
  if (row.stressSummary) {
    const { scope, passed, totalRounds, plannedRounds, notRunRounds, successRounds, failedRounds, unverifiedRounds, cancelledRounds, successRate } = row.stressSummary;
    item.stressSummary = { scope, passed, totalRounds, plannedRounds, notRunRounds, successRounds, failedRounds, unverifiedRounds, cancelledRounds, successRate };
    if (row.stressSummary.evidence) item.stressSummary.evidence=row.stressSummary.evidence;
    if (row.stressSummary.stoppedEarly) item.stressSummary.stoppedEarly=true;
  }
  return item;
}

function readDetail(root, row, hash, limit) {
  const value = readJson(detailPath(root, hash), limit, hash);
  if (!value || value.id !== row.id) throw invalid();
  return value;
}

// Expansion is restricted to exports from this application's own directory. Imports
// receive the original portable v1 history, never references to local data files.
function portableHistory(root, data, limit) {
  if (data?.layout !== FORMAT) return data;
  if (!Array.isArray(data.history) || data.history.length > MAX_RECORDS) throw invalid();
  let remaining = limit;
  return { version: 1, history: data.history.map((item, i) => {
    const record = readDetail(root, item, data.details?.[i], remaining);
    remaining -= Buffer.byteLength(JSON.stringify(record));
    return record;
  }) };
}

function createTaskHistoryStore(root, atomicJson, onEvict) {
  const index = path.join(root, INDEX);
  const sources = new WeakMap();
  let rows;
  function load(readOnly = false) {
    if (rows) return rows;
    let data;
    try { data = readJson(index, readOnly ? COLD_LIMIT : constants.MAX_STRING_LENGTH); }
    catch (error) {
      if (error.code === 'ENOENT') return readOnly ? undefined : (rows = []);
      throw error;
    }
    if (data?.version !== 1 || !Array.isArray(data.history) || data.layout && data.layout !== FORMAT) throw invalid();
    const split = data.layout === FORMAT;
    if (split && (!Array.isArray(data.details) || data.details.length !== data.history.length ||
        data.details.some(hash => typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)))) throw invalid();
    rows = data.history.slice(0, MAX_RECORDS).map((row, i) => {
      const entry = summary(row);
      sources.set(entry, split ? { hash: data.details[i] } : { legacy: row });
      return entry;
    });
    return rows;
  }
  function detail(row, readOnly = false) {
    if (!row) return undefined;
    const source = sources.get(row);
    if (!source) throw invalid();
    if (source.legacy) return source.legacy;
    return readDetail(root, row, source.hash, readOnly ? COLD_LIMIT : constants.MAX_STRING_LENGTH);
  }
  function saveDetail(record, created) {
    const hash = digest(JSON.stringify(record) + '\n');
    const file = detailPath(root, hash, true);
    if (fs.existsSync(file)) readDetail(root, record, hash, constants.MAX_STRING_LENGTH);
    else { atomicJson(file, record); created?.push(file); }
    return hash;
  }
  // Only a desktop history read may start an upgrade. Keep the legacy file
  // authoritative until all its records are durable, yielding between entries.
  async function migrateLegacy() {
    const initial = rows;
    if (!initial?.some(item => sources.get(item)?.legacy)) return false;
    try {
      const old = fs.lstatSync(index, { bigint: true });
      for (const row of initial) {
        await new Promise(resolve => setImmediate(resolve));
        if (initial !== rows) return false; // A clear or a new commit already won.
        const stat = fs.lstatSync(index, { bigint: true });
        if (stat.dev !== old.dev || stat.ino !== old.ino || stat.mtimeNs !== old.mtimeNs || stat.ctimeNs !== old.ctimeNs) return false;
        const source = sources.get(row);
        if (source.legacy && !source.hash) source.hash = saveDetail(source.legacy);
      }
      write(initial);
      return true;
    } catch { return false; } // Readable legacy records are still the source of truth.
  }
  function write(incoming) {
    const before = load(), next = [], details = [];
    const created = [];
    try {
      fs.mkdirSync(root, { recursive: true });
      for (const row of incoming.slice(0, MAX_RECORDS)) {
        const source = sources.get(row);
        const item = source ? row : summary(row);
        const hash = source?.hash || saveDetail(source?.legacy || row, created);
        next.push(item); details.push(hash);
      }
      atomicJson(index, { version: 1, layout: FORMAT, history: next, details });
    } catch (error) {
      for (const file of created) try { fs.unlinkSync(file); } catch { /* previous index is still authoritative */ }
      throw error;
    }
    for (let i = 0; i < next.length; i++) sources.set(next[i], { hash: details[i] });
    rows = next;
    const keep = new Set(details), ids = new Set(next.map(item => item.id));
    for (const row of before) {
      const hash = sources.get(row)?.hash;
      if (hash && !keep.has(hash)) {
        try { fs.unlinkSync(detailPath(root, hash)); } catch { /* already evicted or replaced */ }
      }
      if (!ids.has(row.id)) try { onEvict?.(row.id); } catch { /* detached evidence is never followed */ }
    }
    return rows;
  }
  return { load, write, detail, migrateLegacy };
}

module.exports = { createTaskHistoryStore, portableHistory };
