import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, Loader2, Plug, RefreshCw, Unplug } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { defaultSerialPreferences, readSerialPreferences } from '../shared/serialSettings.js';
import { isDarkTheme } from '../shared/theme.js';
import { createTaskSerialConnection, taskSerialCanConnect, taskSerialCanDisconnect } from '../shared/taskSerialConnection.js';
import SelectMenu from './SelectMenu.jsx';

const CONNECTION_POLL_MS = 2000;

function initialConfig() {
  try { return { config: readSerialPreferences().config, error: '' }; }
  catch (error) { return { config: defaultSerialPreferences().config, error: error.message }; }
}

export default function TaskSerialConnection({ theme, onConnectionChange, onOpenSerial, disabled = false, onBusyChange, stationSerial }) {
  useLocale();
  const id = useId();
  const [baseline] = useState(initialConfig);
  const [baud, setBaud] = useState(() => String(baseline.config.baudRate));
  const [path, setPath] = useState('');
  const [stationDraft, setStationDraft] = useState('');
  const [state, setState] = useState({ ports: [] });
  const controller = useRef(null), callbacks = useRef({ onConnectionChange, onBusyChange });
  useEffect(() => { callbacks.current = { onConnectionChange, onBusyChange }; }, [onConnectionChange, onBusyChange]);
  useEffect(() => {
    const instance = createTaskSerialConnection({ api: window.electronAPI, onState: setState,
      onConnectionChange: connection => callbacks.current.onConnectionChange?.(connection), onBusyChange: busy => callbacks.current.onBusyChange?.(busy) });
    controller.current = instance;
    void instance.refresh();
    const page = globalThis.document;
    let timer;
    const schedule = () => {
      clearInterval(timer);
      if (!page?.hidden) timer = setInterval(() => { void instance.readStatus(); }, CONNECTION_POLL_MS);
    };
    const visibility = () => {
      schedule();
      if (!page.hidden) void instance.readStatus();
    };
    schedule();
    page?.addEventListener?.('visibilitychange', visibility);
    return () => { clearInterval(timer); page?.removeEventListener?.('visibilitychange', visibility); controller.current = null; instance.dispose(); };
  }, []);

  const { connection, ports, refreshing, pending, statusError, listError, actionError } = state;
  const connected = connection?.status === 'connected';
  const locked = disabled || Boolean(pending) || Boolean(connection?.busy) || Boolean(statusError);
  const canEdit = taskSerialCanConnect(connection);
  const baudValid = /^\d+$/.test(baud) && Number(baud) >= 1 && Number(baud) <= 4000000;
  const usablePath = ports.some(port => port.path === path);
  const stationUsable = stationSerial && ports.some(port => port.path === stationSerial.path);
  const stationSignature = stationSerial ? JSON.stringify([stationSerial.path, stationSerial.config]) : '';
  const stationConfig = stationDraft === stationSignature && stationSerial?.path === path ? stationSerial.config : baseline.config;
  const options = ports.map(port => ({ value: port.path, label: [port.path, port.friendlyName || port.manufacturer].filter(Boolean).join(' · ') }));
  if (path && !usablePath) options.unshift({ value: path, label: tr('{0} · 当前未发现', { 0: path }), disabled: true });
  const status = pending === 'connect' || connection?.status === 'connecting' ? tr('连接中…') :
    pending === 'disconnect' || connection?.status === 'disconnecting' ? tr('断开中…') :
      statusError || connection?.status === 'error' ? tr('连接错误') : connected ? tr('已连接') :
        connection ? tr('未连接') : tr('正在读取状态…');
  const button = 'inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40';
  const field = `min-h-10 w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50 ${theme.input}`;
  const error = actionError || statusError || listError || baseline.error;
  return <section data-task-serial-connection tabIndex={-1} aria-labelledby={`${id}-title`} className={`min-w-0 space-y-3 rounded-xl border p-3.5 focus-visible:outline-2 focus-visible:outline-emerald-500 ${theme.input}`}>
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2"><Plug size={16} className="text-emerald-500" aria-hidden="true" /><h3 id={`${id}-title`} className="font-semibold">{tr('RS232 串口目标')}</h3></div>
      <span role="status" className={`flex flex-wrap items-center gap-2 text-xs ${theme.textMuted}`}>
        <span className={`rounded-md px-2 py-1 font-medium ${connected && !statusError && !pending ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' : 'bg-slate-400/10'}`}>{status}</span>
        {connected && <span>{tr('串口：{0} · {1} 波特', { 0: connection.path, 1: connection.baudRate })}</span>}
      </span>
    </header>
    <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('与 RS232 调试共用连接；连接或断开不会运行任务。')}</p>
    <div className="flex min-w-0 flex-wrap items-end gap-2">
      {!connected && <>
        <div className="min-w-0 flex-1 basis-48 space-y-1 text-xs">
          <label htmlFor={`${id}-port`}>{tr('串口')}</label>
          <SelectMenu id={`${id}-port`} ariaLabel={tr('串口')} isDark={isDarkTheme(theme)} disabled={locked || !canEdit || refreshing}
            value={path} options={options} onChange={value => { setPath(value); setStationDraft(''); }} placeholder={tr('请选择串口')} emptyText={tr('未发现串口，请连接串口线并检查驱动')} />
        </div>
        <div className="w-32 space-y-1 text-xs">
          <label htmlFor={`${id}-baud`}>{tr('波特率')}</label>
          <input id={`${id}-baud`} aria-label={tr('波特率')} type="number" min="1" max="4000000" step="1" className={field} value={baud}
            disabled={locked || !canEdit} onChange={event => setBaud(event.target.value)} />
        </div>
      </>}
      <button type="button" aria-label={tr('刷新串口列表')} title={tr('刷新串口列表')} className={`${button} ${theme.button.secondary}`} disabled={disabled || refreshing || Boolean(pending)} onClick={() => { void controller.current?.refresh(); }}>
        <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} aria-hidden="true" />
      </button>
      <button type="button" className={`${button} ${connected ? theme.button.secondary : theme.button.primary}`} disabled={locked || (connected ? !taskSerialCanDisconnect(connection) :
        !canEdit || refreshing || Boolean(listError) || !usablePath || !baudValid)} onClick={() => {
        if (connected) void controller.current?.disconnect();
        else void controller.current?.connect(path, { ...stationConfig, baudRate: Number(baud) });
      }}>
        {pending ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : connected ? <Unplug size={15} aria-hidden="true" /> : <Plug size={15} aria-hidden="true" />}
        {connected ? tr('断开串口') : tr('连接串口')}
      </button>
      {!connected && stationUsable && <button type="button" disabled={locked || !canEdit || refreshing} className={`${button} ${theme.button.secondary}`} onClick={() => {
        setStationDraft(stationSignature); setPath(stationSerial.path); setBaud(String(stationSerial.config.baudRate));
      }}>{tr('填入工位串口参数')}</button>}
      {onOpenSerial && <button type="button" className={`${button} ${theme.button.secondary}`} disabled={disabled || Boolean(pending)} onClick={onOpenSerial}>
        <ArrowUpRight size={15} aria-hidden="true" />{tr('高级连接参数')}
      </button>}
    </div>
    {connection?.busy && <p className="text-xs text-amber-500" role="status">{tr('RS232 正被占用')}</p>}
    {!connected && canEdit && !refreshing && !ports.length && !listError && <p className={`text-xs ${theme.textMuted}`}>{tr('未发现串口，请连接串口线并检查驱动')}</p>}
    {!connected && !baudValid && <p className="text-xs text-amber-500" role="status">{tr('请输入 1–4000000 的整数波特率，实际支持范围取决于驱动。')}</p>}
    {error && <p className="break-words text-xs text-red-500" role="alert">{error}</p>}
  </section>;
}
