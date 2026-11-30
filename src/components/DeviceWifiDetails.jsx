import { useEffect, useRef, useState } from 'react';
import { Copy, Info, LoaderCircle, Plug, RefreshCw, Router, X } from 'lucide-react';
import { tr } from '../shared/i18n';

function formatFrequency(value) {
  if (!(value > 0)) return '';
  const band = value >= 2400 && value <= 2500 ? '2.4 GHz' : value >= 4900 && value < 5925 ? '5 GHz' :
    value >= 5925 && value <= 7125 ? '6 GHz' : '';
  return `${band ? `${band} · ` : ''}${value} MHz`;
}

function formatSecurity(security) {
  if (security === 'open') return tr('开放网络');
  if (security === 'wpa2') return 'WPA2';
  if (security === 'wpa3') return 'WPA3';
  return '';
}

function detailError(code) {
  if (code === 'NOT_CONNECTED') return tr('当前 Wi-Fi 连接已变更，请刷新状态。');
  if (code === 'DEVICE_UNAVAILABLE') return tr('设备连接已不可用，请重新连接后再试。');
  return tr('暂时无法读取连接详情，请重试。');
}

async function readDetails(deviceId, ssid) {
  try {
    const result = await window.electronAPI?.deviceWifiDetails?.({ deviceId });
    if (result?.ok && result.details?.ssid === ssid) return result;
    return { ok: false, code: result?.ok ? 'NOT_CONNECTED' : result?.code };
  } catch {
    return { ok: false };
  }
}

function AddressField({ label, addresses, onCopy, onConnect, pendingAddress }) {
  if (!addresses?.length) return null;
  return <div className="wifi-detail-address">
    <dt>{label}</dt>
    <dd>{addresses.map(address => <div className="wifi-address-row" key={address}>
      <bdi>{address}</bdi>
      <span className="wifi-address-actions">
        <button type="button" className="wifi-icon-button wifi-copy-address" data-wifi-detail-copy aria-label={tr('复制 IP 地址 {0}', { 0: address })}
          onClick={() => onCopy(address)}><Copy size={14} aria-hidden="true" /></button>
        {onConnect && <button type="button" className="wifi-utility-button wifi-detail-adb" data-wifi-detail-adb
          title={tr('连接网络 ADB（端口 5555）')} disabled={!!pendingAddress} onClick={event => onConnect(address, event.currentTarget)}>
          {pendingAddress === address ? <LoaderCircle size={13} className="animate-spin" aria-hidden="true" /> : <Plug size={13} aria-hidden="true" />}
          {pendingAddress === address ? tr('正在连接…') : tr('连接 ADB')}
        </button>}
      </span>
    </div>)}</dd>
  </div>;
}

function DetailFields({ details, onCopy, onConnect, pendingAddress }) {
  const fields = [
    [tr('默认网关'), details.gateways], ['DNS', details.dns],
    [tr('信号强度'), Number.isFinite(details.rssi) ? `${details.rssi} dBm` : ''],
    [tr('频段 / 频率'), formatFrequency(details.frequencyMHz)],
    [tr('连接速率'), details.linkSpeedMbps > 0 ? `${details.linkSpeedMbps} Mbps` : ''],
    [tr('安全类型'), formatSecurity(details.security)],
    ['BSSID', details.bssid], [tr('网络接口'), details.interfaceName]
  ].filter(([, values]) => values?.length);
  return <>
    {details.ipv4?.length || details.ipv6?.length ? <dl className="wifi-addresses">
      <AddressField label={tr('IPv4 地址')} addresses={details.ipv4} onCopy={onCopy} onConnect={onConnect} pendingAddress={pendingAddress} />
      <AddressField label={tr('IPv6 地址')} addresses={details.ipv6} onCopy={onCopy} />
    </dl> : <p className="wifi-subtle wifi-detail-empty-ip">{tr('设备暂未报告 IP 地址。')}</p>}
    {!!fields.length && <dl className="wifi-detail-fields">
      {fields.map(([label, rawValues]) => <div key={label}>
        <dt>{label}</dt>
        <dd>{(Array.isArray(rawValues) ? rawValues : [rawValues]).map(value => <bdi key={value}>{value}</bdi>)}</dd>
      </div>)}
    </dl>}
  </>;
}

function DeviceWifiDetails({ id, deviceId, ssid, focusOnOpen, onClose, onConnectNetworkAdb }) {
  const sectionRef = useRef(null);
  const connecting = useRef(false);
  const [sequence, setSequence] = useState(0);
  const [response, setResponse] = useState(null);
  const [copyState, setCopyState] = useState('');
  const [pendingAddress, setPendingAddress] = useState('');
  const result = response?.sequence === sequence ? response.result : null;

  useEffect(() => {
    let active = true;
    queueMicrotask(async () => {
      if (!active) return;
      const result = await readDetails(deviceId, ssid);
      if (active) setResponse({ sequence, result });
    });
    return () => { active = false; };
  }, [deviceId, sequence, ssid]);

  useEffect(() => {
    if (!focusOnOpen) return;
    const frame = requestAnimationFrame(() => {
      const section = sectionRef.current;
      section?.scrollIntoView({ block: 'nearest' });
      section?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusOnOpen]);

  async function copy(address) {
    try { await navigator.clipboard.writeText(address); setCopyState('ok'); }
    catch { setCopyState('failed'); }
  }

  async function connect(address, opener) {
    if (connecting.current || !result?.details?.ipv4?.includes(address)) return;
    connecting.current = true;
    setPendingAddress(address);
    try { await onConnectNetworkAdb(`${address}:5555`, opener); }
    finally { connecting.current = false; setPendingAddress(''); }
  }

  return <section ref={sectionRef} id={id} className="wifi-detail-card" data-wifi-details tabIndex={-1} aria-labelledby={`${id}-title`}>
    <header className="wifi-detail-header">
      <h3 id={`${id}-title`}><Router size={16} aria-hidden="true" />{tr('连接详情')}</h3>
      <button type="button" className="wifi-utility-button wifi-detail-refresh" data-wifi-details-refresh disabled={!result || !!pendingAddress}
        onClick={() => { setCopyState(''); setSequence(value => value + 1); }}>
        <RefreshCw size={13} aria-hidden="true" />{tr('刷新详情')}
      </button>
      <button type="button" className="wifi-icon-button" data-wifi-details-close onClick={onClose} aria-label={tr('关闭')}><X size={16} aria-hidden="true" /></button>
    </header>
    {!result ? <div className="wifi-detail-feedback wifi-subtle" role="status"><LoaderCircle size={15} className="animate-spin" aria-hidden="true" />{tr('正在读取连接详情…')}</div> :
      result.ok ? <DetailFields details={result.details} onCopy={copy} onConnect={onConnectNetworkAdb ? connect : undefined}
        pendingAddress={pendingAddress} /> :
      <div className="wifi-detail-feedback wifi-subtle" role="status"><Info size={15} aria-hidden="true" />{detailError(result.code)}</div>}
    {copyState && <p className="wifi-detail-feedback wifi-subtle" role="status">{copyState === 'ok' ? tr('IP 地址已复制。') : tr('复制失败，请手动选择 IP 地址复制。')}</p>}
  </section>;
}

export default DeviceWifiDetails;
