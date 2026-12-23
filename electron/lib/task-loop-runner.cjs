'use strict';

const { setImmediate: yieldTurn } = require('node:timers/promises');
const { tr } = require('./localization.cjs');
const { MAX_ROUNDS, validateStepLoops } = require('./task-loop-model.mjs');
const { validateFlow, matches, expand } = require('./task-visual-flow.cjs');
const { stepOutcome, countUnsuccessfulStep } = require('./rs232-task-outcomes.mjs');
const protocolReview = require('./task-protocol-review.cjs');

const PREVIEW = 120;
const FAILURES = 100;
const isProtocol = step => step.type === 'rs232Query' || step.type === 'ipControlQuery';

// Keep the first hard failure even if subsequent iterations fill the preview.
// Aggregates are maintained separately and never inferred from the preview.
function appendRecord(records, record) {
  records.push(record);
  if (records.length <= PREVIEW) return;
  const pinned = records[0].status === 'failed' && (stepOutcome(records[0]) === 'failed' ||
    !records.some(row=>stepOutcome(row)==='failed'));
  records.splice(pinned ? 1 : 0, records.length - PREVIEW);
}

function canRetry(task, step, result) {
  if (!isProtocol(step)) return true;
  if (result.rs232Outcome !== 'fail') return false;
  if (step.type === 'ipControlQuery') return ['tcp-client','tcp-server'].includes(task.ipTarget?.mode);
  if (step.rs232Readback) return false;
  const command = require('./task-rs232.cjs').compileTaskCommand(step);
  return command?.requiresConfirmation === false && !command.singleOnly;
}

function loopPath(stack, now) {
  return stack.map(({ rule, round, start }) => ({
    id: rule.id, round, mode: rule.mode, count: rule.mode === 'duration' ? 0 : rule.count,
    durationMs: rule.mode === 'duration' ? rule.durationMs : 0, elapsedMs: Math.max(0, now - start)
  }));
}

