import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Eye, EyeOff, Info, LoaderCircle, Lock, RefreshCw, Search, Usb, Wifi, WifiOff, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { isDarkTheme } from '../shared/theme';
import { readWifiDetailsExpanded, rememberWifiDetailsExpanded } from '../shared/wifiDetailsPreference.js';
import { validPassword } from '../../electron/lib/wifi-password-format.mjs';
import DeviceWifiDetails from './DeviceWifiDetails';
import './DeviceWifiDialog.css';

function wifiError(code) {
  switch (code) {
    case 'UNSUPPORTED': return tr('此设备不支持通过 ADB 管理 Wi-Fi。');
    case 'NOT_AUTHORIZED': return tr('未获授权读取 Wi-Fi 状态，请检查授权后重试。');
    case 'DEVICE_UNAVAILABLE': return tr('设备连接已不可用，请重新连接后再试。');
    case 'STATUS_FAILED': return tr('暂时未读到 Wi-Fi 状态，可在这里刷新，无需重新打开。');
    case 'READ_ONLY': return tr('请使用 USB 连接设备后再操作。');
    case 'BUSY': return tr('设备正在处理另一项 Wi-Fi 操作，请稍后再试。');
    case 'WIFI_DISABLED': return tr('请先打开 Wi-Fi。');
    case 'SCAN_FAILED': return tr('未能获取附近网络，请重试。');
    case 'INVALID_NETWORK': return tr('此网络无法直接连接，请重新选择。');
    case 'INVALID_PASSWORD': return tr('密码格式不正确，请核对后重试。');
    case 'WRONG_PASSWORD': return tr('Wi-Fi 密码不正确，请重新输入。');
    case 'AUTH_FAILED': return tr('Wi-Fi 认证失败，请核对网络安全类型和凭据后重试。');
    case 'IP_UNAVAILABLE': return tr('未获取到 IP 地址，请检查路由器的 DHCP 设置并刷新状态。');
    case 'CONNECT_FAILED': return tr('未能连接此网络，请核对密码和信号后重试。');
    case 'SAVED_NETWORK_UNAVAILABLE': return tr('设备上的已保存网络已变更，请刷新或在设备上连接。');
    case 'SAVED_CONNECT_UNAVAILABLE': return tr('暂时无法直接重连，可在设备 Wi-Fi 设置中连接。');
    case 'OPEN_SETTINGS_FAILED': return tr('无法打开设备设置，请在设备上手动打开 Wi-Fi 设置。');
    case 'CONNECTION_UNCONFIRMED': return tr('尚未确认设备连上目标网络，可刷新状态查看。');
    case 'SWITCH_FAILED': return tr('未能确认 Wi-Fi 开关已切换，请刷新状态。');
    default: return tr('未能读取设备的 Wi-Fi 状态，请重试。');
  }
}

function securityName(security) {
  if (security === 'open') return tr('开放网络');
  if (security === 'wpa2') return 'WPA2';
  if (security === 'wpa3') return 'WPA3';
  return tr('不支持直连');
}

function Signal({ rssi }) {
  if (!Number.isFinite(rssi)) return <Wifi size={16} aria-hidden="true" />;
  const strength = rssi >= -55 ? 4 : rssi >= -67 ? 3 : rssi >= -78 ? 2 : 1;
  return <span className="wifi-signal" aria-hidden="true">
    {[1, 2, 3, 4].map(bar => <i key={bar} data-filled={bar <= strength} />)}
  </span>;
}

async function request(method, args, fallback) {
  try {
    const api = window.electronAPI;
    return api?.[method] ? (await api[method](args)) ?? { ok: false, code: fallback } : { ok: false, code: 'UNSUPPORTED' };
  } catch {
    return { ok: false, code: fallback };
  }
}

async function readView(deviceId, onStatus) {
  if (window.electronAPI?.deviceWifiView) {
    try { return await window.electronAPI.deviceWifiView({ deviceId }, onStatus); }
    catch { return { ok: false, code: 'STATUS_FAILED' }; }
  }
  const status = await request('deviceWifiStatus', { deviceId }, 'STATUS_FAILED');
  if (!status.ok || !status.enabled) return status;
  onStatus(status);
  const scan = await request('deviceWifiScan', { deviceId, refresh: false }, 'SCAN_FAILED');
  return scan.ok ? { ...status, ...scan } : { ...status, scanError: scan.code };
}

