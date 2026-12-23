const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { tr } = require('./localization.cjs');

const ROOT = 'task-center-recovery';
const { JOURNAL, INDEX, MAX_LINE, parseMeta, appendIndex, flushIndex, ensurePrefix, openIndex } = require('./task-round-index.cjs');
const checkpointAt = new WeakMap();
const MAX_PENDING = 32, MAX_PENDING_BYTES = 1024 * 1024;
const STATE = 'checkpoint.json';
const OWNER = 'stress-run-id.json';
const ID = /^task-[\d]+-[a-f0-9]{1,32}$/i;
const MAX_FAILURES = 120;
const protocolReview = require('./task-protocol-review.cjs');
const text = (value, n = 256) => String(value || '').slice(0, n);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

function addFailureGroup(task, targetIndex, round, step, reason) {
  const groups = task.failureGroups ||= [];
  const stepId = text(step.id), label = text(step.label), error = text(reason,512);
  const existing = groups.find(g => g.targetIndex === targetIndex && g.stepId === stepId && g.step === label && g.error === error);
  if (existing) { existing.count++; existing.lastRound = round; }
  else if (groups.length < 32) groups.push({ targetIndex, stepId, step:label, error, count:1, round, lastRound:round });
  else task.ungroupedFailures = count(task.ungroupedFailures) + 1;
}

const { newEvidence, observeRound } = require('./comparable-baseline.mjs');
const evidence = new WeakMap();
const {stepOutcome,roundOutcome,countUnsuccessfulStep}=require('./rs232-task-outcomes.mjs');

function summary(task) {
  const runs = task.deviceRuns || [], successRounds = runs.reduce((n, r) => n + count(r.completedRounds), 0);
  const failedRounds = runs.reduce((n, r) => n + count(r.failedRounds), 0);
  const cancelledRounds = runs.reduce((n, r) => n + count(r.cancelledRounds), 0);
  const unverifiedRounds=runs.reduce((n,r)=>n+count(r.unverifiedRounds),0);
  const totalRounds = successRounds + failedRounds + cancelledRounds + unverifiedRounds;
  const plannedRounds=count(task.script?.loop?.count)*runs.length || count(task.plannedRounds);
  const notRunRounds=Math.max(0,plannedRounds-totalRounds);
  const rawRate = totalRounds ? successRounds / totalRounds * 100 : 0;
  const successRate = Math.round(rawRate * 100) / 100;
  const policy = task.script?.acceptance || {}, strict = policy.failurePolicy !== 'min-rate';
  const minimum = Number.isFinite(policy.minSuccessRate) ? policy.minSuccessRate : 100;
  const early = runs.some(run => run.stressStoppedEarly);
  const passed = totalRounds > 0 && !task.cancelled && !task.protocolStopReason && !early && !cancelledRounds && !unverifiedRounds && !task.unverifiedSteps && rawRate >= minimum && (!strict || failedRounds === 0);
  const reason = task.protocolStopReason || (task.cancelled || cancelledRounds ? tr('已取消') : !totalRounds ? tr('未完成任何压测轮次') : early ? tr('未达到计划轮数，测试已提前停止。') :
    unverifiedRounds || task.unverifiedSteps ? tr('未验证') : rawRate < minimum ? tr('成功率 {0}% 低于 {1}%', { 0: successRate, 1: minimum }) : strict && failedRounds ? tr('存在 {0} 个失败轮次', { 0: failedRounds }) : '');
  return { scope: 'all-rounds', passed, reason, totalRounds, plannedRounds, notRunRounds, unverifiedRounds, successRounds, failedRounds, cancelledRounds, successRate, failures: task.stressFailures || [],
    ...(evidence.has(task) && {evidence:evidence.get(task)}), ...(early && {stoppedEarly:true}),
    ...(task.failureGroups?.length && { failureGroups:task.failureGroups, ungroupedFailures:count(task.ungroupedFailures) }) };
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
  const review = task.protocolReview || protocolReview.plan(task.script,task.deviceRuns.length);
  // The journal is already durable at this point. Keep a small fallback preview, not a second
  // full transaction window rewritten on every round. The completed record still gets the full preview.
  const preview = review.journal && review.transactions.length > 4
    ? { ...review, transactions:review.transactions.slice(0,4), truncated:true } : review;
  if (review.journal) flushIndex(dir);
  atomicJson(path.join(dir, STATE), { version: 1, id: task.id, scriptName: text(task.scriptName),
    artifactBaseDir: task.artifactBaseDir, directoryNonce: task.stressDirectoryNonce,
    protocolReview: preview,
    failureGroups:task.failureGroups, ungroupedFailures:count(task.ungroupedFailures),
    createdAt: task.createdAt, startedAt: task.startedAt, updatedAt: new Date().toISOString(),
    unverifiedSteps:count(task.committedUnverified),cancelledSteps:count(task.committedCancelled),plannedRounds:count(task.script?.loop?.count)*task.deviceRuns.length,
    completedSteps: count(task.committedStressSteps), failedSteps: count(task.committedStressFailedSteps), offset: count(task.stressJournalOffset),
    devices: task.deviceRuns.map(run => ({ id: text(run.originalDeviceId || run.deviceId, 300), completed: count(run.completedRounds),
      failed: count(run.failedRounds), unverified:count(run.unverifiedRounds), cancelled: count(run.cancelledRounds) })), failures: task.stressFailures || [] });
  checkpointAt.set(task,{ time:Date.now(), offset:count(task.stressJournalOffset), round:review.journal?.rows || 0 });
}

