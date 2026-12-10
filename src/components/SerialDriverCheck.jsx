import { useRef, useState } from 'react';
import { AlertTriangle, Cable, ChevronDown, Download, Loader2, RotateCw, ShieldCheck } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';

const statusText = () => ({
  ready: tr('驱动已安装，串口可用'),
  installed: tr('驱动已安装，尚无可用 COM 口'),
  missing: tr('未安装 FTDI 驱动'),
  partial: tr('FTDI 驱动不完整'),
  problem: tr('FTDI 设备或驱动异常'),
  'not-detected': tr('未检测到 FTDI 适配器'),
  unknown: tr('暂时无法确认驱动状态'),
  unsupported: tr('当前系统不支持安装串口驱动'),
});

const installError = code => ({
  'untrusted-package': tr('未通过签名或硬件匹配检查。请选择完整解压的原厂 FTDI 驱动包。'),
  'signature-check-unavailable': tr('Windows 暂时无法验证驱动签名，未安装驱动。'),
  busy: tr('请先断开两路串口并结束使用串口的任务，再安装驱动。'),
  'not-confirmed': tr('Windows 未确认驱动已经生效。请重插适配器后重新检测。'),
})[code] || tr('未能安装串口驱动，请重新检测后再试。');

export default function SerialDriverCheck({ theme, isDark, blocked, onRefreshPorts }) {
  useLocale();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState(null);
  const [pending, setPending] = useState('');
  const [note, setNote] = useState(null);
  const lock = useRef(false);
  const state = status?.state;
  const ready = state === 'ready' || state === 'installed';
  const needsAttention = ['missing', 'partial', 'problem', 'unknown'].includes(state);
  const label = pending === 'check' ? tr('正在检测驱动…') : pending === 'install' ? tr('正在安装串口驱动…')
    : statusText()[state] || tr('尚未检测');
  const actionClass = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-emerald-500 disabled:cursor-not-allowed disabled:opacity-50';
  const secondary = `${actionClass} ${theme.button.secondary}`;

  async function read() {
    if (lock.current) return;
    lock.current = true;
    setPending('check');
    setNote(null);
    try {
      const result = await window.electronAPI?.serialDriverStatus?.();
      setStatus(result?.success ? result : { state: 'unknown' });
    } catch { setStatus({ state: 'unknown' }); }
    finally { lock.current = false; setPending(''); }
  }

  async function install() {
    if (lock.current || blocked || !status?.canInstall) return;
    lock.current = true;
    setPending('install');
    setNote(null);
    try {
      const result = await window.electronAPI?.serialDriverInstall?.();
      if (result?.status?.success) setStatus(result.status);
      if (result?.success || result?.status?.success) onRefreshPorts?.();
      if (result?.success) setNote({ text: result.restartRequired
        ? tr('驱动包已处理。请按 Windows 提示重启电脑后重新检测。')
        : tr('Windows 已处理驱动包，已刷新检测状态。') });
      else if (result?.code !== 'cancelled') setNote({ error: true, text: installError(result?.code) });
    } catch { setNote({ error: true, text: installError() }); }
    finally { lock.current = false; setPending(''); }
  }

  return <section data-serial-driver-check className={`min-w-0 rounded-lg border border-slate-400/20 ${theme.text}`}>
    <button type="button" aria-expanded={open} onClick={() => {
      setOpen(!open);
      if (!open && !status && !pending) void read();
    }} className="flex w-full min-w-0 flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-emerald-500">
      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-emerald-500/10 text-emerald-500"><Cable size={15} aria-hidden="true" /></span>
      <span className="text-sm font-semibold">{tr('串口驱动检测')}</span>
      <span role="status" className={`inline-flex min-w-0 flex-wrap items-center gap-1.5 text-xs ${ready ? (isDark ? 'text-emerald-300' : 'text-emerald-800') :
        needsAttention ? (isDark ? 'text-amber-300' : 'text-amber-800') : theme.textMuted}`}>
        {pending ? <Loader2 size={13} className="motion-safe:animate-spin" aria-hidden="true" /> : ready
          ? <ShieldCheck size={13} aria-hidden="true" /> : needsAttention && <AlertTriangle size={13} aria-hidden="true" />}
        {label}
      </span>
      <ChevronDown size={15} className={`ml-auto shrink-0 ${theme.textMuted} ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
    </button>
    {open && <div className="grid gap-3 border-t border-slate-400/20 px-3 py-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-start">
      <div className="min-w-0 space-y-1.5">
        <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('检测 Windows 中的 FTDI USB 转串口驱动。安装或重装需选择完整解压的原厂签名驱动包。')}</p>
        {state === 'not-detected' && <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('连接适配器或更换 USB 口后重新检测。')}</p>}
        {Boolean(status?.ports?.length) && <p className="flex flex-wrap items-center gap-1.5 text-xs">
          {tr('可用串口')}{status.ports.map(port => <code key={port} className="rounded bg-slate-400/10 px-1.5 py-0.5">{port}</code>)}
        </p>}
        {Boolean(status?.packages?.length) && <p className={`break-words text-xs ${theme.textMuted}`}>
          {status.packages.map(pkg => [pkg.name, pkg.version].filter(Boolean).join(' ')).join(' · ')}
        </p>}
        {status?.problemCodes?.includes(28) && <p className={`text-xs ${isDark ? 'text-amber-300' : 'text-amber-800'}`}>{tr('Windows 错误 28：已识别到 USB 设备，但缺少驱动。')}</p>}
        {blocked && status?.canInstall && <p className={`text-xs ${theme.textMuted}`}>{installError('busy')}</p>}
        {note && <p role={note.error ? 'alert' : 'status'} className={`break-words text-xs ${note.error ? (isDark ? 'text-amber-300' : 'text-amber-800') : theme.textMuted}`}>{note.text}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={secondary} disabled={Boolean(pending)} onClick={() => void read()}><RotateCw size={13} aria-hidden="true" />{tr('重新检测')}</button>
        {status?.canInstall && <button type="button" className={`${actionClass} ${theme.button.primary}`} disabled={Boolean(pending) || blocked}
          onClick={() => void install()}><Download size={13} aria-hidden="true" />{status.installed ? tr('重新安装驱动') : tr('安装驱动')}</button>}
      </div>
    </div>}
  </section>;
}
