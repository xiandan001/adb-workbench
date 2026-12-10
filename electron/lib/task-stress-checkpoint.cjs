const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { tr } = require('./localization.cjs');

const ROOT = 'task-center-recovery';
const JOURNAL = 'stress-rounds.jsonl';
const STATE = 'checkpoint.json';
const OWNER = 'stress-run-id.json';
const ID = /^task-[\d]+-[a-f0-9]{1,32}$/i;
const MAX_FAILURES = 120;
const protocolReview = require('./task-protocol-review.cjs');
const text = (value, n = 256) => String(value || '').slice(0, n);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

function summary(task) {
  const runs = task.deviceRuns || [], successRounds = runs.reduce((n, r) => n + count(r.completedRounds), 0);
  const failedRounds = runs.reduce((n, r) => n + count(r.failedRounds), 0);
  const cancelledRounds = runs.reduce((n, r) => n + count(r.cancelledRounds), 0);
  const totalRounds = successRounds + failedRounds + cancelledRounds;
  const rawRate = totalRounds ? successRounds / totalRounds * 100 : 0;
  const successRate = Math.round(rawRate * 100) / 100;
  const policy = task.script?.acceptance || {}, strict = policy.failurePolicy !== 'min-rate';
  const minimum = Number.isFinite(policy.minSuccessRate) ? policy.minSuccessRate : 100;
  const early = runs.some(run => run.stressStoppedEarly);
  const passed = totalRounds > 0 && !task.cancelled && !task.protocolStopReason && !early && !cancelledRounds && rawRate >= minimum && (!strict || failedRounds === 0);
  const reason = task.protocolStopReason || (task.cancelled || cancelledRounds ? tr('已取消') : !totalRounds ? tr('未完成任何压测轮次') : early ? tr('未达到计划轮数，测试已提前停止。') :
    rawRate < minimum ? tr('成功率 {0}% 低于 {1}%', { 0: successRate, 1: minimum }) : strict && failedRounds ? tr('存在 {0} 个失败轮次', { 0: failedRounds }) : '');
  return { scope: 'all-rounds', passed, reason, totalRounds, successRounds, failedRounds, cancelledRounds, successRate, failures: task.stressFailures || [] };
}

function directory(root, id, create = false) {
  if (!root || !ID.test(id)) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
  root = path.resolve(root);
  if (create) fs.mkdirSync(root, { recursive: true });
  if (fs.realpathSync(root) !== root) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
  const dir = path.join(root, id);
  if (create && !fs.existsSync(dir)) fs.mkdirSync(dir);
  if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync(dir) !== dir) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
  return dir;
}

