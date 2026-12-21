import { conditionDifferences, evidenceIssues } from './comparable-baseline.mjs';
const STRONG_IDENTITY_KEYS = ['androidId', 'wifiMac', 'roBootSerialno', 'roSerialno'];
const TERMINAL_STEP_STATES = new Set(['success', 'failed']);

export function runDuration(run) {
  const start = Date.parse(run?.startedAt);
  const end = Date.parse(run?.endedAt);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
}

function sameDevice(left, right) {
  const aTransport = left?.comparisonIdentity?.transport || 'adb', bTransport = right?.comparisonIdentity?.transport || 'adb';
  if (aTransport !== bTransport) return false;
  if (aTransport === 'hdc') return /^[a-f\d]{64}$/.test(left.comparisonIdentity.harmonyUdid || '') && left.comparisonIdentity.harmonyUdid === right.comparisonIdentity.harmonyUdid;
  let matched = false;
  for (const key of STRONG_IDENTITY_KEYS) {
    const a = left?.comparisonIdentity?.[key];
    const b = right?.comparisonIdentity?.[key];
    if (!a || !b) continue;
    if (a !== b) return false;
    matched = true;
  }
  return matched;
}

export function matchDevices(before, after, allowSubset) {
  if (!before.length || !after.length || (allowSubset ? after.length > before.length : before.length !== after.length)) return null;
  const matches = after.map(run => ({ after: run, before: before.filter(other => sameDevice(run, other)) }));
  if (matches.some(pair => pair.before.length !== 1)) return null;
  if (new Set(matches.map(pair => pair.before[0])).size !== after.length) return null;
  return before.map(run => ({ before: run, after: matches.find(pair => pair.before[0] === run)?.after || null }));
}

function validStepRecords(run, definitions) {
  const steps = run?.steps || [];
  return new Set(steps.map(step => step.id)).size === steps.length && steps.every(step => (
    definitions[step.index]?.id === step.id && definitions[step.index]?.type === step.type
  ));
}

function compareStep(definition, before, after, deviceId) {
  const observed = TERMINAL_STEP_STATES.has(before?.status) && TERMINAL_STEP_STATES.has(after?.status);
  const beforeMs = runDuration(before);
  const afterMs = runDuration(after);
  let change = 'unobserved';
  if (observed) {
    change = before.status === after.status ? (after.status === 'failed' ? 'still-failing' : 'unchanged')
      : after.status === 'failed' ? 'new-failure' : 'recovered';
  }
  return {
    id: `${deviceId}:${definition.id}`, label: definition.label || definition.type, deviceId,
    before: before || null, after: after || null, beforeMs, afterMs, change,
    deltaMs: observed && beforeMs !== null && afterMs !== null ? afterMs - beforeMs : null
  };
}

