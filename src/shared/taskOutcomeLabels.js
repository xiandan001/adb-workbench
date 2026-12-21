import { outcomeCounts } from '../../electron/lib/rs232-task-outcomes.mjs';
import { tr } from './i18n.js';

export function outcomeLabel(counts, active = false) {
  const unit = counts.unit === 'rounds' ? tr('按轮次') : counts.unit === 'steps' ? tr('按步骤') : tr('未标明统计单位');
  const labels = [[tr('通过'), counts.passed], [tr('失败'), counts.failed], [tr('未验证'), counts.unknown],
    [tr('未执行'), active ? null : counts.notRun], [tr('已取消'), counts.cancelled]];
  return [unit, ...labels.filter(([, value], i) => i < 2 || value > 0).map(([key, value]) => key + ' ' + value)].join(' · ');
}

export function taskOutcomeLabel(task) {
  return outcomeLabel(outcomeCounts(task), task.status === 'running' || task.status === 'queued');
}

export function outcomeStatus(task) {
  const counts = outcomeCounts(task);
  return task.status === 'failed' && counts.unknown && !counts.failed ? 'unverified' : task.status;
}