function atomicJson(file, value) {
  const temp = `${file}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
    fs.renameSync(temp, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

// The checkpoint contains no runnable script, permission, output path, or device command.
function save(root, task) {
  if (!root) return;
  const dir = directory(root, task.id, true);
  if (task.stressDirectoryNonce === undefined) {
    task.stressDirectoryNonce = '';
    try {
      const work = eligibleArtifactDir(task, task.id, [task.artifactBaseDir]);
      if (work && work === task.artifactWorkDir) {
        const nonce = randomUUID();
        fs.writeFileSync(path.join(work, OWNER), JSON.stringify({ id: task.id, nonce }), { flag: 'wx', mode: 0o600 });
        task.stressDirectoryNonce = nonce;
      }
    } catch { /* Keep checkpoint-only recovery if this optional ownership marker cannot be created. */ }
  }
  atomicJson(path.join(dir, STATE), { version: 1, id: task.id, scriptName: text(task.scriptName),
    artifactBaseDir: task.artifactBaseDir, directoryNonce: task.stressDirectoryNonce,
    protocolReview: task.protocolReview || protocolReview.plan(task.script,task.deviceRuns.length),
    createdAt: task.createdAt, startedAt: task.startedAt, updatedAt: new Date().toISOString(),
    completedSteps: count(task.committedStressSteps), failedSteps: count(task.committedStressFailedSteps), offset: count(task.stressJournalOffset),
    devices: task.deviceRuns.map(run => ({ id: text(run.originalDeviceId || run.deviceId, 300), completed: count(run.completedRounds),
      failed: count(run.failedRounds), cancelled: count(run.cancelledRounds) })), failures: task.stressFailures || [] });
}

function recordRound(root, task, run, round) {
  const targetIndex = task.deviceRuns.indexOf(run);
  if (round.status === 'cancelled') run.cancelledRounds = count(run.cancelledRounds) + 1;
  const failures = task.stressFailures ||= [];
  for (const step of round.steps) if (step.status === 'failed' && failures.length < MAX_FAILURES) {
    failures.push({ deviceId: text(run.deviceId, 300), targetIndex, round: round.index, stepId:step.id, step: text(step.label), error: text(step.error, 512) });
  }
  for (const warning of round.warnings) if (warning.fail && failures.length < MAX_FAILURES) {
    failures.push({ deviceId: text(run.deviceId, 300), round: round.index, step: text(warning.label), error: text(warning.detail || warning.type, 512) });
  }
  if (!root) return;
  task.committedStressSteps = count(task.committedStressSteps) + round.steps.filter(step => step.status === 'success').length;
  task.committedStressFailedSteps = count(task.committedStressFailedSteps) + round.steps.filter(step => step.status === 'failed').length;
  const dir = directory(root, task.id), file = path.join(dir, JOURNAL);
  if (fs.existsSync(file) && (!fs.lstatSync(file).isFile() || fs.statSync(file).nlink !== 1)) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
  const fd = fs.openSync(file, 'a', 0o600);
  try {
    const bytes = Buffer.from(JSON.stringify({ deviceId: run.deviceId, originalDeviceId: run.originalDeviceId || run.deviceId, index: round.index, startedAt: round.startedAt,
      endedAt: round.endedAt, status: round.status,
      ...(task.protocolReview && { transactions:task.protocolReview.transactions.filter(t=>t.targetIndex === targetIndex && t.round === round.index), transactionTruncation:task.protocolReview.truncated }),
      steps: round.steps.map(s => ({ id: s.id, status: s.status, label: text(s.label),
        ...(s.error && { error: text(s.error, 512) }), ...(s.rs232Outcome && { rs232Outcome: s.rs232Outcome }),
        ...(Array.isArray(s.rs232Cases) && { rs232Cases: s.rs232Cases.slice(0, 50).map(c => ({ index: c.index, format: c.format,
          actionStatus: c.actionStatus, readStatus: c.readStatus, status: c.status, expected: text(c.expected, 744), actual: c.actual == null ? null : text(c.actual, 744) })) }) })),
      warnings: round.warnings.map(w => ({ type: w.type, fail: w.fail, label: text(w.label) })) }) + '\n');
    fs.writeFileSync(fd, bytes); fs.fsyncSync(fd);
    task.stressJournalOffset = count(task.stressJournalOffset) + bytes.length;
  } finally { fs.closeSync(fd); }
  save(root, task);
}

function copyJournal(root, task, outputDir) {
  if (!root) return;
  const source = path.join(directory(root, task.id), JOURNAL);
  if (fs.existsSync(source) && fs.lstatSync(source).isFile()) fs.copyFileSync(source, path.join(outputDir, JOURNAL), fs.constants.COPYFILE_EXCL);
}

// One worker synchronously appends, fsyncs, then atomically replaces STATE. If killed in
// between, at most one new complete line needs replay. A partial last line has no verdict.
function reconcileTail(dir, raw) {
  const file = path.join(dir, JOURNAL), offset = count(raw.offset);
  if (!fs.existsSync(file)) return;
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
  const length = stat.size - offset;
  if (length < 0 || length > 2 * 1024 * 1024) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
  if (!length) return;
  const bytes = Buffer.alloc(length), fd = fs.openSync(file, 'r');
  try { if (fs.readSync(fd, bytes, 0, length, offset) !== length) throw new Error(tr('无法校验压测留存文件，已停止处理。')); } finally { fs.closeSync(fd); }
  const newline = bytes.indexOf(10);
  if (newline < 0) return;
  const row = JSON.parse(bytes.subarray(0, newline).toString('utf8'));
  const device = raw.devices.find(d => d.id === (row.originalDeviceId || row.deviceId));
  const key = { success: 'completed', failed: 'failed', cancelled: 'cancelled' }[row.status];
  if (!key || !device || row.index !== device.completed + device.failed + device.cancelled + 1 || !Array.isArray(row.steps) || !Array.isArray(row.warnings)) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
  device[key]++;
  const targetIndex = raw.devices.indexOf(device);
  if (raw.protocolReview?.version === 1 && Array.isArray(raw.protocolReview.transactions)) {
    for (const item of (Array.isArray(row.transactions) ? row.transactions : []).slice(0,128)) {
      const tx = protocolReview.copyTransaction(item);
      if (tx?.targetIndex === targetIndex && tx.round === row.index) protocolReview.append(raw.protocolReview,tx);
    }
    if (row.transactionTruncation) raw.protocolReview.truncated = true;
  }
  raw.updatedAt = row.endedAt;
  raw.completedSteps = count(raw.completedSteps) + row.steps.filter(s => s.status === 'success').length;
  raw.failedSteps = count(raw.failedSteps) + row.steps.filter(s => s.status === 'failed').length;
  raw.failures = Array.isArray(raw.failures) ? raw.failures : [];
  for (const step of row.steps) if (step.status === 'failed' && raw.failures.length < MAX_FAILURES) raw.failures.push({ deviceId: device.id, targetIndex, round: row.index, stepId:step.id, step: step.label, error: step.error });
  for (const w of row.warnings) if (w.fail && raw.failures.length < MAX_FAILURES) raw.failures.push({ deviceId: device.id, round: row.index, step: w.label, error: w.type });
}

function eligibleArtifactDir(raw, id, allowedBases) {
  // Never accept a path from an imported run or a checkpoint by itself. Only an
  // already configured root and the fixed worker-owned child name can be used.
  for (const base of allowedBases) {
    if (typeof base !== 'string' || !base || path.resolve(base) !== raw.artifactBaseDir) continue;
    const trusted = path.resolve(base), dir = path.join(trusted, `_running-${id}`);
    if (fs.existsSync(dir) && fs.realpathSync(trusted) === trusted && fs.lstatSync(dir).isDirectory() && fs.realpathSync(dir) === dir) return dir;
  }
  return null;
}

function restoreArtifactDir(checkpoint, raw, id, allowedBases) {
  if (!/^[a-f0-9-]{36}$/i.test(raw.directoryNonce || '') || fs.existsSync(path.join(checkpoint, 'run-result.json'))) return checkpoint;
  try {
    const dir = eligibleArtifactDir(raw, id, allowedBases);
    if (!dir) return checkpoint;
    const marker = path.join(dir, OWNER), markerStat = fs.lstatSync(marker);
    if (!markerStat.isFile() || markerStat.nlink !== 1 || markerStat.size > 200) return checkpoint;
    const identity = JSON.parse(fs.readFileSync(marker, 'utf8'));
    if (identity.id !== id || identity.nonce !== raw.directoryNonce) return checkpoint;
    const manifest = path.join(dir, 'run-result.json');
    const target = path.join(dir, JOURNAL), source = path.join(checkpoint, JOURNAL);
    if (fs.existsSync(manifest)) {
      const stat = fs.lstatSync(manifest);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024) return checkpoint;
      const old = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      if (old.id !== id || old.interrupted !== true || old.artifactDir !== dir) return checkpoint;
      if (!fs.existsSync(source) || fs.lstatSync(target).isFile() && fs.lstatSync(target).nlink === 1) return dir;
      return checkpoint;
    }
    if (fs.existsSync(target)) return checkpoint;
    if (fs.existsSync(source)) fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    return dir;
  } catch { return checkpoint; } // A detached drive must not hide the committed results.
}

function recovered(root, id, allowedBases) {
  const dir = directory(root, id), file = path.join(dir, STATE), stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) return null;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (raw.version !== 1 || raw.id !== id || !Array.isArray(raw.devices) || !raw.devices.length || raw.devices.length > 32 ||
    !raw.devices.every(d => typeof d?.id === 'string' && d.id && ['completed', 'failed', 'cancelled'].every(k => d[k] === count(d[k])))) return null;
  raw.protocolReview = protocolReview.savedReview(raw.protocolReview, raw.devices.length);
  reconcileTail(dir, raw);
  const error = tr('压测已中断，仅保留已记录结果；未自动重发命令。');
  const deviceRuns = raw.devices.map(d => ({ deviceId: text(d.id, 300), status: 'cancelled', completedRounds: d.completed,
    failedRounds: d.failed, cancelledRounds: d.cancelled, steps: [], stressRounds: [] }));
  const failures = Array.isArray(raw.failures) ? raw.failures.slice(0, MAX_FAILURES).filter(x => x && typeof x === 'object').map(f => ({
    deviceId: text(f.deviceId, 300), round: count(f.round), step: text(f.step), error: text(f.error, 512),
    ...(typeof f.stepId === 'string' && {stepId:text(f.stepId)}), ...(Number.isSafeInteger(f.targetIndex) && {targetIndex:f.targetIndex}) })) : [];
  const output = restoreArtifactDir(dir, raw, id, allowedBases);
  const record = { id, scriptName: text(raw.scriptName), mode: 'stress', status: 'cancelled', interrupted: true, error,
    ...(raw.protocolReview?.version === 1 && {protocolReview:raw.protocolReview}),
    createdAt: text(raw.createdAt, 40), startedAt: text(raw.startedAt, 40), endedAt: text(raw.updatedAt, 40),
    completedSteps: count(raw.completedSteps), failedSteps: count(raw.failedSteps), deviceRuns, logs: [], artifactDir: output,
    runResultPath: path.join(output, 'run-result.json'), stressSummary: { ...summary({ deviceRuns, cancelled: true, stressFailures: failures }), reason: error } };
  try { atomicJson(record.runResultPath, { schemaVersion: 1, ...record }); }
  catch (e) {
    if (output === dir) throw e;
    record.artifactDir = dir; record.runResultPath = path.join(dir, 'run-result.json');
    atomicJson(record.runResultPath, { schemaVersion: 1, ...record });
  }
  return record;
}

function recover(root, exclude = new Set(), onlyId, allowedBases = []) {
  if (!fs.existsSync(root) || fs.realpathSync(root) !== path.resolve(root)) return [];
  const records = [];
  for (const id of onlyId ? [onlyId] : fs.readdirSync(root)) {
    if (!ID.test(id) || exclude.has(id)) continue;
    try { const value = recovered(root, id, allowedBases); if (value) records.push(value); } catch { /* Never guess from corrupt/incomplete checkpoints. */ }
  }
  return records.sort((a, b) => b.endedAt.localeCompare(a.endedAt));
}

function acknowledge(root, id, retain) {
  if (!root || !ID.test(id) || !fs.existsSync(path.join(root, id))) return;
  const dir = directory(root, id);
  for (const name of retain ? [STATE] : [STATE, JOURNAL]) {
    try { fs.unlinkSync(path.join(dir, name)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  if (!retain) { try { fs.rmdirSync(dir); } catch (e) { if (e.code !== 'ENOTEMPTY') throw e; } }
}

module.exports = { ROOT, JOURNAL, save, recordRound, recover, acknowledge, copyJournal, summary, atomicJson };
