import { Activity, Loader2, Square } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';

export default function AutoReproductionControl({ auto, theme, disabled, canStart, onStart, onStop, onView }) {
  useLocale();
  const running = auto.phase !== 'idle';
  const stage = { starting: tr('正在准备'), monitoring: tr('等待异常'), capturing: tr('正在采集异常后证据'), saving: tr('正在保存'), stopping: tr('正在保存') }[auto.phase];
  const button = `inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs disabled:opacity-40 ${theme.button.secondary}`;
  return <section aria-label={tr('自动留证')} className="space-y-2 rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="inline-flex items-center gap-1.5 text-sm font-semibold"><Activity size={15} aria-hidden="true" />{tr('自动留证')}</h4>
      {running && <span role="status" className="rounded-md border border-emerald-500/30 px-2 py-0.5 text-xs">{stage}</span>}
    </div>
    <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('发现崩溃、应用无响应或持续性能异常时，保存前 30 秒和后 15 秒的设备日志与性能数据。仅保存在本机，不录屏、不上传。')}</p>
    {!running && <p className={`text-[11px] leading-5 ${theme.textMuted}`}>{tr('一次监测最多 30 分钟或保存 10 条证据；窗口关闭后继续，应用重启后需重新开启。')}</p>}
    {running && <p className={`break-all text-xs ${theme.textMuted}`}>{tr('监测目标：{0}', { 0: auto.deviceId })}</p>}
    {auto.error && <p role="alert" className="break-words text-xs leading-5 text-red-500">{auto.error}</p>}
    {!running && !auto.error && (auto.reason === 'limit' || auto.reason === 'quota') && <p role="status" className={`text-xs ${theme.textMuted}`}>{tr('已达到本次自动留证上限。如需继续，请重新开启。')}</p>}
    <div className="flex flex-wrap items-center gap-2">
      {running ? <button type="button" className={button} disabled={disabled || auto.phase === 'stopping'} onClick={onStop}>
        {auto.phase === 'stopping' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Square size={13} aria-hidden="true" />}{tr('停止自动留证')}</button>
        : <button type="button" disabled={disabled || !canStart} className={button} onClick={onStart}>{tr('开启自动留证')}</button>}
      {auto.lastSessionId && <button type="button" disabled={disabled} className={button} onClick={() => onView(auto.lastSessionId)}>{tr('查看最近一次留证')}</button>}
      {auto.count > 0 && <span className={`text-[11px] ${theme.textMuted}`}>{tr('已保存 {0} 条异常证据', { 0: auto.count })}</span>}
    </div>
  </section>;
}
