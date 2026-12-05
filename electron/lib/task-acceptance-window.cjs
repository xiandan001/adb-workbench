const { tr } = require('./localization.cjs');
const { isHarmonyDevice } = require('./device-platform.cjs');

const CLOCK_COMMAND = ['shell', 'cat /proc/sys/kernel/random/boot_id && date +%s.%N'];
const unavailable = () => ({ ok: false, error: tr('无法核对本轮日志范围。已保留设备日志，不能判定本轮无异常。') });
const legacyClear = step => step.type === 'shell' && /^logcat\s+-c$/.test(String(step.command || '').trim());
function needsWindow(script, stress) {
  return script.steps.some(s => s.type === 'waitLog' || legacyClear(s)) || Boolean(stress && (script.acceptance?.failOnCrash || script.acceptance?.failOnAnr));
}

async function deviceClock(id, exec) {
  const res = await exec(id, CLOCK_COMMAND, 5000);
  const match = res.ok && /^([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})\s+(\d{1,11})\.(\d{6,9})$/i.exec(res.stdout.trim());
  return match ? { boot: match[1], stamp: `${match[2]}.${match[3].slice(0, 6)}` } : null;
}
const records = text => text.split(/\r?\n/).filter(Boolean);

async function beginLogWindow(id, exec, hiLog) {
  try {
    if (isHarmonyDevice(id)) {
      const res = await hiLog(id);
      return res.ok ? { id, anchor: records(res.stdout).slice(-3) } : null;
    }
    const clock = await deviceClock(id, exec);
    return clock ? { id, ...clock } : null;
  } catch { return null; }
}

async function readLogWindow(scope, id, exec, hiLog) {
  if (!scope || id !== scope.id) return unavailable();
  try {
    if (scope.anchor) {
      const res = await hiLog(id);
      if (!res.ok) return unavailable();
      const lines = records(res.stdout), anchor = scope.anchor;
      // The snapshot is capped at 2,000 lines; a full snapshot with no anchor may have lost data.
      if (!anchor.length) return lines.length < 2000 ? { ok: true, stdout: lines.join('\n') } : unavailable();
      const matches = [];
      for (let i = 0; i <= lines.length - anchor.length; i++) if (anchor.every((line, j) => lines[i+j] === line)) matches.push(i);
      return matches.length === 1 ? { ok: true, stdout: lines.slice(matches[0] + anchor.length).join('\n') } : unavailable();
    }
    const result = await exec(id, ['logcat', '-d', '-v', 'epoch', '-v', 'usec', '-T', scope.stamp], 10000);
    if (!result.ok) return unavailable();
    // Read the identity after the dump, so a reboot during logcat cannot validate another boot's records.
    const clock = await deviceClock(id, exec);
    if (!clock || clock.boot !== scope.boot || Number(clock.stamp) < Number(scope.stamp)) return unavailable();
    let include = false;
    const kept = [];
    for (const line of records(result.stdout)) {
      if (/^-+ (?:beginning of|switch to) /.test(line)) { include = false; continue; }
      const time = /^\s*(\d{1,11}\.\d{6})\s/.exec(line);
      if (time) include = Number(time[1]) > Number(scope.stamp);
      else if (!include) return unavailable();
      if (include) kept.push(line);
    }
    return { ok: true, stdout: kept.join('\n') };
  } catch { return unavailable(); }
}

function crashWarnings(result, acceptance, harmony = false) {
  if (!result.ok) return [{ type: 'collection', label: unavailable().error, fail: true }];
  const warnings = [], text = result.stdout;
  if (acceptance.failOnCrash && (harmony ? /\b(?:JS_CRASH|JS_ERROR|CPP_CRASH|APP_CRASH)\b/i : /FATAL EXCEPTION|Fatal signal \d+|\bCRASH:/i).test(text)) warnings.push({ type: 'crash', label: tr('检测到崩溃日志'), fail: true });
  if (acceptance.failOnAnr && (harmony ? /\b(?:APP_FREEZE|AppFreeze)\b/i : /\bANR in\b|Application Not Responding|\bam_anr\b/i).test(text)) warnings.push({ type: 'anr', label: tr('检测到 ANR 日志'), fail: true });
  return warnings;
}

function taskLogReader(task, runAdb, withHarmonyTask) {
  const adb = (id, args, timeoutMs) => runAdb(task, ['-s', id, ...args], timeoutMs);
  const hiLog = id => withHarmonyTask(task, id, options => require('./harmony-log.cjs').readHiLogSnapshot(id, { ...options, maxLines: 2000 }));
  return { begin: id => beginLogWindow(id, adb, hiLog), read: (scope, id) => readLogWindow(scope, id, adb, hiLog) };
}
module.exports = { beginLogWindow, readLogWindow, needsWindow, legacyClear, crashWarnings, taskLogReader };