export function compareTaskRuns(before, after, tr = source => source) {
  const reject = reason => ({ comparable: false, reason, steps: [] });
  if (!before || !after) return reject(tr("请选择两次运行：左侧为基准，右侧为本次。"));
  if (before.id === after.id) return reject(tr("请选择两条不同的运行记录。"));
  if ((before.targetPlatform || 'android') !== (after.targetPlatform || 'android')) return reject(tr('不同设备平台的运行不能比较为恢复或新增失败。'));
  if (before.targetPlatform === 'harmony' && [before, after].some(run => (run.deviceRuns || []).some(device => device.comparisonIdentity?.transport !== 'hdc' || !String(device.deviceId || '').startsWith('hdc:')))) return reject(tr('鸿蒙运行缺少一致的平台身份，无法安全比较。'));
  if (before.mode !== 'replay' || after.mode !== 'replay') return reject(tr("当前只比较普通回放，自动化压测请查看各自报告。"));
  if (![before, after].every(run => ['success', 'failed', 'cancelled'].includes(run.status))) return reject(tr("请选择已经结束的运行记录，运行中的数据仍在变化。"));
  if (![before, after].every(run => run.comparisonVersion === 1 && run.scriptId && run.scriptHash && Array.isArray(run.scriptSteps) && run.scriptSteps.length)) {
    return reject(tr("这两条记录中有旧版记录，缺少脚本版本或步骤身份。请在 4.3.0 及以上版本重新运行后比较。"));
  }
  if (before.scriptId !== after.scriptId || before.scriptHash !== after.scriptHash) {
    return reject(tr("脚本或运行参数不同，不能将结果变化判定为新增失败或恢复。请比较同一脚本、同一内容和运行参数的记录。"));
  }
  const definitions = before.scriptSteps;
  if (new Set(definitions.map(step => step.id)).size !== definitions.length || definitions.some(step => !step.id)
    || JSON.stringify(definitions.map(({ id, type }) => ({ id, type }))) !== JSON.stringify(after.scriptSteps.map(({ id, type }) => ({ id, type })))) {
    return reject(tr("步骤身份缺失、重复或不一致，无法安全比较。"));
  }
  const parentComparison = after.parentTaskId === before.id;
  if (before.inputHash!==after.inputHash || before.inputHash===null) return reject(tr('输入文件不同或缺少摘要'));
  const protocolOnly=before.comparisonContext?.protocolOnly || after.comparisonContext?.protocolOnly;
  if (protocolOnly || before.comparisonContext?.stationId || after.comparisonContext?.stationId) {
    const issues=conditionDifferences(before,after,{tr});
    if (issues.length) return reject(issues.join(' · '));
  }
  const pairs = protocolOnly && before.deviceRuns?.length===1 && after.deviceRuns?.length===1
    ? [{ before:before.deviceRuns[0],after:after.deviceRuns[0] }]
    : matchDevices(before.deviceRuns || [], after.deviceRuns || [], parentComparison);
  if (!pairs) return reject(tr("设备不一致或无法唯一确认设备身份。仅连接地址相同不足以证明是同一台设备，请在原设备上重新运行。"));
  if (pairs.some(pair => !validStepRecords(pair.before, definitions) || !validStepRecords(pair.after, definitions))) {
    return reject(tr("运行中的步骤与脚本版本不一致，无法安全比较。"));
  }
  const steps = pairs.flatMap(pair => {
    const previous = new Map((pair.before.steps || []).map(step => [step.id, step]));
    const current = new Map((pair.after?.steps || []).map(step => [step.id, step]));
    return definitions.map(step => compareStep(step, previous.get(step.id), current.get(step.id), pair.after?.deviceId || pair.before.deviceId));
  });
  return {
    comparable: true, reason: '', steps, parentComparison,
    unobservedDeviceIds: pairs.filter(pair => !pair.after).map(pair => pair.before.deviceId),
    inputCompatibility: before.inputHash && after.inputHash ? (before.inputHash === after.inputHash ? 'same' : 'changed') : 'unknown',
    newFailures: steps.filter(step => step.change === 'new-failure').length,
    recovered: steps.filter(step => step.change === 'recovered').length,
    unobserved: steps.filter(step => step.change === 'unobserved').length,
    beforeMs: runDuration(before), afterMs: runDuration(after)
  };
}

export function stressDifferences(before,after,options={}) {
  const {tr=s=>s,firmwareOnly=false}=options;
  const issues=[...conditionDifferences(before,after,options),...evidenceIssues(before,tr),...evidenceIssues(after,tr)];
  const protocolOnly=before.comparisonContext?.protocolOnly && after.comparisonContext?.protocolOnly;
  if (!protocolOnly || [before,after].some(record=>record.deviceRuns?.some(device=>
      STRONG_IDENTITY_KEYS.some(key=>device.comparisonIdentity?.[key])))) {
    const pairs=matchDevices(before.deviceRuns||[],after.deviceRuns||[],false);
    if (!pairs) issues.push(tr('设备身份不同或无法确认'));
    else if (!protocolOnly && pairs.some(({before:a,after:b})=>!a.firmwareBuild || !b.firmwareBuild || !firmwareOnly && a.firmwareBuild!==b.firmwareBuild)) {
      issues.push(tr('固件不同或未记录'));
    }
  }
  if (protocolOnly && (before.deviceRuns?.length!==1 || after.deviceRuns?.length!==1)) issues.push(tr('设备身份不同或无法确认'));
  return [...new Set(issues)];
}

