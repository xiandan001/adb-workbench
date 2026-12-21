import { tr } from './i18n.js';
import { attachCapture } from './deskBook.js';
import {startTraceRetest} from './traceRetest.js';

// Subscribe first, then read the current snapshot in case the activity has
// already finished. Only the original activity can wake this one-shot wait.
function waitForFinish(api, activityId, read, timeoutMs) {
  return new Promise((resolve, reject) => {
    const finish = (value, error) => {
      clearTimeout(timer);
      off();
      if (error) reject(error);
      else resolve(value);
    };
    const check = async () => {
      try {
        const response = await read();
        const row = response?.job || response?.session;
        if (!response?.ok || !row) throw Error(response?.error || tr('证据读取失败。'));
        if (row.ended || row.endedAt) finish(row);
      } catch (error) { finish(null, error); }
    };
    const off = api.onWorkbenchActivity(({ items }) => {
      if (items.some(item => item.id === activityId && item.endedAt)) void check();
    });
    const timer = setTimeout(() => finish(null, Error(tr('操作超时，请检查项目和设备状态。'))), timeoutMs);
    void check();
  });
}

export function verificationNotice({ now, previous, comparison }, args) {
  if (!comparison?.comparable || now?.id === previous?.id || previous?.id !== args.retestOf ||
      comparison.before?.packageName !== args.packageName || comparison.after?.packageName !== args.packageName ||
      !now.lines || !previous.lines || !now.samples || !previous.samples || now.partial || previous.partial ||
      Math.abs(now.elapsedMs - previous.elapsedMs) > 3000 || now.elapsedMs + 3000 < args.durationMs) {
    return tr('复测证据不足或条件不同，请在后台活动中核对。');
  }
  const again = previous.crashes?.some(crash => crash.process === args.packageName && crash.cause && crash.frame &&
    crash.fingerprint && now.crashes?.some(item => item.fingerprint === crash.fingerprint));
  return again ? tr('相同崩溃再次出现') : tr('复测对比已完成，可从后台活动查看。未命中不代表已修复。');
}

// Consent belongs to this live request. Opening a saved build or retrying a
// job must never re-arm verification or re-select a device after reconnect.
export async function watchIdeVerification(job, { args, issueId, trace }, { showToast, onStart }) {
  const api = window.electronAPI;
  try {
    const { binding, deviceId, packageName } = args;
    if (!job.id || !job.deploy || job.items || job.deviceId !== deviceId || job.packageName !== packageName ||
        !packageName || (trace?(!trace.id||!trace.digest||trace.deviceId!==deviceId||trace.packageName!==packageName):
          (!args.retestOf||!args.selection?.logs||!args.selection.performance)) ||
        binding?.id !== deviceId || !Number.isSafeInteger(binding.generation) || !binding.transportId || !binding.serverSession) {
      throw Error(tr('设备或采集条件已变化，请重新核对。'));
    }
    const final = await waitForFinish(api, job.id, () => api.deskIde({ action:'job', id:job.id }), 40 * 60 * 1000);
    if (final.id !== job.id || !final.deploy || final.items || final.stage !== 'completed' ||
        final.deviceId !== deviceId || final.result?.packageName !== packageName || final.result.noLauncher ||
        !final.result.activity?.startsWith(packageName + '/')) throw Error(tr('未确认目标应用启动成功，未开始复测。'));
    if(trace)return await startTraceRetest(trace,binding);
    const result = await api.reproductionStart(args);
    if (!result?.ok || !result.session) throw Error(result?.error || tr('复现会话操作未完成。'));
    const { session } = result;
    let linked;
    try { linked = await attachCapture(session, issueId); }
    catch { showToast?.(tr('未能保存问题，请检查本机可用空间。')); }
    onStart?.(session, linked?.id);
    showToast?.(tr('正在采集日志与性能，请在设备上复现问题。'));
    const saved = await waitForFinish(api, 'reproduction:' + session.id,
      () => api.reproductionOpen({ id:session.id }), args.durationMs + 120000);
    if (saved.unsaved || saved.id !== session.id || saved.retestOf !== args.retestOf)
      throw Error(tr('复测证据不足或条件不同，请在后台活动中核对。'));
    const review = await api.reproductionReview(session.id);
    if (!review?.ok || review.now?.id !== session.id) throw Error(review?.error || tr('证据读取失败。'));
    showToast?.(verificationNotice(review, args));
  } catch (error) { showToast?.(error.message); }
}
