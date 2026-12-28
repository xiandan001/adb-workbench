// Only bounded representative text is classified here. The log worker owns aggregation.
const signals = [
  ['anr', /\b(?:ANR in\s+\S|Application Not Responding|am_anr\b|APP_FREEZE\b)/i, 'critical'],
  ['java', /\b(?:FATAL EXCEPTION|JS_CRASH|JsError)\b/i, 'critical'],
  ['native', /\b(?:Fatal signal \d+|CPP_CRASH|SIGSEGV|SIGABRT|SIGBUS|SIGILL|Abort message:)/i, 'critical'],
  ['memory', /\b(?:OutOfMemoryError|out of memory: kill|oom-kill|oom_reaper|lowmemorykiller.*kill)\b/i, 'critical'],
  ['system', /\b(?:WATCHDOG KILLING|kernel panic|hard lockup|soft lockup|BUG: unable to handle kernel)\b/i, 'critical'],
  ['input', /\binput (?:dispatching|channel).{0,80}(?:timed out|timeout|unresponsive|broken)\b/i, 'warning'],
  ['ipc', /\b(?:binder|hwbinder|ipc)\b.{0,110}\b(?:transaction failed|timed out|timeout|starvation|blocked|deadlock|died)\b/i, 'warning'],
  ['blocked', /\b(?:main thread (?:is )?(?:blocked|stalled)|slow dispatch|monitor contention|deadlock|lock contention)\b/i, 'warning'],
  ['frames', /\b(?:Skipped [1-9]\d* frames|Davey!|missed [1-9]\d* frames|frame deadline missed)\b/i, 'warning'],
  ['storage', /\b(?:ENOSPC|No space left on device|I\/O error)\b/i, 'warning'],
  ['exit', /\b(?:process (?:.{1,120} )?(?:has died|terminated|crashed)|am_proc_died|Killing \d+:)\b/i, 'warning'],
];

export function issueClass(group) {
  const row = group.representative || {};
  const sample = String(row.tag || '').slice(0,128)+' '+String(row.message || row.raw || '').slice(0,2048);
  const match = signals.find(([,pattern])=>pattern.test(sample));
  const critical = row.level==='F' || row.level==='A' || ['fatal','critical'].includes(group.severity);
  const warning = ['warning','warn','high'].includes(group.severity) || row.level==='W';
  return {
    category:match?.[0] || (group.ruleId?'rule':'other'),
    severity:critical ? 'critical' : match?.[2] || (warning ? 'warning' : 'hint'),
    impact:row.pkg || row.processName || (row.pid != null && 'PID '+row.pid) || row.tag || '',
  };
}

const order={critical:0,warning:1,hint:2};
export function rankIssues(groups,filter='') {
  const counts={critical:0,warning:0,hint:0}, affected=new Set();
  const rows=[];
  for (const group of groups) {
    const info=issueClass(group);
    counts[info.severity]++;
    if (info.impact) affected.add(info.impact);
    if (!filter || filter===info.severity) rows.push({...info,group});
  }
  rows.sort((a,b)=>order[a.severity]-order[b.severity] || b.group.count-a.group.count ||
    (b.group.lastTime || 0)-(a.group.lastTime || 0));
  return {rows,counts,affected:affected.size};
}