async function runStepLoops({ task, run, steps = task.script.steps, records = run.steps, stepRecord,
  invoke, trim, log, publish, sleep, now = Date.now, outerRound, deadline = Infinity }) {
  validateStepLoops(steps);
  validateFlow(steps, task.script.mode);

  const ends = new Map(), starts = new Map(), outputs = new Map(), stack = [];
  steps.forEach((step, index) => {
    for (const rule of step.loops || []) ends.set(rule.id, index + 1);
  });
  const counters = { completedSteps: 0, failedSteps: 0, unverifiedSteps: 0, cancelledSteps: 0 };
  const halted = () => task.cancelled || task.protocolStopReason;
  const timestamp = () => new Date(now()).toISOString();
  let updated = -Infinity, operations = 0, failed = false, startedLoop = false;

  function publishProgress(force = false) {
    const t = now();
    if (!force && t - updated < 100) return;
    updated = t;
    publish();
  }

  function locate(record) {
    const path = loopPath(stack, now());
    record.loopPath = path;
    record.round = path.at(-1)?.round;
    return { path, stepId:record.id, stepIndex:record.index, label:record.label,
      round:record.round, attempt:record.attempt, outerRound };
  }

  function failure(location, error, recovered = false) {
    const list = run.loopFailures ||= [];
    if (!recovered) run.loopFailureCount = (run.loopFailureCount || 0) + 1;
    if (list.length === FAILURES) list.splice(list[0].recovered ? 0 : 1, 1);
    list.push({ ...location, error:String(error || tr('失败')).slice(0,512), recovered });
  }

  function add(index) {
    const step = steps[index], record = stepRecord(step,index);
    if (outerRound) record.roundIndex = outerRound;
    if (step.flow?.subflow) record.label = step.flow.subflow.name+' › '+record.label;
    record.attempt = 1;
    record.status = 'running';
    record.startedAt = timestamp();
    appendRecord(records, record);
    if (records !== run.steps) appendRecord(run.steps, record);
    return record;
  }

  function finish(record) {
    record.endedAt = timestamp();
    if (record.status === 'success') {
      task.completedSteps = (task.completedSteps || 0) + 1;
      counters.completedSteps++;
    } else if (record.status !== 'skipped') {
      countUnsuccessfulStep(task, record);
      countUnsuccessfulStep(counters, record);
      if (record.status === 'failed') {
        failed = true;
        failure(locate(record), record.error);
      }
    }
    log(record, record.status === 'success' ? tr('成功') :
      record.status === 'cancelled' ? tr('已取消') :
      record.status === 'skipped' ? record.output : record.error || tr('失败'));
  }

  // A retry is scoped to this invocation. It neither replays a preceding action
  // nor changes the meaning of an existing flow.repeat / flow.until check.
  async function attempt(step, record, rule, until) {
    let result, lastError;
    for (let retry=0; ; retry++) {
      record.attempt = retry + 1;
      if (rule) run.loopProgress = locate(record);
      // A short setup step must not suppress the first visible loop update.
      publishProgress(rule && !startedLoop);
      if (rule) startedLoop = true;
      try { result = await invoke(step,record); }
      catch (error) { result = {ok:false,error:error.message}; }
      if (result.transactions) protocolReview.retain(task,run,record,result);
      if (result.stopRun || (isProtocol(step) && !result.ok && result.rs232Outcome !== 'fail')) {
        task.protocolStopReason ||= result.error || tr('未确认设备返回最终结果。');
      }
      if (result.ok || halted() || step.critical || retry >= (rule?.retries || 0) ||
          now() >= until || !canRetry(task,step,result)) break;
      lastError = { location:locate(record), error:result.error };
      log(record, result.error || tr('失败'));
    }
    if (lastError && result.ok && !task.cancelled) failure(lastError.location,lastError.error,true);
    return result;
  }

  async function execute(index, until) {
    const step = steps[index], flow = step.flow || {}, rule = stack.at(-1)?.rule;
    const record = add(index);
    const start = now();
    if (rule) run.loopProgress = locate(record);
    if (!matches(flow.when,outputs)) {
      outputs.delete(step.id);
      record.status = 'skipped';
      record.output = tr('条件未命中，已跳过');
      finish(record);
      return 'next';
    }
    log(record,tr('运行中'));
    const limit = flow.repeat || 1;
    let rejected = false, truncated = false;
    for (let pass = 1; pass <= limit; pass++) {
      const item = expand(step, flow.repeat ? pass : record.round || 1);
      const result = await attempt(item,record,rule,until);
      const raw = String(result.output || result.stdout || '');
      record.output = trim(raw);
      truncated = raw !== record.output;
      record.artifact = result.artifact || '';
      if (result.imageCompare?.currentPath) record.screenshotArtifact = result.imageCompare.currentPath;
      if (result.rs232Outcome) record.rs232Outcome = result.rs232Outcome;
      if (result.rs232Cases) record.rs232Cases = result.rs232Cases;
      if (limit > 1) (record.iterations ||= []).push({pass,ok:!!result.ok});
      rejected = flow.until === 'success' ? !result.ok : rejected || !result.ok;
      if (!result.ok || !rejected) record.error = String(result.error || '').slice(0,512);
      if (halted() || now() >= until || (result.ok ? flow.until === 'success' :
          step.critical || flow.until === 'failed')) break;
    }
    record.status = task.cancelled ? 'cancelled' : rejected ? 'failed' : 'success';
    if (rule) run.loopProgress = locate(record);
    finish(record);
    outputs.set(step.id, {status:record.status, elapsed:now()-start,output:record.output,truncated});
    if (halted()) return 'stop';
    if (!rejected) return 'next';
    if (step.critical || flow.onError === 'stop') return 'stop';
    if (rule) return rule.onError === 'continue' ? 'next' : rule.onError;
    if (outerRound) return task.script.loop?.continueOnError === false ? 'stop' : 'next';
    const proceed = flow.onError === 'continue' || task.continueOnError || step.continueOnError;
    return proceed ? 'next' : 'stop';
  }

  function rejectLoop(index, error) {
    const record = add(index);
    record.status = 'failed';
    record.error = error;
    run.loopProgress = locate(record);
    finish(record);
    return 'stop';
  }

  async function group(rule, first, end, parentDeadline) {
    const start = now();
    const timed = rule.mode === 'duration';
    const until = timed ? Math.min(parentDeadline,start + rule.durationMs) : parentDeadline;
    const current = { rule, round:0, start };
    stack.push(current);
    try {
      while (!halted() && now() < until) {
        const cumulative = starts.get(rule.id) || 0;
        if (cumulative >= MAX_ROUNDS) {
          current.round ||= 1;
          return rejectLoop(first,tr('未达到设定时长，循环已达到安全轮数上限。'));
        }
        starts.set(rule.id,cumulative+1);
        current.round++;
        // A nested loop may exit before reaching the condition source.
        // An earlier iteration's value is not evidence for this iteration.
        for (let i=first; i<end; i++) outputs.delete(steps[i].id);
        const result = await sequence(first,end,until);
        if (result === 'stop' || halted()) return 'stop';
        if (result === 'break') break;
        if (rule.condition && matches(rule.condition,outputs)) break;
        if (!timed && current.round >= rule.count) {
          if (rule.condition) return rejectLoop(steps.findIndex(s=>s.id===rule.condition.id),
            tr('已达到最大轮数，退出条件仍未满足。'));
          break;
        }
        if (rule.intervalMs && now() < until) {
          // Keep long intervals visible without a background timer per nested loop.
          let remaining = Math.min(rule.intervalMs,until-now());
          while (remaining > 0 && !halted()) {
            const wait = Math.min(1000,remaining);
            await sleep(wait);
            remaining = Math.min(remaining - wait, until-now());
            if (run.loopProgress) {
              const time = now();
              const path = run.loopProgress.path.map((item,i)=>stack[i] ?
                {...item,elapsedMs:Math.max(0,time-stack[i].start)} : item);
              run.loopProgress = {...run.loopProgress,path};
              publishProgress();
            }
          }
        }
      }
      return halted() ? 'stop' : 'next';
    } finally {
      stack.pop();
      if (!stack.length && run.loopProgress) run.loopProgress = { ...run.loopProgress, finished:true };
    }
  }

  async function sequence(first,end,until) {
    for (let i=first; i<end;) {
      // Even a fully synchronous mock or a skipped-only loop must not starve cancellation.
      if (++operations % 32 === 0) await yieldTurn();
      if (halted()) return 'stop';
      if (now() >= until) break;
      const step = steps[i], rule = step.loops?.[stack.length];
      let result;
      if (rule) {
        const next = ends.get(rule.id);
        result = await group(rule,i,next,until);
        i = next;
      } else if (step.flow?.parallel) {
        const pair = await Promise.all([execute(i,until),execute(i+1,until)]);
        i += 2;
        result = pair.includes('stop') ? 'stop' : pair.includes('break') ? 'break' : 'next';
      } else {
        result = await execute(i++,until);
      }
      if (result !== 'next') return result;
    }
    return 'next';
  }

  try {
    const outcome = await sequence(0,steps.length,deadline);
    return {failed, stopped:outcome === 'stop' || !!halted(), counters};
  } catch (error) {
    if (!task.cancelled) throw error;
    return {failed,stopped:true,counters};
  } finally {
    publishProgress(true);
  }
}

module.exports = { runStepLoops };