// The loop runner counts all executions while round.steps is only a preview.
// Performance sampling appended by the enclosing stress runner is separate.
function roundTotals(round, scriptLength) {
  const totals = { completedSteps:0, failedSteps:0, unverifiedSteps:0, cancelledSteps:0 };
  const aggregate = round.loopCounters;
  if (aggregate) for (const name of Object.keys(totals)) totals[name] = count(aggregate[name]);
  for (const step of round.steps) {
    if (aggregate && (step.index !== scriptLength || step.id !== 'perf-' + round.index)) continue;
    if (step.status === 'success') totals.completedSteps++;
    else if (['failed','cancelled'].includes(step.status)) countUnsuccessfulStep(totals,step);
  }
  return totals;
}

function recordRound(root, task, run, round) {
  const targetIndex = task.deviceRuns.indexOf(run);
  if (round.status === 'cancelled') run.cancelledRounds = count(run.cancelledRounds) + 1;
  const failures = task.stressFailures ||= [];
  for (const step of round.steps) if (stepOutcome(step) === 'failed') addFailureGroup(task,targetIndex,round.index,step,step.error);
  for (const warning of round.warnings) if (warning.fail) addFailureGroup(task,targetIndex,round.index,warning,warning.detail || warning.type);
  const transactions = protocolReview.takeRound(round.steps,run,round);
  for (const step of round.steps) if (stepOutcome(step) === 'failed' && failures.length < MAX_FAILURES) {
    failures.push({ deviceId: text(run.deviceId, 300), targetIndex, round: round.index, stepId:step.id,
      ...protocolReview.loopIdentity(step), step: text(step.label), error: text(step.error, 512) });
  }
  for (const warning of round.warnings) if (warning.fail && failures.length < MAX_FAILURES) {
    failures.push({ deviceId: text(run.deviceId, 300), round: round.index, step: text(warning.label), error: text(warning.detail || warning.type, 512) });
  }
  if (!root) return;
  const totals = roundTotals(round,task.script?.steps?.length);
  task.committedStressSteps = count(task.committedStressSteps) + totals.completedSteps;
  task.committedStressFailedSteps = count(task.committedStressFailedSteps) + totals.failedSteps;
  task.committedUnverified = count(task.committedUnverified) + totals.unverifiedSteps;
  task.committedCancelled = count(task.committedCancelled) + totals.cancelledSteps;
  const dir = directory(root, task.id), file = path.join(dir, JOURNAL);
  if (fs.existsSync(file) && (!fs.lstatSync(file).isFile() || fs.statSync(file).nlink !== 1)) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
  const indexed = task.deviceRuns.length === 1 && (transactions.length || task.protocolReview?.journal ||
    task.script?.steps?.some(step => step.type === 'rs232Query' || step.type === 'ipControlQuery'));
  const fd = fs.openSync(file, 'a', 0o600);
  let row;
  try {
    row = { deviceId: run.deviceId, originalDeviceId: run.originalDeviceId || run.deviceId, targetIndex, index: round.index, startedAt: round.startedAt,
      endedAt: round.endedAt, status: round.status,
      ...(round.loopCounters && { stepTotals:totals,
        preview:Object.values(totals).reduce((sum,n)=>sum+n,0)>round.steps.filter(s=>s.status!=='skipped').length }),
      ...(indexed && { transactions, indexed:true, transactionTruncation:!!round.transactionTruncation || transactions.some(t=>t.truncated) }),
      steps: round.steps.map(s => ({ id: s.id, status: s.status, label: text(s.label), index:s.index, type:s.type,
        ...protocolReview.loopIdentity(s),
        startedAt:s.startedAt, endedAt:s.endedAt,
        ...(s.error && { error: text(s.error, 512) }), ...(s.rs232Outcome && { rs232Outcome: s.rs232Outcome }),
        ...(Array.isArray(s.rs232Cases) && { rs232Cases: s.rs232Cases.slice(0, 50).map(c => ({ index: c.index, format: c.format,
          actionStatus: c.actionStatus, readStatus: c.readStatus, status: c.status, expected: text(c.expected, 744), actual: c.actual == null ? null : text(c.actual, 744) })) }) })),
      warnings: round.warnings.map(w => ({ type: w.type, fail: w.fail, label: text(w.label), detail:text(w.detail,512) })) };
    const bytes = Buffer.from(JSON.stringify(row) + '\n');
    if (bytes.length > MAX_LINE) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
    fs.writeFileSync(fd, bytes); fs.fsyncSync(fd);
    if (!evidence.has(task)) evidence.set(task,newEvidence());
    observeRound(evidence.get(task),row,task.script?.steps);
    if (indexed) {
      const review = task.protocolReview ||= protocolReview.plan(task.script,1);
      review.journal = appendIndex(dir,review.journal,row,bytes,count(task.stressJournalOffset));
    }
    task.stressJournalOffset = count(task.stressJournalOffset) + bytes.length;
  } finally { fs.closeSync(fd); }
  const last = checkpointAt.get(task);
  if (!indexed || !last?.round || task.cancelled || round.index - last.round >= MAX_PENDING ||
      task.stressJournalOffset - last.offset >= MAX_PENDING_BYTES || Date.now() - last.time >= 1000) save(root, task);
  return row;
}

