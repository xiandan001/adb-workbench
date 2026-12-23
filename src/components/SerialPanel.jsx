import { tr, useLocale } from '../shared/i18n';
import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react';
import { Cable, Network, TerminalSquare } from 'lucide-react';
import SerialSessions from './SerialSessions';
import SerialDivider from './SerialDivider';
import SerialConnectionSettings from './SerialConnectionSettings';
import SerialDriverCheck from './SerialDriverCheck';
import SerialDataView from './SerialDataView';
import SerialSendPanel from './SerialSendPanel';
import SerialSelfCheck, { SerialSelfCheckButton } from './SerialSelfCheck.jsx';
import AiContextButton from './AiContextButton';
import { appendSerialHistory, defaultSerialPreferences, normalizePreferences, readSerialHistory, readSerialPreferences, saveSerialPreferences } from '../shared/serialSettings';
import { applySerialWorkspaceDelta, applySerialWorkspaceSnapshot, createSerialDiscovery, emptySerialWorkspaces, readSerialWorkspace, reconcileSerialSendReceipt, SERIAL_WORKSPACES, updateSerialWorkspace } from '../shared/serialWorkspace';
import { isDarkTheme } from '../shared/theme';
import { readSerialTerminalStyle, saveSerialTerminalStyle } from '../shared/serialTerminalStyle';
import SerialSchemeControls from './SerialSchemeControls';
import { applyAndConnectSerialScheme, readSerialSchemeSelection, resetSerialSchemeSelection, saveSerialSchemeSelection } from '../shared/serialSchemeConnection';
import { confirmAppMessage } from '../shared/appMessageDialog';
import { effectiveProtocolMemoryScope } from '../shared/rs232ProtocolMemory.js';
import './WorkbenchTabs.css';
import './SerialDesk.css';

const SerialTerminal = lazy(() => import('./SerialTerminal'));
const IpControlPanel = memo(lazy(() => import('./IpControlPanel.jsx')));
// Keep drafts and scroll state mounted. The parent still collects every
// delta; hidden panes only need the latest snapshot when activated again.
const bothHidden = (previous, next) => !previous.active && !next.active;
const SendPane = memo(SerialSendPanel, bothHidden);
const RecordPane = memo(SerialDataView, bothHidden);
const WORKSPACE_LABELS = () => ({ rs232: tr("RS232调试"), terminal: tr("串口终端") });

function recentProtocolReplies({ entries = [], sessionId }) {
  const owner = sessionId || entries.at(-1)?.sessionId;
  return owner ? entries.slice(-200).filter(entry => entry.sessionId === owner && entry.direction === 'RX'
    && entry.kind === 'frame' && (entry.protocol === 'xbh' || entry.protocol === 'ab')).slice(-20).reverse().map(({ id, time, hex }) => ({ id, time, hex })) : [];
}
const STATUS_LABELS = () => ({ disconnected: tr("未连接"), connecting: tr("连接中"), connected: tr("已连接"), disconnecting: tr("断开中"), error: tr("连接错误") });

function initialSettings(channel) {
  let preferences = defaultSerialPreferences();
  let history = [];
  const workspace = channel ? {...channel.workspace} : readSerialWorkspace();
  const lastPorts = {};
  if (!channel) {
    try {
      for (const key of ['selectedPath','terminalSelectedPath']) {
        lastPorts[key] = localStorage.getItem('serial.last.' + key);
      }
    } catch { /* Port selection works without persistent storage. */ }
  }
  let terminalStyleError = '';
  let schemeSelectionError = '';
  const errors = [];
  let selectedSchemes = { version: 1, rs232: '', terminal: '', rs232Expanded: false, terminalExpanded: false };
  try { preferences = readSerialPreferences(); } catch (error) { errors.push(error.message); }
  try { history = readSerialHistory(); } catch (error) { errors.push(error.message); }
  try { selectedSchemes = readSerialSchemeSelection(); } catch (error) { schemeSelectionError = error.message; }
  try { workspace.terminal.style = readSerialTerminalStyle(); } catch (error) { terminalStyleError = error.message; }
  return { preferences, history, workspace, lastPorts, selectedSchemes, schemeSelectionError, terminalStyleError, error: errors.join('；') };
}

