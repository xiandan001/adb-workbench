import { RotateCcw, FileText, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

export default function DeviceMirrorStatus({ session, device, theme, onRetry, onDiagnostics, onDismiss }) {
  useLocale();
  if (!session || session.deviceId !== device.id || Number.isSafeInteger(device.generation) && session.generation !== device.generation) return null;
  const abnormalExit = session.phase === 'exited' && (
    (session.exitCode != null && session.exitCode !== 0) ||
    (session.reason && !['NONE', 'CLEAN_EXIT', 'WINDOW_CLOSED', 'USER_STOP'].includes(session.reason))
  );
  if (session.phase !== 'failed' && !abnormalExit) return null;
  const retryFailed = session.globalFallback && session.readiness === 'none';
  const online = device.status === 'device';
  const button = `inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs disabled:opacity-40 ${theme.button.secondary}`;
  return <section aria-label={tr('投屏会话')} className="mb-3 space-y-2 rounded-lg border border-red-500/25 bg-red-500/5 px-3 py-2.5 text-xs">
    <div className="flex items-start justify-between gap-2">
      <p role="status" className="min-w-0 break-words text-red-500">
        {retryFailed ? tr('已使用全局设置重试，投屏仍未能启动。') : tr('投屏已异常结束')}{session.exitCode != null && tr(' · 退出码 {0}', { 0: session.exitCode })}
      </p>
      {onDismiss && <button type="button" onClick={() => onDismiss(session.id)} aria-label={tr('收起')} title={tr('收起')} className={`${button} -my-1.5 shrink-0`}><X size={14} aria-hidden="true" /></button>}
    </div>
    <div className="flex flex-wrap gap-2">
      {onRetry && <button type="button" disabled={!online} onClick={() => onRetry(retryFailed ? 'global' : 'remembered')} className={button}><RotateCcw size={13} />{tr('重试投屏')}</button>}
      {onRetry && !retryFailed && ['saved', 'available', 'error'].includes(session.profileStatus) && <button type="button" disabled={!online} onClick={() => onRetry('global')} className={button}>{tr('使用全局设置重试')}</button>}
      {onDiagnostics && <button type="button" onClick={onDiagnostics} className={button}><FileText size={13} />{tr('查看全局诊断')}</button>}
    </div>
  </section>;
}