function copyJournal(root, task, outputDir) {
  if (!root) return;
  if (task.protocolReview?.journal && checkpointAt.get(task)?.offset !== task.stressJournalOffset) save(root,task);
  const source = path.join(directory(root, task.id), JOURNAL);
  if (fs.existsSync(source) && fs.lstatSync(source).isFile()) fs.copyFileSync(source, path.join(outputDir, JOURNAL), fs.constants.COPYFILE_EXCL);
}

// The journal is fsynced each round. Replay at most one bounded batch since the last
// index + checkpoint flush. Never promote a partial trailing line to a verdict.
function reconcileTail(dir, raw) {
  const file = path.join(dir, JOURNAL), offset = count(raw.offset);
  if (!fs.existsSync(file)) return;
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
  const length = stat.size - offset;
  if (length < 0 || length > MAX_LINE + MAX_PENDING_BYTES) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
  if (!length) return;
  const bytes = Buffer.alloc(length), fd = fs.openSync(file, 'r');
  try { if (fs.readSync(fd, bytes, 0, length, offset) !== length) throw new Error(tr('无法校验压测留存文件，已停止处理。')); } finally { fs.closeSync(fd); }
  let start=0, rows=0;
  while (start < length) {
    const newline=bytes.indexOf(10,start);
    if (newline < 0) break;
    if (++rows > MAX_PENDING) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
    reconcileRow(dir,raw,bytes.subarray(start,newline+1),offset+start);
    start=newline+1;
  }
  if (rows && raw.protocolReview?.journal) {
    try { flushIndex(dir); } catch { discardIndex(raw); }
  }
}

function discardIndex(raw) {
  raw.indexUnavailable = true;
  delete raw.protocolReview.journal;
  raw.protocolReview.truncated = true;
}

