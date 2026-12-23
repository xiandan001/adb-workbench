import { useEffect, useRef, useState } from 'react';
import { CircleAlert, Info, Loader2, Plug, Unplug } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { ipControlError, mergeIpRead, readEndpoint, saveEndpoint, validateModeEndpoint, IP_CONTROL_MODES } from '../shared/ipControlModel.js';
import { appendIpSendHistory } from '../shared/ipControlCommands.js';
import SerialDivider from './SerialDivider';
import IpControlComposer from './IpControlComposer.jsx';
import IpControlTraffic from './IpControlTraffic.jsx';
import IpControlHistory from './IpControlHistory.jsx';
import AiContextButton from './AiContextButton.jsx';
import './SerialDesk.css';

const modeName = mode => mode === 'tcp-server' ? tr('TCP Server') : mode === 'udp' ? tr('UDP') : tr('TCP Client');
const displayAddress = (host, port) => host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
const activeStatuses = new Set(['connected', 'connecting', 'listening', 'ready']);

export default function IpControlPanel({ theme, isDark, showToast, active = true, api = window.electronAPI, secondary, onSummary, onCreateFlow }) {
  useLocale();
  const [endpoints, setEndpoints] = useState(() => Object.fromEntries(IP_CONTROL_MODES.map(mode => [mode, readEndpoint(undefined, mode)])));
  const [selectedMode, setSelectedMode] = useState('tcp-client'), [view, setView] = useState(null);
  const [action, setAction] = useState(''), [commandRevision, setCommandRevision] = useState(0), [commandWarning, setCommandWarning] = useState(false);
  const [error, setError] = useState(''), [readError, setReadError] = useState(''), [prefError, setPrefError] = useState(false);
  const [dismissedError, setDismissedError] = useState(''), [invalidField, setInvalidField] = useState('');
  const hostInput = useRef(null), portInput = useRef(null), localInput = useRef(null);
  const owner = useRef(null), lock = useRef(null), refresh = useRef(null), resetRecords = useRef(null);
  const activeRef = useRef(active);
  const polling = useRef(null);
  const [autoReconnect, setAutoReconnect] = useState(false);
  const [maximized, maximize] = useState(false);
  const reconnecting = view?.reconnecting === true;
  const live = activeStatuses.has(view?.status) || reconnecting;
  const mode = live && IP_CONTROL_MODES.includes(view.mode) ? view.mode : selectedMode;
  const server = mode === 'tcp-server', udp = mode === 'udp', endpoint = endpoints[mode];
  useEffect(() => {
    activeRef.current = active;
    polling.current?.();
  }, [active]);
  useEffect(() => {
    const token = {}; owner.current = token; let current = null, inFlight, generation = 0;
    let timer, interval, wakes = 0;
    const schedule = ms => {
      if (!activeRef.current || document.hidden) {
        clearInterval(timer); interval = null;
        return;
      }
      if (interval === ms) return;
      clearInterval(timer); interval = ms; timer = setInterval(poll, ms);
    };
    const poll = () => {
      if (owner.current !== token || !activeRef.current || document.hidden) return;
      if (inFlight) return inFlight;
      const ticket = generation, startWakes = wakes, valid = () => owner.current === token && ticket === generation;
      inFlight = (async () => {
        try {
          if (!api?.ipControlRead) { setReadError('UNAVAILABLE'); return; }
          let replace = !current || current.hasMore;
          let result = await api.ipControlRead(replace ? {} : { after: current.nextAfter, sessionId: current.sessionId, recordEpoch: current.recordEpoch ?? 0,
            ...(Number.isSafeInteger(current.transactionRevision) && { transactionRevision: current.transactionRevision, wakeOnChange: Boolean(api.onIpControlViewChanged) }) });
          if (!valid()) return;
          if (result?.code === 'INVALID_CURSOR') {
            replace = true; result = await api.ipControlRead({});
            if (!valid()) return;
          }
          if (!result?.ok) { setReadError(result?.code || 'UNAVAILABLE'); return; }
          current = mergeIpRead(current, result, replace);
          const quiet = api.onIpControlViewChanged && !replace && !result.entries.length && result.transactions === undefined;
          schedule(wakes !== startWakes || current.hasMore || current.status === 'connecting' ? 350 : quiet || !activeStatuses.has(current.status) ? 5000 : 350);
          if (activeStatuses.has(current.status) && IP_CONTROL_MODES.includes(current.mode)) setSelectedMode(current.mode);
          setReadError(''); setView(current);
        } catch { if (valid()) setReadError('UNAVAILABLE'); }
      })().finally(() => { if (valid()) inFlight = null; });
      return inFlight;
    };
    resetRecords.current = (ref, epoch) => {
      if (owner.current !== token || current?.sessionId !== ref.sessionId || (current.recordEpoch ?? 0) !== ref.recordEpoch ||
        !Number.isSafeInteger(epoch) || epoch <= ref.recordEpoch) return;
      generation++; inFlight = null;
      current = { ...current, recordEpoch: epoch, entries: [], transactions: [], dropped: 0, omitted: false, firstId: 0, lastId: 0, nextAfter: 0, hasMore: false };
      setView(current); void poll();
    };
    refresh.current = poll;
    const visibility = () => { schedule(350); if (activeRef.current && !document.hidden) void poll(); };
    polling.current = visibility; visibility();
    const stopWake = api?.onIpControlViewChanged?.(() => { if (owner.current === token && activeRef.current && !document.hidden) { wakes++; schedule(350); void poll(); } });
    document.addEventListener('visibilitychange', visibility);
    return () => { owner.current = null; lock.current = null; refresh.current = null; polling.current = null; resetRecords.current = null; clearInterval(timer); stopWake?.(); document.removeEventListener('visibilitychange', visibility); };
  }, [api]);

  const connecting = view?.status === 'connecting' || action === 'connect';
  const canSend = !reconnecting && (udp ? view?.status === 'ready' : view?.status === 'connected' && (!server || Boolean(view.peerId)));
  const busy = Boolean(action), unavailable = !view || Boolean(readError);
  const shown = live ? { host: view.host, port: String(view.port), localPort: String(view.localPort ?? 0) } : endpoint;
  const viewErrorKey = view ? `${view.sessionId}:${view.code}` : '';
  const relevant = (view?.mode || 'tcp-client') === mode;
  const message = ipControlError(readError || error || (relevant && viewErrorKey !== dismissedError ? view?.code : '') || '');
  const entries = relevant ? view?.entries || [] : [];
  const label = reconnecting ? tr('重连中 {0}/5',{0:view.reconnectAttempt}) : connecting ? tr('连接中') : view?.status === 'listening' ? tr('等待客户端') : view?.status === 'ready' ? tr('UDP 就绪') : view?.status === 'connected' ? tr('已连接') : server || udp ? tr('未启用') : tr('未连接');
  const activeLabel = canSend ? 'text-emerald-500' : connecting || view?.status === 'listening' ? 'text-amber-500' : theme.textMuted;
  const field = 'wb-field w-full min-w-0 tabular-nums';

  const summary = shown.host && shown.port ? displayAddress(shown.host, shown.port) : modeName(mode);
  useEffect(() => {
    if (active) onSummary?.(summary, view?.status);
  }, [active, summary, onSummary, view?.status]);

  function edit(key, value) {
    setEndpoints(current => ({ ...current, [mode]: { ...current[mode], [key]: value } })); setError(''); setInvalidField(''); setDismissedError(viewErrorKey);
  }
  function remember() {
    if (!live && !validateModeEndpoint(mode, endpoint)) setPrefError(!saveEndpoint(endpoint, undefined, mode));
  }
  function changeMode(next) {
    if (live || busy || !IP_CONTROL_MODES.includes(next)) return;
    setSelectedMode(next); setPrefError(false); setInvalidField(''); setError(''); setDismissedError(viewErrorKey);
  }
  function connectHistory(entry) {
    if (!IP_CONTROL_MODES.includes(entry.mode)) return false;
    const fields = { host: entry.host, port: String(entry.port), ...(entry.mode === 'udp' ? { localPort: String(entry.localPort ?? 0) } : {}) };
    return startEndpoint(entry.mode, fields, true);
  }
  async function invoke(kind, operation) {
    if (!owner.current || lock.current && !(kind === 'disconnect' && lock.current.kind === 'connect')) return;
    const request = { kind }, token = owner.current; lock.current = request; setAction(kind); setError(''); setInvalidField('');
    try {
      const result = await operation();
      if (owner.current !== token || lock.current !== request) return;
      if (!result?.ok) setError(result?.code || 'SOCKET_ERROR');
      await refresh.current?.();
      return Boolean(result?.ok);
    } catch { if (owner.current === token && lock.current === request) setError('UNAVAILABLE'); }
    finally { if (owner.current === token && lock.current === request) { lock.current = null; setAction(''); } }
  }
  function startEndpoint(kind, fields, fromHistory = false) {
    if (!owner.current || !activeRef.current || live || busy || unavailable || lock.current) return false;
    const code = validateModeEndpoint(kind, fields);
    if (code) { setError(code); setInvalidField(code); (code === 'INVALID_IP' ? hostInput : code === 'INVALID_LOCAL_PORT' ? localInput : portInput).current?.focus(); return false; }
    if (fromHistory) {
      setSelectedMode(kind);
      setEndpoints(current => ({ ...current, [kind]: fields }));
    }
    const target = { mode: kind, host: fields.host.trim(), port: Number(fields.port), ...(kind === 'udp' ? { localPort: Number(fields.localPort || 0) } : {}) };
    setPrefError(!saveEndpoint(fields, undefined, kind)); setDismissedError(viewErrorKey);
    void invoke('connect', () => api.ipControlConnect({ ...target, ...(autoReconnect && {autoReconnect:true}) })); return true;
  }
  function connect(event) {
    event.preventDefault(); startEndpoint(mode, endpoint);
  }
  async function send(hex, { repeating = false } = {}) {
    if (!activeRef.current || !canSend || !view.sessionId || busy || view.sending || unavailable) return false;
    const target = { mode, host: server ? view.peerHost : view.host, port: server ? view.peerPort : view.port, hex };
    const ownerToken = owner.current;
    return invoke('send', async () => {
      const result = await api.ipControlSend({ sessionId: view.sessionId, hex, ...(server ? { peerId: view.peerId } : {}) });
      if (result?.ok && !repeating) {
        try { appendIpSendHistory(target); if (ownerToken === owner.current) { setCommandRevision(n => n + 1); setCommandWarning(false); } }
        catch { if (ownerToken === owner.current) setCommandWarning(true); }
      }
      return result;
    });
  }
  return <div data-ip-control-desk className="serial-main serial-desk min-w-0">
    <section aria-label={tr('网络模式')} className={`serial-connection-bar space-y-3 rounded-xl border border-slate-400/20 px-3 py-2.5 ${theme.card}`}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <div role="group" aria-label={tr('网络模式')} className="serial-mode-switch inline-flex max-w-full flex-wrap gap-1 rounded-lg bg-[var(--control-hover)] p-1">{IP_CONTROL_MODES.map(item => <button type="button" key={item} disabled={live || busy} aria-pressed={mode === item} onClick={() => changeMode(item)} className="wb-btn wb-compact wb-ghost">{modeName(item)}</button>)}</div>
        <span role="status" className={`inline-flex min-w-0 items-center gap-1.5 rounded-full border border-current/15 px-2.5 py-1 text-xs ${activeLabel}`}><span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />{label}</span>
        {live && server && <span className="text-xs">{tr('在线客户端')} {view.peerId ? '1/1' : '0/1'}</span>}
        {live && server && view.peerHost && <span className={`min-w-0 break-all font-mono text-xs ${theme.textMuted}`}>{tr('当前客户端：{0}', { 0: displayAddress(view.peerHost, view.peerPort) })}</span>}
        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
          <IpControlHistory compact active={active} theme={theme} locked={live || busy || unavailable} revision={view?.historyRevision ?? 0} modeName={modeName} displayAddress={displayAddress} onConnect={connectHistory} />
          <details className="serial-connection-info relative">
            <summary className="wb-btn wb-compact list-none [&::-webkit-details-marker]:hidden"><Info size={14} aria-hidden="true" />{tr('连接说明')}</summary>
            <div className={`serial-connection-tip space-y-1 rounded-xl border p-3 text-xs leading-5 shadow-lg ${theme.card} ${theme.textMuted}`}>
              <p>{server ? tr('默认仅允许本机连接；需要局域网客户端时，请填写本机的局域网 IP。') : udp ? tr('每次发送一个数据报。就绪只表示本机已打开 UDP，不能确认对端在线。') : tr('通过网络直接收发十六进制字节，无需连接串口。')}</p>
              {live && <p>{tr('当前会话使用中，请先停止再切换模式。')}</p>}
              {udp && !live && <p>{tr('本地端口填 0 或留空将自动分配。')}</p>}
            </div>
          </details>
        </div>
      </div>
      <form noValidate onSubmit={connect} className="serial-ip-line flex flex-wrap items-end gap-2.5">
        <label className="min-w-0 flex-1 basis-48 space-y-1"><span className={`block text-xs ${theme.textMuted}`}>{server ? tr('本机监听 IP') : tr('远端 IP')}</span><input ref={hostInput} value={shown.host} onChange={e => edit('host', e.target.value)} onBlur={remember} maxLength={64} spellCheck={false} autoComplete="off" disabled={live || busy} aria-invalid={invalidField === 'INVALID_IP'} className={field} /></label>
        <label className="min-w-24 basis-28 space-y-1"><span className={`block text-xs ${theme.textMuted}`}>{server ? tr('监听端口') : tr('远端端口')}</span><input ref={portInput} value={shown.port} onChange={e => edit('port', e.target.value)} onBlur={remember} inputMode="numeric" autoComplete="off" disabled={live || busy} aria-invalid={invalidField === 'INVALID_PORT'} className={field} /></label>
        {udp && <label className="min-w-24 basis-28 space-y-1"><span className={`block text-xs ${theme.textMuted}`}>{tr('本地端口')}</span><input ref={localInput} value={shown.localPort} onChange={e => edit('localPort', e.target.value)} onBlur={remember} inputMode="numeric" placeholder="0" disabled={live || busy} aria-invalid={invalidField === 'INVALID_LOCAL_PORT'} className={field} /></label>}
        {live || connecting ? <button type="button" disabled={!view?.sessionId || !live || action === 'disconnect'} onClick={() => void invoke('disconnect', () => api.ipControlDisconnect({ sessionId: view.sessionId }))} className="wb-btn">{connecting ? <Loader2 size={16} className="animate-spin" /> : <Unplug size={16} />}{reconnecting ? tr('停止重连') : connecting ? tr('取消连接') : server ? tr('停止监听') : udp ? tr('停止 UDP') : tr('断开连接')}</button>
          : <button type="submit" disabled={busy || unavailable} className="wb-btn wb-primary"><Plug size={16} />{server ? tr('开始监听') : udp ? tr('启用 UDP') : tr('连接')}</button>}
        <button type="button" role="switch" aria-checked={live ? Boolean(view?.autoReconnect || reconnecting) : autoReconnect}
          className="serial-retry" disabled={live || busy} title={tr('仅在意外断开时重试，不会重新发送数据')}
          onClick={() => setAutoReconnect(value => !value)}>{tr('自动重连')}</button>
      </form>
      {message && <p role="alert" className={`flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs leading-5 ${isDark ? 'text-amber-300' : 'text-amber-800'}`}><CircleAlert size={15} className="mt-0.5 shrink-0" />{message}</p>}
      {prefError && <p role="status" className={`text-xs ${theme.textMuted}`}>{tr('仅本次使用此地址，未能保存到本机。')}</p>}
    </section>
    <section aria-label={tr('协议应答台')} className="serial-desk-layout" data-maximized={maximized}>
      <div className="ip-control-composer min-w-0 space-y-2">
        <IpControlComposer sessionKey={JSON.stringify([mode,view?.sessionId,view?.peerId])} connected={canSend && !unavailable}
          targetLabel={displayAddress((server ? view?.peerHost : shown.host) || '',server ? view?.peerPort : shown.port)} active={active && !maximized} theme={theme} isDark={isDark} showToast={showToast} mode={mode} canSend={canSend && !busy && !unavailable} sending={action === 'send' || view?.sending}
          sendBlockedReason={unavailable ? ipControlError(readError || 'UNAVAILABLE') : server && view?.status === 'listening' ? ipControlError('NO_PEER') : ''}
          onSend={send} commandRevision={commandRevision} />
        {commandWarning && <p role="status" className="text-xs text-amber-600">{tr('网络数据已写入，但未能保存发送历史。')}</p>}
      </div>
      <SerialDivider mode="ip-control" />
      <IpControlTraffic api={api} maximized={maximized} onMaximize={() => maximize(value => !value)}
        onCreateFlow={onCreateFlow && (rows=>onCreateFlow({rows,kind:'ip',target:view,mode}))} key={mode + ':' + (view?.sessionId || '') + ':' + (view?.recordEpoch ?? 0)} active={active} theme={theme} isDark={isDark} view={relevant ? view : null}
        entries={entries} omitted={relevant && view?.omitted} busy={busy || unavailable}
        extraActions={!secondary && <AiContextButton disabled={unavailable || !relevant || !view?.sessionId || !entries.length}
          context={{ reference: { kind: 'ip-control', sessionId: view?.sessionId || '' } }} />}
        onCleared={(ref, epoch) => resetRecords.current?.(ref, epoch)} showToast={showToast} />
    </section>
  </div>;
}
