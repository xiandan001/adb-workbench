import { useId } from 'react';
import { Building2 } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { isDarkTheme } from '../shared/theme';
import SelectMenu from './SelectMenu';

function serialDescription(config) {
  return config ? `${config.baudRate} · ${config.dataBits}/${config.parity}/${config.stopBits} · ${config.flowControl}` : '';
}

export default function TaskStationSelector({ items, value, onSelect, theme, disabled, loading, error, review, deviceIds,
  serial, requiresDevice, requiresSerial, onUseStationDevice, canUseStationDevice, confirmSerial, serialConfirmed, onConfirmSerial }) {
  useLocale();
  const id = useId();
  const station = items.find(item => item.id === value);
  const targets = review?.station?.targets;
  const expectedDevice = targets?.device.expected ?? station?.deviceId;
  const options = [{ value: '', label: tr('不使用工位') }, ...items.map(item => ({ value: item.id, label: item.name }))];
  if (value && !station) options.push({ value, label: review?.station?.name || value });
  return <section data-task-station tabIndex={-1} aria-labelledby={id} className={`space-y-2 rounded-xl border p-3 text-xs focus-visible:outline-2 focus-visible:outline-emerald-500 ${theme.input}`}>
    <h4 id={id} className="flex items-center gap-2 text-sm font-semibold"><Building2 size={15} className="text-emerald-500" aria-hidden="true" />{tr('测试工位')}</h4>
    <SelectMenu ariaLabel={tr('测试工位')} disabled={disabled || loading} value={value} options={options} onChange={onSelect} isDark={isDarkTheme(theme)} className="w-full" />
    {error ? <p role="alert" className="text-amber-500">{error}</p> : !items.length && !loading && <p className={theme.textMuted}>{tr('在工作集中保存测试工位后，可在这里选择。')}</p>}
    {value && <div className="space-y-3">
      {requiresDevice && <div className="space-y-1.5 break-all"><p className="font-medium">ADB</p>
        <p>{tr('预期：{0}', { 0: expectedDevice || tr('未配置') })}</p>
        <p className={theme.textMuted}>{tr('实际：{0}', { 0: deviceIds.join(' · ') || tr('未指定设备') })}</p>
        {expectedDevice && canUseStationDevice && (deviceIds.length !== 1 || expectedDevice !== deviceIds[0]) && <button type="button" disabled={disabled} onClick={() => onUseStationDevice(expectedDevice)}
          className={`rounded-lg px-2.5 py-1.5 disabled:opacity-40 ${theme.button.secondary}`}>{tr('本次使用工位设备')}</button>}</div>}
      {requiresSerial && <div className="space-y-1.5 break-words"><p className="font-medium">RS232</p>
        <p>{tr('预期：{0}', { 0: [targets?.serial?.expected ?? station?.serial?.path, serialDescription(targets?.serial?.expectedConfig ?? station?.serial?.config)].filter(Boolean).join(' · ') || tr('未配置') })}</p>
        <p className={theme.textMuted}>{tr('实际：{0}', { 0: [targets?.serial?.actual ?? serial?.path, serialDescription(targets?.serial?.actualConfig)].filter(Boolean).join(' · ') || tr('未连接') })}</p>
        {targets?.serial?.candidate && targets.serial.candidate !== targets.serial.expected && <p className="text-amber-500">{tr('同一转接器现为 {0}；请在工作集中核对后重新绑定。', { 0: targets.serial.candidate })}</p>}
        {confirmSerial && <label className="flex items-start gap-2"><input type="checkbox" disabled={disabled} checked={serialConfirmed} onChange={event => onConfirmSerial(event.target.checked)} className="mt-0.5 accent-emerald-500" />{tr('我已确认当前串口接到本工位设备（仅本次连接）')}</label>}
        <p className={theme.textMuted}>{tr('转接器匹配不代表已验证另一端的设备。')}</p></div>}
      {(targets?.ip || station?.ip) && <p className={theme.textMuted}>{review?.ipTarget ? [tr('IP Control'), station?.ip?.mode, station?.ip && `${station.ip.host}:${station.ip.port}`].filter(Boolean).join(' · ') : tr('IP Control 配置仅供核对，不由本任务连接或验证。')}</p>}
    </div>}
  </section>;
}