function DeviceWifiDialog({ deviceId, generation, deviceName, online, connectionUnconfirmed = false, theme, onClose, onConnectNetworkAdb }) {
  useLocale();
  const dialogRef = useRef(null), closeRef = useRef(null), passwordRef = useRef(null), connectRef = useRef(null);
  const detailsTrigger = useRef(null);
  const searchRef = useRef(null), networksRef = useRef(null);
  const busyRef = useRef('status'), lifetime = useRef(null);
  const titleId = useId(), descriptionId = useId(), passwordId = useId();
  const [snapshot, setSnapshot] = useState(null);
  const [statusFresh, setStatusFresh] = useState(false);
  const [networks, setNetworks] = useState(null);
  const [listReady, setListReady] = useState(false);
  const [networkQuery, setNetworkQuery] = useState('');
  const [scanFresh, setScanFresh] = useState(null);
  const viewRevision = useRef(0);
  const [listPending, setListPending] = useState(false), [listError, setListError] = useState('');
  const [network, setNetwork] = useState(null);
  const [visiblePassword, setVisiblePassword] = useState(false);
  const [pending, setPending] = useState('status');
  const [error, setError] = useState('');
  const [connectError, setConnectError] = useState('');
  const [connected, setConnected] = useState('');
  const [settingsOpened, setSettingsOpened] = useState(false);
  const [detailsExpanded, setDetailsExpanded] = useState(readWifiDetailsExpanded);
  const [focusDetailsKey, setFocusDetailsKey] = useState('');
  const usesSaved = network?.saved === true;
  const needsPassword = network && !usesSaved && network.security !== 'open';
  const invalidPassword = connectError === 'WRONG_PASSWORD' || connectError === 'INVALID_PASSWORD';
  const passwordErrorId = `${passwordId}-error`;

  const clearSelection = useCallback(() => {
    if (passwordRef.current) passwordRef.current.value = '';
    setNetwork(null);
    setVisiblePassword(false);
    setSettingsOpened(false);
    setConnectError('');
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current, previous = document.activeElement;
    dialog.showModal();
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (previous?.isConnected && !previous.disabled) previous.focus({ preventScroll: true });
    };
  }, []);

  const loadView = useCallback(async current => {
    const revision = ++viewRevision.current;
    const valid = () => current?.active && revision === viewRevision.current;
    busyRef.current = 'status'; setPending('status'); setError(''); setListError(''); setListPending(false);
    setStatusFresh(false); setListReady(false);
    const publish = status => {
      if (!valid()) return;
      setSnapshot(status); setStatusFresh(true); setListPending(true); busyRef.current = ''; setPending('');
      if (Array.isArray(status.networks)) setNetworks(status.networks);
    };
    let result = await readView(deviceId, publish);
    if (valid() && result?.code === 'STATUS_FAILED') {
      // Retry only this read, never a scan request, password submission or switch.
      setStatusFresh(false); setListPending(false); busyRef.current = 'status'; setPending('status');
      await new Promise(resolve => setTimeout(resolve, 300));
      if (!valid()) return;
      result = await readView(deviceId, publish);
    }
    if (!valid()) return;
    busyRef.current = ''; setPending(''); setListPending(false);
    if (!result?.ok) {
      setStatusFresh(false);
      if (result?.code !== 'STATUS_FAILED') { setSnapshot(null); setNetworks(null); }
      setError(result?.code || 'STATUS_FAILED'); return;
    }
    setSnapshot(result); setStatusFresh(true); setScanFresh(null);
    if (result.scanError && result.scanError !== 'WIFI_DISABLED') setListError(result.scanError);
    else { setNetworks(result.networks || null); setListReady(true); }
  }, [deviceId]);

  useEffect(() => {
    const requestLifetime = { active: true };
    lifetime.current = requestLifetime;
    async function load() {
      if (!requestLifetime.active) return;
      clearSelection();
      setConnected('');
      setScanFresh(null);
      setFocusDetailsKey('');
      if (!online) {
        setStatusFresh(false); setListReady(false);
        if (!connectionUnconfirmed) { setSnapshot(null); setNetworks(null); }
        busyRef.current = ''; setPending(''); setListPending(false); setListError('');
        setError(connectionUnconfirmed ? '' : 'DEVICE_UNAVAILABLE');
        return;
      }
      await loadView(requestLifetime);
    }
    queueMicrotask(() => void load());
    return () => { requestLifetime.active = false; };
  }, [clearSelection, loadView, online, connectionUnconfirmed]);

  useEffect(() => {
    if (!network) return;
    const frame = requestAnimationFrame(() => {
      (needsPassword ? passwordRef.current : connectRef.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [network, needsPassword]);

  useEffect(() => {
    if (connected) closeRef.current?.focus({ preventScroll: true });
  }, [connected]);

  useEffect(() => {
    if (connectError && !pending) {
      passwordRef.current?.focus();
      if (invalidPassword) passwordRef.current?.select();
    }
  }, [connectError, invalidPassword, pending]);

  const enabled = (online || connectionUnconfirmed) && snapshot?.enabled === true;
  const writable = online && statusFresh && snapshot?.canWrite === true;
  const unavailable = !online || (!statusFresh && pending !== 'status');
  const ssid = enabled && snapshot?.ssid ? snapshot.ssid : '';
  const closeLocked = pending === 'switch' || pending === 'connect';
  const detailsId = `${titleId}-details`;
  const detailKey = online && statusFresh && ssid && snapshot.connectionKnown === true ? JSON.stringify([deviceId, ssid, snapshot.currentSecurity]) : '';
  const detailsOpen = Boolean(detailKey && detailsExpanded && !closeLocked);

  useEffect(() => {
    queueMicrotask(() => setFocusDetailsKey(previous => previous === detailKey ? previous : ''));
  }, [detailKey]);

  function updateDetailsExpanded(expanded, fromRow = false) {
    setDetailsExpanded(expanded);
    rememberWifiDetailsExpanded(expanded);
    setFocusDetailsKey(expanded && fromRow ? detailKey : '');
  }

  function toggleDetails(fromRow) {
    if (!detailKey || closeLocked) return;
    updateDetailsExpanded(!detailsOpen, fromRow);
  }

  function closeDetails() {
    updateDetailsExpanded(false);
    detailsTrigger.current?.focus();
  }

  function close() {
    if (busyRef.current === 'switch' || busyRef.current === 'connect') return;
    clearSelection();
    onClose();
  }

  async function run(kind, task, accept, reject) {
    if (!online || !statusFresh || busyRef.current) return;
    viewRevision.current++; setListPending(false); setListError('');
    const requestLifetime = lifetime.current;
    busyRef.current = kind; setPending(kind); setError(''); setConnected(''); setSettingsOpened(false);
    const result = await task();
    if (!requestLifetime?.active) return;
    busyRef.current = ''; setPending('');
    if (!result.ok) {
      if (['READ_ONLY', 'DEVICE_UNAVAILABLE', 'NOT_AUTHORIZED', 'STATUS_FAILED'].includes(result.code)) {
        clearSelection();
        if (result.code === 'READ_ONLY') setSnapshot(value => value && { ...value, canWrite: false });
        else {
          setStatusFresh(false); setListReady(false);
          if (result.code !== 'STATUS_FAILED') { setSnapshot(null); setNetworks(null); }
        }
      }
      const code = result.code || 'STATUS_FAILED';
      if (!reject?.(code)) setError(code);
    } else accept(result);
  }

  function refreshStatus() {
    if ((!online && !connectionUnconfirmed) || busyRef.current) return;
    clearSelection(); setConnected(''); void loadView(lifetime.current);
  }

  function startScan() {
    void run('scan', () => request('deviceWifiScan', { deviceId, refresh: true }, 'SCAN_FAILED'), result => {
      if (typeof result.enabled === 'boolean') setSnapshot(result);
      setNetworks(result.networks || []);
      setListReady(true);
      setScanFresh(result.scanFresh ?? null);
    }, code => { if (code !== 'SCAN_FAILED') return false; setListError(code); return true; });
  }

  function scan() {
    if (!writable || !enabled || busyRef.current) return;
    clearSelection();
    startScan();
  }

  function toggle() {
    if (!writable || busyRef.current) return;
    const enable = !enabled;
    setFocusDetailsKey('');
    clearSelection();
    void run('switch', () => request('deviceWifiSetEnabled', { deviceId, enabled: enable }, 'SWITCH_FAILED'), result => {
      setSnapshot(result);
      setNetworks(null);
      setListReady(false);
      setScanFresh(null);
      if (enable && result.enabled === true && result.canWrite === true) startScan();
    });
  }

  function submit(event) {
    event.preventDefault();
    if (!writable || !enabled || !listReady || !network || busyRef.current) return;
    setFocusDetailsKey('');
    const { ssid: target, security } = network;
    const credentials = usesSaved ? { useSaved: true } : needsPassword ? { password: passwordRef.current?.value || '' } : {};
    if (needsPassword && !validPassword(security, credentials.password)) {
      setConnectError('INVALID_PASSWORD');
      passwordRef.current?.focus();
      return;
    }
    // Keep the masked input in this form only, so a failed attempt can be
    // corrected. clearSelection wipes it on success, close or network change.
    setVisiblePassword(false);
    setConnectError('');
    const showConnectError = code => {
      if (!needsPassword || !['INVALID_PASSWORD', 'WRONG_PASSWORD', 'AUTH_FAILED', 'IP_UNAVAILABLE', 'CONNECT_FAILED', 'CONNECTION_UNCONFIRMED'].includes(code)) return false;
      setConnectError(code);
      return true;
    };
    void run('connect', () => request('deviceWifiConnect', { deviceId, ssid: target, security, ...credentials }, 'CONNECT_FAILED'), result => {
      if (result.ssid !== target || result.connectionKnown !== true || result.enabled !== true) {
        if (!showConnectError('CONNECTION_UNCONFIRMED')) setError('CONNECTION_UNCONFIRMED');
        return;
      }
      setSnapshot(result);
      clearSelection();
      setConnected(target);
    }, showConnectError);
  }

  function openSettings() {
    if (!writable || !usesSaved || busyRef.current) return;
    void run('settings', async () => {
      const result = await request('deviceWifiOpenSettings', { deviceId }, 'OPEN_SETTINGS_FAILED');
      return result.ok || result.code === 'READ_ONLY' || result.code === 'DEVICE_UNAVAILABLE' ? result : { ok: false, code: 'OPEN_SETTINGS_FAILED' };
    }, () => setSettingsOpened(true));
  }

  const stateLabel = connectionUnconfirmed ? tr('正在确认设备连接…') : !online ? tr('设备未连接') : snapshot && !statusFresh ? tr('上次读取的状态') : snapshot ? (enabled ? tr('已开启') : tr('已关闭')) :
    pending === 'status' ? tr('正在读取状态…') : tr('状态无法确认');
  const connectionLabel = enabled && online && statusFresh ? (ssid ? tr('当前连接') : snapshot.connectionKnown === false ? tr('当前网络无法确认') : tr('未连接 Wi-Fi')) : stateLabel;
  const duplicateCurrent = (networks || []).filter(item => item.ssid === ssid).length > 1;
  const isCurrent = item => Boolean(ssid) && item.ssid === ssid && (snapshot.currentSecurity ? item.security === snapshot.currentSecurity : !duplicateCurrent);
  const sorted = [...(networks || [])].sort((a, b) => Number(isCurrent(b)) - Number(isCurrent(a)) || (b.rssi ?? -1000) - (a.rssi ?? -1000));
  const query = networkQuery.trim().toLowerCase();
  const filteredNetworks = query ? sorted.filter(item => item.ssid.toLowerCase().includes(query)) : sorted;
  function changeNetworkQuery(value) {
    setNetworkQuery(value);
    if (networksRef.current) networksRef.current.scrollTop = 0;
  }
  const showDeviceShortcut = usesSaved && ['SAVED_NETWORK_UNAVAILABLE', 'SAVED_CONNECT_UNAVAILABLE', 'CONNECTION_UNCONFIRMED', 'OPEN_SETTINGS_FAILED'].includes(error);
  const linkIcon = <span className="wifi-link-icon">{enabled ? <Wifi size={20} aria-hidden="true" /> : <WifiOff size={20} aria-hidden="true" />}</span>;

  return (
    <dialog ref={dialogRef} className={`device-wifi-dialog ${theme.card} ${theme.text}`} data-device-wifi
      data-accent={theme.primary} data-dark={isDarkTheme(theme)} aria-labelledby={titleId} aria-describedby={descriptionId}
      onCancel={event => { event.preventDefault(); close(); }}>
      <header className="wifi-dialog-header">
        <span className="wifi-hero-icon"><Wifi size={23} aria-hidden="true" /></span>
        <div className="wifi-dialog-identity">
          <h2 id={titleId}>{tr('Wi-Fi 管理')}</h2>
          <p className="wifi-subtle" id={descriptionId}><bdi>{deviceName}</bdi></p>
        </div>
        <button type="button" ref={closeRef} className="wifi-icon-button" data-wifi-close onClick={close} disabled={closeLocked} aria-label={tr('关闭')}>
          <X size={19} aria-hidden="true" />
        </button>
      </header>

      <div className="wifi-dialog-body">
        <div className="wifi-link-card" data-enabled={enabled}>
          {detailKey ? <button type="button" ref={detailsTrigger} className="wifi-link-summary wifi-detail-trigger" data-wifi-details-trigger="summary"
            aria-expanded={detailsOpen} aria-controls={detailsOpen ? detailsId : undefined} disabled={closeLocked} onClick={() => toggleDetails(false)}>
            {linkIcon}
            <span className="wifi-link-name"><bdi className="wifi-ssid" title={ssid}>{ssid}</bdi>
              <span className="wifi-subtle wifi-detail-caption">{connectionLabel}<span>{tr('连接详情')}</span></span>
            </span>
            {detailsOpen ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
          </button> : <div className="wifi-link-summary">{linkIcon}<span className="wifi-link-name">{ssid && <bdi className="wifi-ssid">{ssid}</bdi>}<span>{connectionLabel}</span></span></div>}
          <div className="wifi-switch-control">
            <span className="wifi-subtle" id={`${titleId}-switch-state`}>{ssid ? stateLabel : tr('Wi-Fi')}</span>
            <button type="button" className="wifi-switch" role="switch" aria-label={tr('Wi-Fi 开关')} aria-describedby={`${titleId}-switch-state`}
              aria-checked={enabled} disabled={!writable || !!pending} onClick={toggle}>
              <span />
            </button>
          </div>
        </div>

        {detailsOpen && <DeviceWifiDetails key={detailKey} id={detailsId} deviceId={deviceId} generation={generation} ssid={ssid}
          focusOnOpen={focusDetailsKey === detailKey} onClose={closeDetails} onConnectNetworkAdb={writable ? onConnectNetworkAdb : undefined} />}

        {online && statusFresh && snapshot && !writable && <div className="wifi-note" role="note">
          <Info size={16} aria-hidden="true" />
          <div><strong>{tr('无线 ADB · 仅查看')}</strong><p>{tr('连接 USB 后可切换 Wi-Fi、扫描并连接网络。')}</p></div>
        </div>}

        {(error || connected || pending === 'connect' || pending === 'switch') && <div className="wifi-feedback" role="status" data-tone={error ? 'warning' : connected ? 'success' : 'neutral'}>
          {error ? <Info size={16} aria-hidden="true" /> : connected ? <Check size={16} aria-hidden="true" /> : <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />}
          <span>{error ? wifiError(error) : connected ? tr('已连接到 {0}。', { 0: connected }) : pending === 'connect' ? tr('正在等待设备连接目标网络…') : tr('正在切换 Wi-Fi…')}</span>
        </div>}
        {settingsOpened && <div className="wifi-note" role="status"><Info size={16} aria-hidden="true" />
          {tr('已打开设备 Wi-Fi 设置。连接后可回来刷新状态。')}
        </div>}

        <section className="wifi-nearby" aria-labelledby={`${titleId}-networks`} aria-busy={listPending || pending === 'scan' || pending === 'status'}>
          <div className="wifi-nearby-header">
            <div><h3 id={`${titleId}-networks`}>{tr('附近网络')}</h3></div>
            {writable && enabled ? <button type="button" className="wifi-utility-button wb-btn wb-compact" data-wifi-scan disabled={!!pending} onClick={scan}>
              {pending === 'scan' ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
              {pending === 'scan' ? tr('正在扫描…') : tr('扫描网络')}
            </button> : null}
            {(online || connectionUnconfirmed) && (detailsOpen || unavailable || snapshot && !writable || settingsOpened || error === 'CONNECTION_UNCONFIRMED' || connectError === 'CONNECTION_UNCONFIRMED' || error === 'SWITCH_FAILED') && <button type="button" className="wifi-utility-button wb-btn wb-compact" disabled={!!pending} onClick={refreshStatus}>
              <RefreshCw size={15} aria-hidden="true" />{tr('刷新状态')}
            </button>}
          </div>

          {listError && <p role="status" className="wifi-feedback" data-tone="warning"><Info size={16} aria-hidden="true" />{wifiError(listError)}</p>}
          {enabled && (sorted.length > 0 || networkQuery) && <div className="wifi-network-search wb-input-group">
            <Search size={16} aria-hidden="true" />
            <input type="search" data-wifi-search ref={searchRef} value={networkQuery} autoComplete="off" spellCheck={false}
              aria-label={tr('搜索 Wi-Fi 名称')} placeholder={tr('搜索 Wi-Fi 名称')} onChange={event => changeNetworkQuery(event.target.value)} />
            {networkQuery && <button type="button" className="wifi-icon-button" data-wifi-search-clear aria-label={tr('清除搜索')}
              title={tr('清除搜索')} onClick={() => { changeNetworkQuery(''); searchRef.current?.focus(); }}><X size={15} aria-hidden="true" /></button>}
          </div>}

          {enabled && filteredNetworks.length ? <div className="wifi-network-box">
            <div className="wifi-network-columns" aria-hidden="true"><span>{tr('Wi-Fi 名称')}</span><span>{tr('信号强度')}</span></div>
            <ul className="wifi-network-list" ref={networksRef}>
            {filteredNetworks.map(item => {
              const current = Boolean(detailKey) && isCurrent(item);
              const selected = network?.ssid === item.ssid && network.security === item.security;
              const ambiguous = item.ssid === ssid && duplicateCurrent && !snapshot.currentSecurity;
              const selectable = writable && !current && !ambiguous && item.security !== 'unsupported';
              const content = <>
                <span className="wifi-row-text"><bdi className="wifi-ssid" title={item.ssid}>{item.ssid}</bdi>
                  <span className="wifi-subtle wifi-row-security">
                    {item.security === 'wpa2' || item.security === 'wpa3' ? <Lock size={11} aria-hidden="true" /> : null}{securityName(item.security)}
                    {current && <span className="wifi-current-tag"><Check size={11} aria-hidden="true" />{tr('已连接')}</span>}
                    {!current && item.saved && <span className="wifi-saved-tag">{tr('设备已保存')}</span>}
                  </span>
                </span>
                <span className="wifi-row-signal"><Signal rssi={item.rssi} />
                  <bdi className="wifi-rssi">{Number.isFinite(item.rssi) ? `${item.rssi} dBm` : '—'}</bdi>
                </span>
                <span className="wifi-row-action" aria-hidden="true">
                  {current ? detailsOpen ? <ChevronDown size={17} /> : <ChevronRight size={17} /> : selectable ? selected ? <Check size={16} /> : <ChevronRight size={17} /> : null}
                </span>
              </>;
              return <li key={`${item.security}:${item.ssid}`}>
                {current ? <button type="button" className="wifi-network-row" data-current="true" data-wifi-details-trigger="row"
                  aria-expanded={detailsOpen} aria-controls={detailsOpen ? detailsId : undefined} disabled={closeLocked} onClick={() => toggleDetails(true)}>
                  {content}
                </button> : selectable ? <button type="button" className="wifi-network-row" data-wifi-network aria-pressed={selected} disabled={!!pending || !listReady}
                  onClick={() => {
                    if (selected) { clearSelection(); return; }
                    clearSelection(); setError(''); setConnected(''); setNetwork(item);
                  }}>{content}</button> : <div className="wifi-network-row">{content}</div>}
                </li>;
            })}
            </ul>
          </div> : enabled && sorted.length > 0 && query ? <div className="wifi-list-empty" role="status">
            <Search size={22} aria-hidden="true" /><p>{tr('没有匹配的 Wi-Fi 网络。')}</p>
          </div> : <div className="wifi-list-empty">
            {listPending || pending === 'scan' || pending === 'status' ? <LoaderCircle size={22} className="animate-spin" aria-hidden="true" /> : <Wifi size={23} aria-hidden="true" />}
            <p>{pending === 'scan' ? tr('正在扫描附近网络…') : pending === 'status' || listPending ? tr('正在读取设备信息…') : !snapshot || listError ? tr('暂时无法查看附近网络') :
              !enabled ? tr('打开 Wi-Fi 后，可查看附近网络。') : !writable ? tr('暂无可查看的扫描结果。') : networks === null ? tr('点击「扫描网络」查找可用网络。') : tr('未发现附近网络，请重新扫描。')}</p>
          </div>}
          {scanFresh === false && !pending && networks?.length > 0 && <p className="wifi-subtle wifi-scan-note">{tr('尚未收到新的扫描结果，当前显示上一次的结果。')}</p>}
        </section>

        {network && writable && enabled ? <form className="wifi-connect-form" onSubmit={submit} autoComplete="off">
          <div className="wifi-connect-heading"><div><h3>{tr('连接到网络')}</h3><bdi className="wifi-ssid" title={network.ssid}>{network.ssid}</bdi></div>
            <button type="button" className="wifi-icon-button" aria-label={tr('取消选择')} onClick={clearSelection} disabled={!!pending}><X size={17} aria-hidden="true" /></button>
          </div>
          {needsPassword && <div className="wifi-password">
            <label htmlFor={passwordId}>{tr('Wi-Fi 密码')}</label>
            <span className="wifi-password-box">
              <input className="wb-field" ref={passwordRef} id={passwordId} type={visiblePassword ? 'text' : 'password'} autoComplete="off"
                required maxLength={128} spellCheck={false} autoCapitalize="none" disabled={!!pending}
                aria-invalid={invalidPassword || undefined} aria-describedby={connectError ? passwordErrorId : undefined}
                onInput={connectError ? () => setConnectError('') : undefined} />
              <button type="button" className="wifi-icon-button" disabled={!!pending} aria-label={visiblePassword ? tr('隐藏密码') : tr('显示密码')}
                aria-pressed={visiblePassword} onClick={() => setVisiblePassword(value => !value)}>
                {visiblePassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
              </button>
            </span>
            {connectError && <p id={passwordErrorId} role="alert" className="wifi-password-error" data-invalid={invalidPassword}>
              <Info size={14} aria-hidden="true" />{wifiError(connectError)}
            </p>}
          </div>}
          <div className="wifi-connect-actions">
            {usesSaved && <p className="wifi-subtle">{tr('使用设备保存的配置，无需再输入密码。')}</p>}
            {needsPassword && <p className="wifi-subtle">{tr('密码不会保存在卓控台中。')}</p>}
            {(showDeviceShortcut || pending === 'settings') && <button type="button" className="wifi-utility-button wb-btn wb-compact" onClick={openSettings} disabled={!!pending}>
              {pending === 'settings' && <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />}{tr('在设备上连接')}
            </button>}
            <button type="submit" ref={connectRef} className="wifi-connect-button wb-btn wb-primary" disabled={!!pending}>
              {pending === 'connect' ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <Wifi size={16} aria-hidden="true" />}
              {pending === 'connect' ? tr('正在连接…') : tr('连接')}
            </button>
          </div>
        </form> : null}
      </div>
      {writable && <footer className="wifi-dialog-footer"><Usb size={15} aria-hidden="true" />{tr('通过 USB 管理此设备的 Wi-Fi')}</footer>}
    </dialog>
  );
}

export default DeviceWifiDialog;
