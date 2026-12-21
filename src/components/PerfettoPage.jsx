import { tr, useLocale } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import { displayDeviceId, isHarmonyDevice } from '../shared/devicePlatform.js';
import { deviceStatusLabel } from '../shared/deviceWorkflow.js';
import SelectMenu from './SelectMenu.jsx';
import PerformanceTrace from './PerformanceTrace.jsx';

export default function PerfettoPage({ devices, deviceNames, activeDeviceId, onActiveDeviceChange, theme, panel, setPanel }) {
  useLocale();
  const isDark = isDarkTheme(theme);
  const online = devices.filter(device=>device.status==='device'&&!isHarmonyDevice(device));
  const selected = devices.find(device => device.id === activeDeviceId)||(!activeDeviceId&&online.length===1?online[0]:null);
  const deviceId = selected?.id||activeDeviceId;
  const scoped=panel.capture?.ownerId&&panel.capture.ownerId!==deviceId?{...panel,capture:undefined,seconds:10}:panel;
  const options = devices.map(device => {
    const name = deviceNames[device.proof?.assetKey] || deviceNames[device.id] || device.model || device.name;
    const id = displayDeviceId(device);
    const status = isHarmonyDevice(device) ? tr('系统不支持') : deviceStatusLabel(device.status);
    return {
      value: device.id, label: [name !== id && name, id, status].filter(Boolean).join(' · '),
      disabled: device.status !== 'device' || isHarmonyDevice(device),
    };
  });
  if (activeDeviceId && !selected) {
    options.unshift({ value: activeDeviceId, label: activeDeviceId + ' · ' + tr('离线'), disabled: true });
  }
  const deviceSelector = <SelectMenu compact ariaLabel={tr('当前设备')} value={deviceId}
    options={options} onChange={onActiveDeviceChange} isDark={isDark} className="trace-device w-full"
    placeholder={devices.length ? tr('请选择设备') : tr('暂无在线设备')} disabled={!options.length} />;

  return <section className="perfetto-page mx-auto w-full min-w-0 max-w-[1680px]" aria-label={tr('Android 深度追踪 · Perfetto')}>
    <PerformanceTrace deviceId={deviceId} online={selected?.status === 'device'}
      connection={JSON.stringify([selected?.generation, selected?.transportId, selected?.serverSession])}
      deviceSelector={deviceSelector} panel={scoped} setPanel={setPanel} theme={theme} isDark={isDark} />
  </section>;
}