export function SerialPanel({ channel, active = true, api = window.electronAPI, sessionBar, onSummary, onCreateFlow, theme, showToast, worksetRequest, onWorksetContext, navigationRequest, onNavigationHandled }) {
  useLocale();
  const [settings] = useState(() => initialSettings(channel));
  const [retries, setRetries] = useState({});
  const [discovered, setDiscovered] = useState(false);
  const [maximized, maximize] = useState(false);
  const [preferences, setPreferences] = useState(settings.preferences);
  const [history, setHistory] = useState(settings.history);
  const [persistenceError, setPersistenceError] = useState(settings.error);
  const [schemeSelectionError, setSchemeSelectionError] = useState(settings.schemeSelectionError);
  const [terminalStyleError, setTerminalStyleError] = useState(settings.terminalStyleError);
  const [workspace, setWorkspace] = useState(settings.workspace);
  const [snapshots, setSnapshots] = useState(emptySerialWorkspaces);
  const [rs232Opened, setRs232Opened] = useState(workspace.mode === 'rs232');
  const [terminalOpened, setTerminalOpened] = useState(workspace.mode === 'terminal');
  const [ipControlOpened, setIpControlOpened] = useState(workspace.mode === 'ip-control');
  const [ports, setPorts] = useState([]);
  const [discoveryError, setDiscoveryError] = useState('');
  const [errors, setErrors] = useState({ rs232: '', terminal: '' });
  const [pending, setPending] = useState({ rs232: '', terminal: '' });
  const [selfCheck, setSelfCheck] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedSchemes, setSelectedSchemes] = useState(settings.selectedSchemes);
  const [worksetNotice, setWorksetNotice] = useState('');
  const handledWorkset = useRef('');
  const actionRef = useRef({ rs232: null, terminal: null });
  const aliveRef = useRef(false);
  const receiptCheck = useRef({ timer: null, receipt: null });
  const refreshRef = useRef(null);
  const snapshotRef = useRef(null);
  const preferencesRef = useRef(preferences);
  const isDark = isDarkTheme(theme);
  const ipControl = workspace.mode === 'ip-control';
  const mode = workspace.mode === 'terminal' ? 'terminal' : 'rs232';
  const snapshot = snapshots[mode];
  const currentPending = pending[mode];
  const error = errors[mode];
  const otherMode = mode === 'rs232' ? 'terminal' : 'rs232';
  const otherSnapshot = snapshots[otherMode];
  const selectedPath = mode === 'terminal' ? workspace.terminalSelectedPath : workspace.selectedPath;
  const config = mode === 'terminal' ? preferences.terminalConfig : preferences.config;
  const protocolMemoryScope = effectiveProtocolMemoryScope('rs232', selectedSchemes.rs232, preferences.schemes);

  const updateWorkspace = changes => {
    if (changes.mode === 'rs232') setRs232Opened(true);
    if (changes.mode === 'terminal') setTerminalOpened(true);
    if (changes.mode === 'ip-control') setIpControlOpened(true);
    if (channel) Object.assign(channel.workspace, changes);
    else updateSerialWorkspace(changes);
    setWorkspace(previous => ({ ...previous, ...changes }));
  };

  useEffect(() => {
    if (!worksetRequest?.requestId || handledWorkset.current === worksetRequest.requestId) return;
    handledWorkset.current = worksetRequest.requestId;
    setWorksetNotice('');
    const reference = worksetRequest.serial;
    if (!reference) return;
    const scheme = preferences.schemes?.find(item => item.id === reference.schemeId && item.workspace === reference.workspace);
    if (!scheme) { setWorksetNotice(''); setPersistenceError(tr('工作集中的串口方案已不存在，请重新选择方案；当前连接保持不变。')); return; }
    updateSerialWorkspace({ mode: scheme.workspace });
    setWorkspace(previous => ({ ...previous, mode: scheme.workspace }));
    if (scheme.workspace === 'rs232') setRs232Opened(true);
    if (scheme.workspace === 'terminal') setTerminalOpened(true);
    const nextSelection = { ...selectedSchemes, [scheme.workspace]: scheme.id };
    setSelectedSchemes(nextSelection);
    try { saveSerialSchemeSelection(nextSelection); setSchemeSelectionError(''); }
    catch (failure) { setSchemeSelectionError(failure.message); }
    setWorksetNotice(tr('已选中工作集的串口方案；仍需手动套用，当前 COM 和连接保持不变。'));
    onWorksetContext?.({ part: 'serial', value: { workspace: scheme.workspace, schemeId: scheme.id } });
  }, [worksetRequest, preferences.schemes, onWorksetContext, selectedSchemes]);

  useEffect(() => {
    const mode = navigationRequest?.mode;
    if (!['rs232', 'terminal', 'ip-control'].includes(mode)) return;
    updateSerialWorkspace({ mode });
    setWorkspace(previous => previous.mode === mode ? previous : { ...previous, mode });
    if (mode === 'rs232') setRs232Opened(true);
    if (mode === 'terminal') setTerminalOpened(true);
    if (mode === 'ip-control') setIpControlOpened(true);
    onNavigationHandled?.(current => current === navigationRequest ? null : current);
  }, [navigationRequest, onNavigationHandled]);

  const selectScheme = schemeId => {
    setWorksetNotice('');
    const next = { ...selectedSchemes, [mode]: schemeId };
    setSelectedSchemes(next);
    try { saveSerialSchemeSelection(next); setSchemeSelectionError(''); }
    catch (failure) { setSchemeSelectionError(failure.message); }
    onWorksetContext?.({ part: 'serial', value: schemeId ? { workspace: mode, schemeId } : null });
  };
  const retrySchemeSelection = () => {
    try { saveSerialSchemeSelection(selectedSchemes); setSchemeSelectionError(''); }
    catch (failure) { setSchemeSelectionError(failure.message); }
  };
  const changeSchemeExpanded = expanded => {
    const next = { ...selectedSchemes, [`${mode}Expanded`]: expanded };
    setSelectedSchemes(next);
    try { saveSerialSchemeSelection(next); setSchemeSelectionError(''); }
    catch (failure) { setSchemeSelectionError(failure.message); }
  };
  const resetSchemeSelection = async () => {
    if (!await confirmAppMessage({ type: 'warning', title: tr('重置连接方案选择'), message: tr('只重置方案选择，不删除方案、不改变 COM 或当前连接。'), confirmLabel: tr('重置选择') })) return;
    try { setSelectedSchemes(resetSerialSchemeSelection()); setSchemeSelectionError(''); onWorksetContext?.({ part: 'serial', value: null }); }
    catch (failure) { setSchemeSelectionError(failure.message); }
  };

  const changeTerminalSettings = changes => {
    if (Object.hasOwn(changes, 'style')) {
      try { saveSerialTerminalStyle(changes.style); setTerminalStyleError(''); }
      catch (failure) { setTerminalStyleError(tr("终端样式未能保存，已保留原样式：{0}", { 0: failure.message })); return false; }
    }
    updateWorkspace({ terminal: { ...workspace.terminal, ...changes } });
    return true;
  };

  useEffect(() => {
    aliveRef.current = true;
    const check = receiptCheck.current;
    let disposed = false;
    let timer;
    let subscriptionGeneration = 0;
    const snapshotPending = { rs232: null, terminal: null };
    const snapshotAgain = { rs232: false, terminal: false };
    if (!active) return () => { aliveRef.current = false; };
    const apply = value => { if (!disposed && value) setSnapshots(current => applySerialWorkspaceSnapshot(current, value)); };
    const fetchSnapshot = target => {
      if (disposed || document.hidden || !SERIAL_WORKSPACES.includes(target)) return;
      if (snapshotPending[target]) { snapshotAgain[target] = true; return snapshotPending[target]; }
      snapshotPending[target] = (async () => {
        try {
          if (!api?.serialSnapshot) throw new Error(tr("串口服务不可用，请使用桌面版本并重启后重试"));
          const result = await api.serialSnapshot({ workspace: target });
          if (!result?.success) throw new Error(result?.error || tr("读取串口状态失败"));
          if (result.snapshot?.workspace !== target) throw new Error(tr("串口状态来源不匹配，请重试"));
          apply(result.snapshot);
        } catch (failure) { if (!disposed) setErrors(current => ({ ...current, [target]: failure.message })); }
      })().finally(() => {
        snapshotPending[target] = null;
        if (snapshotAgain[target]) { snapshotAgain[target] = false; void fetchSnapshot(target); }
      });
      return snapshotPending[target];
    };
    const discovery = createSerialDiscovery({ list: async () => {
      if (!api?.serialListPorts) throw new Error(tr("串口服务不可用，请使用桌面版本"));
      return api.serialListPorts();
    }, onResult: result => {
      if (result.ports) {
        setDiscovered(true);
        setPorts(result.ports);
        setWorkspace(previous => {
          const picks = {};
          for (const field of ['selectedPath','terminalSelectedPath']) {
            if (previous[field]) continue;
            const port = result.ports.length === 1 ? result.ports[0] : result.ports.find(p => p.path === settings.lastPorts[field]);
            if (port) picks[field] = port.path;
          }
          if (!Object.keys(picks).length) return previous;
          if (channel) Object.assign(channel.workspace, picks);
          else updateSerialWorkspace(picks);
          return { ...previous, ...picks };
        });
      }
      setDiscoveryError(result.error);
    } });
    const refresh = async (manual = false) => {
      if (disposed || document.hidden) return;
      if (manual) setRefreshing(true);
      await discovery.refresh();
      if (!disposed && manual) setRefreshing(false);
    };
    const off = api?.onSerialChanged?.(delta => {
      if (disposed || document.hidden) return;
      setSnapshots(current => applySerialWorkspaceDelta(current, delta));
    });
    const syncVisibility = async () => {
      const generation = ++subscriptionGeneration;
      clearInterval(timer);
      const active = !document.hidden;
      if (active) { void refresh(); timer = setInterval(() => { void refresh(); }, 2000); }
      try {
        if (!api?.serialSubscribe) throw new Error(tr("串口服务不可用，请使用桌面版本"));
        const result = await api.serialSubscribe({ active });
        if (!disposed && generation === subscriptionGeneration && active) {
          if (!result?.success) throw new Error(result?.error || tr("串口状态订阅失败"));
          for (const target of SERIAL_WORKSPACES) {
            if (result.snapshots?.[target]?.workspace !== target) throw new Error(tr("串口状态来源不匹配，请重试"));
            apply(result.snapshots[target]);
          }
        }
      } catch (failure) { if (!disposed && active) setErrors({ rs232: failure.message, terminal: failure.message }); }
    };
    const focus = () => { if (!document.hidden) { void refresh(); SERIAL_WORKSPACES.forEach(target => { void fetchSnapshot(target); }); } };
    const refreshHistory = () => {
      if (disposed) return;
      try { setHistory(readSerialHistory()); } catch (failure) { setPersistenceError(failure.message); }
    };
    refreshRef.current = refresh;
    snapshotRef.current = fetchSnapshot;
    void syncVisibility();
    window.addEventListener('focus', focus);
    window.addEventListener('serial-history-changed', refreshHistory);
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      disposed = true;
      aliveRef.current = false;
      clearTimeout(check.timer); check.timer = null; check.receipt = null;
      subscriptionGeneration++;
      clearInterval(timer);
      discovery.dispose();
      off?.();
      window.removeEventListener('focus', focus);
      window.removeEventListener('serial-history-changed', refreshHistory);
      document.removeEventListener('visibilitychange', syncVisibility);
      refreshRef.current = null;
      snapshotRef.current = null;
      void api?.serialSubscribe?.({ active: false }).catch(() => {});
    };
  }, [api, active, channel, settings.lastPorts]);

  useEffect(() => {
    if (snapshots.rs232.needsSnapshot) void snapshotRef.current?.('rs232');
    if (snapshots.terminal.needsSnapshot) void snapshotRef.current?.('terminal');
  }, [snapshots.rs232.needsSnapshot, snapshots.rs232.revision, snapshots.terminal.needsSnapshot, snapshots.terminal.revision]);

  const changePreferences = changes => {
    let normalized;
    try { normalized = normalizePreferences({ ...preferencesRef.current, ...changes }); }
    catch (failure) { setPersistenceError(failure.message); return false; }
    preferencesRef.current = normalized;
    setPreferences(normalized);
    try { saveSerialPreferences(normalized); setPersistenceError(''); return true; }
    catch (failure) { setPersistenceError(tr("当前设置仅本次有效，未能保存：{0}", { 0: failure.message })); return false; }
  };

  const commitScheme = (value, terminalEnter) => {
    try {
      const next = saveSerialPreferences(normalizePreferences(value));
      preferencesRef.current = next;
      setPreferences(next);
      if (mode === 'terminal' && terminalEnter) updateWorkspace({ terminal: { ...workspace.terminal, enter: terminalEnter } });
      setPersistenceError('');
      return true;
    } catch (failure) { setPersistenceError(failure.message); return false; }
  };

  const act = async (target, kind, operation) => {
    if (actionRef.current[target] && !(kind === 'disconnect' && ['connect', 'send'].includes(actionRef.current[target].kind))) return null;
    const action = { kind };
    actionRef.current[target] = action;
    setPending(current => ({ ...current, [target]: kind }));
    setErrors(current => ({ ...current, [target]: '' }));
    try {
      const result = await operation();
      if (!aliveRef.current) return result;
      if (result?.snapshot) {
        if (result.snapshot.workspace !== target) throw new Error(tr("串口操作返回了不同来源的状态，请刷新后重试"));
        setSnapshots(current => applySerialWorkspaceSnapshot(current, result.snapshot));
      }
      if (!result?.success && !result?.cancelled) throw new Error(result?.error || tr("串口操作未完成"));
      return result;
    } catch (failure) {
      if (aliveRef.current && actionRef.current[target] === action) { setErrors(current => ({ ...current, [target]: failure.message || tr("串口操作未完成") })); void snapshotRef.current?.(target); }
      return null;
    } finally {
      if (actionRef.current[target] === action) {
        actionRef.current[target] = null;
        if (aliveRef.current) setPending(current => ({ ...current, [target]: '' }));
      }
    }
  };

  const send = async (message, { repeating = false } = {}) => {
    const target = snapshots.rs232;
    if (!active || ipControl || mode!=='rs232' || target.status !== 'connected' || !target.sessionId || target.sending || target.protocolTaskBusy || actionRef.current.rs232) return false;
    const result = await act('rs232', 'send', () => api.serialSend({ workspace: 'rs232', ...message, sessionId: target.sessionId }));
    if (!result?.success) return false;
    if (aliveRef.current && result.receipt?.sessionId === target.sessionId) {
      // IPC events and invoke replies can be observed in either order. Allow a normal batch before repairing a gap.
      const check = receiptCheck.current;
      check.receipt = result.receipt;
      if (check.timer === null) check.timer = setTimeout(() => {
        check.timer = null;
        const receipt = check.receipt; check.receipt = null;
        if (aliveRef.current && !document.hidden) setSnapshots(current => reconcileSerialSendReceipt(current, receipt));
      }, 200);
    }
    if (repeating) return true;
    try {
      const nextHistory = appendSerialHistory(message);
      if (aliveRef.current) setHistory(nextHistory);
      window.dispatchEvent(new Event('serial-history-changed'));
    } catch (failure) {
      if (aliveRef.current) setPersistenceError(tr("已写入串口，但发送历史未保存：{0}", { 0: failure.message }));
    }
    if (aliveRef.current) showToast?.(tr("RS232：已写入串口，不代表设备已执行或回应"));
    return true;
  };
  const checkSerial = async probe => {
    const { sessionId, status, sending, protocolTaskBusy } = snapshots.rs232;
    if (status !== 'connected' || !sessionId || sending || protocolTaskBusy || actionRef.current.rs232) return;
    setSelfCheck(null);
    const result = await act('rs232', 'self-check', () => api.serialSelfCheck({ sessionId, ...probe }));
    if (aliveRef.current && (result?.evidence?.mode || result?.evidence?.transaction?.sessionId === sessionId)) setSelfCheck({ sessionId, evidence: result.evidence });
  };
  const save = async target => {
    const result = await act(target, 'save', () => api.serialSave({ workspace: target }));
    if (result?.success && !result.cancelled && aliveRef.current) { showToast?.(tr("{0}当前记录已保存", { 0: WORKSPACE_LABELS()[target] })); void snapshotRef.current?.(target); }
  };
  const applySchemeAndConnect = async () => {
    const target = mode, path = selectedPath, schemeId = selectedSchemes[target];
    if (!ports.some(port => port.path === path) || actionRef.current[target]) return false;
    const result = await act(target, 'connect', () => applyAndConnectSerialScheme({
      preferences: preferencesRef.current, id: schemeId, workspace: target, path,
      status: snapshots[target].status, pending: snapshots[target].revision < 0,
      persist: commitScheme, connect: request => api.serialConnect({ ...request, ...(retries[target] && {autoReconnect:true}) })
    }));
    return Boolean(result?.success);
  };
  const connected = snapshot.status === 'connected';
  const reconnect = {
    enabled: connected || snapshot.reconnecting ? Boolean(snapshot.autoReconnect || snapshot.reconnecting) : !!retries[mode],
    pending: snapshot.reconnecting, attempt: snapshot.reconnectAttempt,
    toggle: () => setRetries(old => ({ ...old, [mode]: !old[mode] })),
  };
  const otherSelected = otherMode === 'terminal' ? workspace.terminalSelectedPath : workspace.selectedPath;
  const otherOccupied = otherSnapshot.reservedPort || (pending[otherMode] === 'connect' ? otherSelected
    : ['connected', 'connecting', 'disconnecting'].includes(otherSnapshot.status) ? otherSnapshot.path : '');
  const selectedOccupied = Boolean(selectedPath && otherOccupied && selectedPath.toLowerCase() === otherOccupied.toLowerCase());
  const otherActive = otherSnapshot.revision >= 0 && (otherSnapshot.status !== 'disconnected' || otherSnapshot.unsaved);
  const workspaces = WORKSPACE_LABELS();
  const tabs = [
    ['rs232', workspaces.rs232, <Cable size={15} aria-hidden="true" />],
    ['terminal', workspaces.terminal, <TerminalSquare size={15} aria-hidden="true" />],
    ['ip-control', tr('IP Control'), <Network size={15} aria-hidden="true" />],
  ];
  const schemeControls = <SerialSchemeControls key={`scheme-${mode}`} preferences={preferences} workspace={mode}
    config={connected ? snapshot.config : config} selectedPath={connected ? snapshot.path : selectedPath}
    terminalEnter={workspace.terminal.enter} status={snapshot.status} pending={snapshot.revision < 0 || Boolean(currentPending)}
    onCommit={commitScheme} selected={selectedSchemes[mode]} expanded={selectedSchemes[`${mode}Expanded`] === true}
    onExpandedChange={changeSchemeExpanded} onSelect={selectScheme} onApplyAndConnect={applySchemeAndConnect}
    canConnect={ports.some(port => port.path === selectedPath) && !selectedOccupied} theme={theme} isDark={isDark} />;

  useEffect(() => {
    if (channel || !connected || !snapshot.path) return;
    const key = mode === 'terminal' ? 'terminalSelectedPath' : 'selectedPath';
    try { localStorage.setItem('serial.last.' + key, snapshot.path); } catch { /* Session only. */ }
  }, [channel, connected, mode, snapshot.path]);
  const name = connected ? snapshot.path : selectedPath;
  useEffect(() => {
    if (active && !ipControl) onSummary?.(name || WORKSPACE_LABELS()[mode], snapshot.status);
  }, [active, ipControl, mode, name, snapshot.status, onSummary]);

  return <section data-dark={isDark} data-serial-workbench="" aria-label={tr("串口 / RS232")} className={`min-w-0 ${theme.text}`}>
    <div className="serial-head">
      <div role="group" aria-label={tr('工作模式')} className="workbench-tabs serial-tabs max-w-full" data-dark={isDark}>
        {tabs.map(([value, label, icon]) => <button key={value} type="button" data-serial-mode={value} aria-pressed={workspace.mode === value}
          onClick={() => { if (workspace.mode !== value) updateWorkspace({ mode: value }); }}>{icon}{label}</button>)}
      </div>
      {sessionBar?.(workspace.mode)}
      {!ipControl && otherActive && <p role="status" className={`min-w-0 break-words text-xs ${theme.textMuted}`} aria-label={tr('另一串口连接状态')}
        title={tr('两路独立，可同时连接不同 COM。切换只改变界面，不会断开另一侧连接或停止后台接收。')}>{workspaces[otherMode]}：{STATUS_LABELS()[otherSnapshot.status]}{otherSnapshot.path ? ` · ${otherSnapshot.path}` : ''}{otherSnapshot.unsaved ? tr(' · 有未保存记录') : ''}</p>}
    </div>
    {ipControlOpened && <div hidden={!ipControl}><Suspense fallback={<p role="status" className={`p-4 text-xs ${theme.textMuted}`}>{tr("正在读取状态…")}</p>}><IpControlPanel active={active && ipControl} api={api} secondary={!!channel} onSummary={onSummary} onCreateFlow={onCreateFlow} theme={theme} isDark={isDark} showToast={showToast} /></Suspense></div>}
    <div hidden={ipControl} className="serial-main min-w-0">
      <SerialConnectionSettings key={`connection-${mode}`} theme={theme} isDark={isDark} ports={ports}
        selectedPath={connected ? snapshot.path : selectedPath} onSelectPath={value => updateWorkspace({ [mode === 'terminal' ? 'terminalSelectedPath' : 'selectedPath']: value })}
        config={connected ? snapshot.config : config} onConfig={value => changePreferences({ [mode === 'terminal' ? 'terminalConfig' : 'config']: value })}
        status={snapshot.status} activePath={snapshot.path} initializing={snapshot.revision < 0} unsaved={snapshot.unsaved} occupied={selectedOccupied}
        pending={snapshot.revision < 0 || (Boolean(currentPending) && currentPending !== 'send')} connectingRequest={currentPending === 'connect'} cancelling={currentPending === 'disconnect'}
        refreshing={refreshing} onRefresh={() => refreshRef.current?.(true)} onConnect={() => act(mode, 'connect', () => api.serialConnect({ workspace: mode, path: selectedPath, config, ...(retries[mode] && {autoReconnect:true}) }))}
        onDisconnect={() => act(mode, 'disconnect', () => api.serialDisconnect({ workspace: mode }))}
        advanced={mode === 'terminal' ? workspace.terminalAdvanced : workspace.advanced} onAdvanced={advanced => updateWorkspace({ [mode === 'terminal' ? 'terminalAdvanced' : 'advanced']: advanced })}
        reconnect={reconnect} driver={<SerialDriverCheck detect={active && discovered && !ports.length && !discoveryError} theme={theme} isDark={isDark} blocked={Object.values(snapshots).some(item =>
        item.revision < 0 || item.status !== 'disconnected' || item.protocolTaskBusy) || Object.values(pending).some(Boolean)}
        onRefreshPorts={() => refreshRef.current?.(true)} />}
        schemeControls={schemeControls} connectionActions={mode === 'rs232' && connected && <details className="serial-probe">
          <summary className="wb-btn wb-compact">{tr('一键串口自检')}</summary>
          <SerialSelfCheckButton key={snapshot.sessionId} config={snapshot.config}
          ports={ports} path={snapshot.path} sessionId={snapshot.sessionId} busy={snapshot.protocolTaskBusy && currentPending !== 'self-check'} rxBytes={snapshot.rxBytes}
          disabled={Boolean(currentPending) || snapshot.sending || snapshot.protocolTaskBusy || !api?.serialSelfCheck}
          running={currentPending === 'self-check'} onCheck={checkSerial} theme={theme} /></details>} />
      {mode === 'rs232' && <SerialSelfCheck running={currentPending === 'self-check'}
        evidence={selfCheck?.sessionId === snapshot.sessionId ? selfCheck?.evidence : null} path={snapshot.path} theme={theme} onClose={() => setSelfCheck(null)} />}
      {schemeSelectionError && <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-amber-500"><span className="break-words">{tr(schemeSelectionError)}</span><button type="button" onClick={retrySchemeSelection} className="underline">{tr('重试保存选择')}</button><button type="button" onClick={resetSchemeSelection} className="underline">{tr('重置连接方案选择')}</button></div>}
      {worksetNotice && <p role="status" className={`text-xs ${theme.textMuted}`}>{worksetNotice}</p>}
      {selectedOccupied && <p role="status" className="text-xs text-amber-500">{tr("{0} 正由{1}使用，请为当前界面选择另一个串口。", { 0: selectedPath, 1: WORKSPACE_LABELS()[otherMode] })}</p>}
      {discoveryError ? <p role="alert" className="text-xs text-amber-500">{tr("{0}。已保留上次列表，可点击刷新重试。", { 0: discoveryError })}</p> : !ports.length && <p className={`text-xs ${theme.textMuted}`}>{tr("未发现串口，请连接串口线并检查驱动。串口工具独立于 ADB 设备连接。")}</p>}
      {(error || snapshot.error) && <p role="alert" className="break-words rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-500">{error || snapshot.error}</p>}
      {persistenceError && <p role="alert" className="break-words text-xs text-amber-500">{tr(persistenceError)}</p>}
      {terminalStyleError && <p role="alert" className="break-words text-xs text-amber-500">{tr(terminalStyleError)}</p>}
      {terminalOpened && <div hidden={mode !== 'terminal'}><Suspense fallback={<p className={`py-8 text-center text-sm ${theme.textMuted}`}>{tr("正在打开串口终端…")}</p>}><SerialTerminal key={snapshots.terminal.sessionId || 'unconnected'} active={active && mode === 'terminal'} api={api} secondary={!!channel} theme={theme} isDark={isDark} snapshot={snapshots.terminal} settings={workspace.terminal} onSettings={changeTerminalSettings} onSave={() => save('terminal')} saving={pending.terminal === 'save'} busy={Boolean(pending.terminal)} showToast={showToast} /></Suspense></div>}
      {rs232Opened && <section hidden={workspace.mode !== 'rs232'} aria-label={tr('协议应答台')} className="serial-desk">
        <div className="serial-desk-layout" data-maximized={maximized}>
          <SendPane desk sessionKey={snapshots.rs232.sessionId || ''} targetLabel={snapshots.rs232.path} active={!maximized && active && workspace.mode === 'rs232'} memoryScope={protocolMemoryScope} theme={theme} isDark={isDark} preferences={preferences} onPreferences={changePreferences} draft={workspace.draft} onDraft={draft => updateWorkspace({ draft })} commandsOpen={workspace.commandsOpen} onCommandsOpen={commandsOpen => updateWorkspace({ commandsOpen })} connected={snapshots.rs232.status === 'connected'} sending={snapshots.rs232.sending || pending.rs232 === 'send'} busy={Boolean(pending.rs232)} onSend={send} history={history} showToast={showToast} replySamples={workspace.mode === 'rs232' ? recentProtocolReplies(snapshots.rs232) : []} />
          <SerialDivider mode="rs232" />
          <RecordPane active={active && workspace.mode === 'rs232'} api={api} maximized={maximized} onMaximize={() => maximize(value => !value)} onCreateFlow={onCreateFlow && (rows => onCreateFlow({rows,kind:'rs232',target:{path:snapshots.rs232.path,sessionId:snapshots.rs232.sessionId}}))} theme={theme} isDark={isDark} snapshot={snapshots.rs232} receiveMode={preferences.receiveMode} onMode={receiveMode => changePreferences({ receiveMode })} following={workspace.following} onFollowing={following => updateWorkspace({ following })} onSave={() => save('rs232')} onClear={() => act('rs232', 'clear', () => api.serialClear({ workspace: 'rs232' }))} saving={pending.rs232 === 'save'} busy={Boolean(pending.rs232)} showToast={showToast}
            extraActions={!channel && <AiContextButton disabled={!snapshots.rs232.sessionId || !snapshots.rs232.entries?.length} context={{ reference: { kind: 'serial', workspace: 'rs232', sessionId: snapshots.rs232.sessionId || '' } }} />} />
        </div>
      </section>}
    </div>
  </section>;
}

export default function SerialWorkbench(props) {
  return <SerialSessions Panel={SerialPanel} {...props} />;
}