function reconcileRow(dir,raw,bytes,offset) {
  const row = JSON.parse(bytes.toString('utf8'));
  const device = raw.devices.find(d => d.id === (row.originalDeviceId || row.deviceId));
  const key = { success: 'completed', failed: 'failed', cancelled: 'cancelled', unverified:'unverified' }[Array.isArray(row.steps)&&Array.isArray(row.warnings)?roundOutcome(row):''];
  if (!key || !device || row.index !== device.completed + device.failed + device.cancelled + count(device.unverified) + 1 || !Array.isArray(row.steps) || !Array.isArray(row.warnings)) throw new Error(tr('无法校验压测留存文件，已停止处理。'));
  device[key]=count(device[key])+1;
  const targetIndex = raw.devices.indexOf(device);
  if (raw.protocolReview?.version === 1 && Array.isArray(raw.protocolReview.transactions)) {
    for (const item of (Array.isArray(row.transactions) ? row.transactions : []).slice(0,128)) {
      const tx = protocolReview.copyTransaction(item);
      if (tx?.targetIndex === targetIndex && tx.round === row.index) protocolReview.append(raw.protocolReview,tx);
    }
    if (row.transactionTruncation) raw.protocolReview.truncated = true;
    if (row.indexed && targetIndex === 0 && raw.devices.length === 1 && !raw.indexUnavailable) {
      try { raw.protocolReview.journal = appendIndex(dir,raw.protocolReview.journal,row,bytes,offset,true); }
      catch { discardIndex(raw); }
    }
  }
  for (const step of row.steps) if (stepOutcome(step) === 'failed') addFailureGroup(raw,targetIndex,row.index,step,step.error);
  for (const w of row.warnings) if (w.fail) addFailureGroup(raw,targetIndex,row.index,w,w.detail || w.type);
  raw.updatedAt = row.endedAt;
  const totals = row.stepTotals || roundTotals(row);
  for (const name of ['completedSteps','failedSteps','unverifiedSteps','cancelledSteps']) {
    if (totals[name] !== count(totals[name]) || !Number.isSafeInteger(count(raw[name])+totals[name])) {
      throw new Error(tr('无法校验压测留存文件，已停止处理。'));
    }
    raw[name] = count(raw[name]) + totals[name];
  }
  raw.failures = Array.isArray(raw.failures) ? raw.failures : [];
  for (const step of row.steps) if (stepOutcome(step) === 'failed' && raw.failures.length < MAX_FAILURES) raw.failures.push({
    deviceId: device.id, targetIndex, round: row.index, stepId:step.id, ...protocolReview.loopIdentity(step), step: step.label, error: step.error });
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
  const journal = parseMeta(raw.protocolReview?.journal);
  raw.protocolReview = protocolReview.savedReview(raw.protocolReview, raw.devices.length);
  if (journal && raw.protocolReview) {
    try { ensurePrefix(dir,journal); raw.protocolReview.journal = journal; }
    catch { discardIndex(raw); }
  }
  raw.failureGroups = Array.isArray(raw.failureGroups) ? raw.failureGroups.slice(0,32).filter(g => g && count(g.count)).map(g => ({
    targetIndex:count(g.targetIndex), stepId:text(g.stepId), step:text(g.step), error:text(g.error,512), count:count(g.count),
    round:count(g.round), lastRound:count(g.lastRound) })) : [];
  reconcileTail(dir, raw);
  const error = tr('压测已中断，仅保留已记录结果；未自动重发命令。');
  const deviceRuns = raw.devices.map(d => ({ deviceId: text(d.id, 300), status: 'cancelled', completedRounds: d.completed,
    failedRounds: d.failed, unverifiedRounds: count(d.unverified), cancelledRounds: d.cancelled, steps: [], stressRounds: [] }));
  const failures = Array.isArray(raw.failures) ? raw.failures.slice(0, MAX_FAILURES).filter(x => x && typeof x === 'object').map(f => ({
    deviceId: text(f.deviceId, 300), round: count(f.round), step: text(f.step), error: text(f.error, 512), ...protocolReview.loopIdentity(f),
    ...(typeof f.stepId === 'string' && {stepId:text(f.stepId)}), ...(Number.isSafeInteger(f.targetIndex) && {targetIndex:f.targetIndex}) })) : [];
  const output = restoreArtifactDir(dir, raw, id, allowedBases);
  const record = { id, scriptName: text(raw.scriptName), mode: 'stress', status: 'cancelled', interrupted: true, error,
    ...(raw.protocolReview?.version === 1 && {protocolReview:raw.protocolReview}),
    createdAt: text(raw.createdAt, 40), startedAt: text(raw.startedAt, 40), endedAt: text(raw.updatedAt, 40),
    completedSteps: count(raw.completedSteps), failedSteps: count(raw.failedSteps), unverifiedSteps:count(raw.unverifiedSteps), cancelledSteps:count(raw.cancelledSteps), deviceRuns, logs: [], artifactDir: output,
    runResultPath: path.join(output, 'run-result.json'), stressSummary: { ...summary({ deviceRuns, plannedRounds:count(raw.plannedRounds), cancelled: true, stressFailures: failures,
      failureGroups:raw.failureGroups, ungroupedFailures:raw.ungroupedFailures }), reason: error } };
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
  // Keep the application-owned journal for offline drill-down until history eviction.
  try { fs.unlinkSync(path.join(dir, STATE)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!retain) { try { fs.rmdirSync(dir); } catch (e) { if (e.code !== 'ENOTEMPTY') throw e; } }
}

function openReview(root, record) {
  if (!record?.protocolReview?.journal || record.deviceRuns?.length !== 1) return null;
  try { return openIndex(directory(root,record.id), record.protocolReview.journal); }
  catch { return null; } // A missing/corrupt index must not hide the bounded summary.
}

function forgetReview(root, id) {
  if (!root || !ID.test(id) || !fs.existsSync(path.join(root,id))) return;
  const dir = directory(root,id);
  if (fs.existsSync(path.join(dir,STATE))) return;
  if (fs.existsSync(path.join(dir,INDEX))) fs.unlinkSync(path.join(dir,INDEX));
  if (fs.existsSync(path.join(dir,'run-result.json'))) return; // Recovery may use the journal itself as an artifact.
  try { fs.unlinkSync(path.join(dir,JOURNAL)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  try { fs.rmdirSync(dir); } catch (e) { if (e.code !== 'ENOTEMPTY') throw e; }
}

async function* readRows(root, record, round) {
  if (!root || !ID.test(record?.id) || !fs.existsSync(path.join(root,record.id,JOURNAL))) return;
  const dir = directory(root,record.id);
  const archive = openIndex(dir,record.protocolReview?.journal);
  if (archive) {
    const end = round == null ? archive.rounds : Math.min(round,archive.rounds);
    for (let i = round == null ? 0 : round-1; i<end; i+=8) {
      yield* archive.rows(i,Math.min(8,end-i));
      if (i%64 === 0) await new Promise(resolve=>setImmediate(resolve));
    }
    return;
  }
  const file = path.join(dir,JOURNAL), stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync(file) !== file || record.protocolReview?.journal) throw Error('Invalid round journal');
  const handle = await fs.promises.open(file,'r');
  try {
    const saved = await handle.stat();
    if (saved.dev !== stat.dev || saved.ino !== stat.ino || saved.size !== stat.size || saved.nlink !== 1) throw Error('Changed round journal');
    let pending = Buffer.alloc(0);
    const next = record.deviceRuns.map(()=>1);
    for await (const chunk of handle.createReadStream({autoClose:false})) {
      const bytes = pending.length ? Buffer.concat([pending,chunk]) : chunk;
      let from=0, end;
      while ((end=bytes.indexOf(10,from)) !== -1) {
        if (end-from >= MAX_LINE) throw Error('Invalid round record');
        const row=JSON.parse(bytes.toString('utf8',from,end));
        from=end+1;
        if (!Number.isSafeInteger(row.targetIndex) || row.targetIndex < 0 || row.targetIndex >= next.length || row.index !== next[row.targetIndex]++ ||
            !Array.isArray(row.steps) || !Array.isArray(row.warnings) ||
            !['success','failed','cancelled'].includes(row.status)) throw Error('Invalid round record');
        if (round == null || row.index===round) {
          const transactions = (row.transactions || []).map(t=>protocolReview.copyTransaction(t));
          if (transactions.some(t=>!t || t.targetIndex!==row.targetIndex || t.round!==row.index)) throw Error('Invalid protocol transaction');
          yield { ...row,transactions };
        }
      }
      pending=bytes.subarray(from);
      if (pending.length >= MAX_LINE) throw Error('Invalid round record');
    }
    if (pending.length && !record.interrupted) throw Error('Incomplete round record');
  } finally { await handle.close(); }
}

async function readRound(root,record,round) {
  if (!Number.isSafeInteger(round) || round<1) return [];
  const rows=[];
  for await (const row of readRows(root,record,round)) rows.push(row);
  return rows;
}
module.exports = { ROOT, JOURNAL, save, recordRound, recover, acknowledge, copyJournal, summary, atomicJson, openReview, forgetReview, readRows, readRound };