export function baselineAudit(record,tr=s=>s) {
  const issues=stressDifferences(record,record,{tr});
  return {eligible:!issues.length,issues};
}

function replayComplete(record) {
  if (record.historySummary) return record.replayComplete===true;
  return record.deviceRuns?.length && record.deviceRuns.every(run=>run.steps?.length===record.scriptSteps?.length &&
    run.steps?.every(step=>TERMINAL_STEP_STATES.has(step.status)));
}

export function baselineSelection(history, selectedAfterId = '',options={}) {
  const {tr=s=>s}=options;
  const after = selectedAfterId ? history.find(run => run.id === selectedAfterId) : history[0];
  if (!after) return {beforeId:'',afterId:selectedAfterId,candidates:[],issues:[tr('没有更早且可比的完整运行')]};
  const start=Date.parse(after.startedAt);
  const candidates=history.filter(run=>run.id!==after.id && run.mode===after.mode).map(run=>{
    const issues=[];
    const at=Date.parse(run.startedAt), end=Date.parse(run.endedAt);
    if (!(at<start && end>=at && end<=start)) issues.push(tr('基准必须先于本次开始并已结束'));
    if (run.mode==='stress') issues.push(...stressDifferences(run,after,options));
    else {
      if (!replayComplete(run) || run.interrupted || !TERMINAL_STEP_STATES.has(run.status)) issues.push(tr('任务中断或提前结束'));
      const result=compareTaskRuns(run,after,tr);
      if (!result.comparable) issues.push(result.reason);
    }
    return {id:run.id,at,issues,parent:run.id===after.parentTaskId};
  }).sort((a,b)=>Number(!!a.issues.length)-Number(!!b.issues.length) || Number(b.parent)-Number(a.parent) || b.at-a.at || a.id.localeCompare(b.id));
  const chosen=candidates.find(row=>!row.issues.length);
  return {beforeId:chosen?.id || '',afterId:after.id,candidates,parent:!!chosen?.parent,
    issues:chosen ? [] : [tr('没有更早且可比的完整运行'),...(candidates.find(row=>row.at<start)?.issues || [])]};
}

export function recommendTaskComparison(history, selectedAfterId = '',options={}) {
  const {beforeId,afterId}=baselineSelection(history,selectedAfterId,options);
  return {beforeId,afterId};
}

export function taskComparisonSummary(before, after, comparison, tr = source => source) {
  if (!comparison.comparable) throw new Error(comparison.reason);
  const labels = { 'new-failure': tr('新增失败'), recovered: tr('已恢复'), 'still-failing': tr('仍然失败'), unobserved: tr('未完成，不判定') };
  const clean = value => String(value || '').replace(/[\r\n\x00-\x1f]/g, ' ');
  return [tr('运行对比摘要'), tr('基准：{0}', { 0: `${clean(before.scriptName)} · ${clean(before.id)} · ${clean(before.startedAt)}` }), tr('本次：{0}', { 0: `${clean(after.scriptName)} · ${clean(after.id)} · ${clean(after.startedAt)}` }),
    tr('新增失败 {0}，恢复 {1}，未完成 / 未执行 {2}', { 0: comparison.newFailures, 1: comparison.recovered, 2: comparison.unobserved }),
    comparison.inputCompatibility === 'same' ? tr('已记录的输入文件内容一致。') : comparison.inputCompatibility === 'changed' ? tr('输入文件内容不同，请结合版本变化判断结果；不能视为完全相同的运行条件。') : tr('至少一次运行缺少输入文件内容校验，不能仅凭相同路径判断输入一致。'),
    tr('只比较两次均实际完成的步骤；取消、未执行或仍在运行的步骤不算成功。耗时受设备状态影响。'),
    ...comparison.steps.filter(step => step.change !== 'unchanged').map(step => `${clean(step.deviceId)} · ${clean(step.label)} · ${labels[step.change]}`)].join('\n') + '\n';
}
