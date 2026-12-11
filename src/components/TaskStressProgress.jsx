import { useEffect, useState } from 'react';
import { tr, useLocale } from '../shared/i18n';

// Cards and the result drawer share a single local clock, never a task-state poll.
const listeners = new Set();
let timer;
function tick() {
  const now = Date.now();
  for (const update of listeners) update(now);
}
function syncClock() {
  clearInterval(timer);
  if (listeners.size && !document.hidden) {
    tick();
    timer = setInterval(tick, 1000);
  }
}
function subscribeClock(update) {
  listeners.add(update);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', syncClock);
    syncClock();
  } else update(Date.now());
  return () => {
    listeners.delete(update);
    if (!listeners.size) {
      document.removeEventListener('visibilitychange', syncClock);
      clearInterval(timer);
    }
  };
}

function duration(ms, remaining = false) {
  const seconds = Math.max(0, remaining ? Math.ceil(ms / 1000) : Math.floor(ms / 1000));
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return parts.map(value => String(value).padStart(2, '0')).join(':');
}

export default function TaskStressProgress({ task }) {
  useLocale();
  const runs = task.deviceRuns || [];
  const limit = task.stressRoundLimit || 0;
  const budget = task.stressDurationMs;
  const active = task.status === 'running' && !task.interrupted
    ? runs.filter(run => run.status === 'running' && Number.isFinite(Date.parse(run.startedAt))) : [];
  const live = active.length > 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => live ? subscribeClock(setNow) : undefined, [live]);
  const success = task.stressSummary?.successRounds ?? runs.reduce((n, run) => n + (run.completedRounds || 0), 0);
  const failed = task.stressSummary?.failedRounds ?? runs.reduce((n, run) => n + (run.failedRounds || 0), 0);
  const total = success + failed;
  const rate = task.stressSummary?.successRate ?? Math.round(success * 10000 / total) / 100;
  const queued = runs.filter(run => run.status === 'queued').length;
  const elapsed = Date.parse(task.endedAt) - Date.parse(task.startedAt);
  return <div className="mt-2 space-y-2 text-xs tabular-nums" data-stress-progress="">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>{tr('已完成 {0} 轮', { 0: total })}</span>
      <span className={failed > 0 ? 'text-amber-600 dark:text-amber-400' : ''}>{tr('成功率 {0}', { 0: total ? rate + '%' : '—' })}</span>
      {queued > 0 && task.status === 'running' && <span className="opacity-75">{tr('等待启动：{0} 台', { 0: queued })}</span>}
      {!live && Number.isFinite(elapsed) && <span>{tr('已运行 {0}', { 0: duration(elapsed) })}</span>}
    </div>
    {active.map(run => {
      const elapsedMs = Math.max(0, now - Date.parse(run.startedAt));
      const done = (run.completedRounds || 0) + (run.failedRounds || 0);
      const remaining = Math.max(0, budget - elapsedMs);
      const ratio = Math.min(1, Math.max(elapsedMs / budget, limit ? done / limit : 0));
      return <div key={run.deviceId} className="space-y-1">
        {runs.length > 1 && <p className="truncate font-medium" title={run.deviceId}>{run.deviceId}</p>}
        <div className="flex flex-wrap justify-between gap-x-2 gap-y-1 opacity-80">
          <span>{tr('已运行 {0}', { 0: duration(elapsedMs) })}</span>
          {limit > 0 && <span>{tr('最多 {0} 轮', { 0: limit })}</span>}
          <span>{!remaining ? tr('本轮结束后停止') : tr('剩余 {0}', { 0: duration(remaining, true) })}</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-slate-400/20">
          <div className="h-full rounded-full bg-emerald-500 transition-[width]" style={{ width: ratio * 100 + '%' }} />
        </div>
      </div>;
    })}
  </div>;
}
