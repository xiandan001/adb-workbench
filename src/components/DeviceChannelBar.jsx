import { useId } from 'react';
import { Link2Off, MoreHorizontal, Unplug } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { channelLabel } from '../shared/deviceDiscovery.js';
import { deviceStatusLabel } from '../shared/deviceWorkflow.js';

function route(row) {
  return row.proof?.usb || row.connectionType==='usb' || row.displayConnectionType==='usb' ? 'USB' : row.connectionType==='tcp' ? 'Wi-Fi' : 'ADB';
}

export default function DeviceChannelBar({ device, theme:t, onSelect, onToggleLink, onDisconnect }) {
  useLocale();
  const menuId = useId();
  const { channels, linkState } = device;
  const linked = linkState==='linked';
  const checking = linkState==='checking';
  if (!linked && !checking && linkState!=='conflict' && linkState!=='unlinked') return null;
  return <div data-device-channels className={`flex items-center gap-2 border-b px-4 py-1 text-xs ${t.header}`}>
    {(linked || checking) && <div role="group" aria-label={tr('新操作通道')} className="inline-flex min-w-0 flex-1 flex-wrap gap-1">
      {channels.map(peer=><button type="button" key={peer.id} disabled={checking} aria-pressed={peer.id===device.id}
        title={channelLabel(peer)} onClick={()=>onSelect(peer.id)}
        className={`max-w-full truncate rounded-md px-2 py-1 font-medium ${peer.id===device.id ? 'bg-emerald-500/15 text-emerald-500' : t.button.secondary}`}>
        {route(peer)}{route(peer)==='Wi-Fi' ? ' · '+peer.id : ''}
      </button>)}
    </div>}
    {linkState==='conflict' && <span role="status">{tr('身份信息冲突，已分开显示，请核对设备。')}</span>}
    {(linked || linkState==='unlinked') && <>
      <button type="button" popoverTarget={menuId} className={`ml-auto inline-flex shrink-0 items-center rounded-md px-2 py-1 hover:bg-current/10 ${t.textMuted}`}
        title={tr('更多操作')} aria-label={tr('更多操作')}><MoreHorizontal size={16} aria-hidden="true"/></button>
      <div id={menuId} popover="auto" className={`device-channel-menu rounded-xl border p-1.5 text-left text-xs shadow-lg ${t.card} ${t.text}`}>
        {channels.map(peer=><div className="flex items-center gap-2 px-1.5 py-0.5" key={peer.id}>
          <span className="min-w-0 flex-1 truncate" title={channelLabel(peer)}>{route(peer)} · {deviceStatusLabel(peer.status)} · {channelLabel(peer)}</span>
          {linked && <button type="button" popoverTarget={menuId} popoverTargetAction="hide"
            title={tr('断开 {0}',{0:peer.id})} aria-label={tr('断开 {0}',{0:peer.id})}
            className="rounded p-1.5 hover:bg-red-500/10 hover:text-red-500" onClick={()=>onDisconnect(peer.id)}><Unplug size={14}/></button>}
        </div>)}
        <button type="button" popoverTarget={menuId} popoverTargetAction="hide"
          className="mt-1 flex w-full items-center gap-1.5 rounded-md border-t border-current/10 px-2 py-2 hover:bg-current/5"
          onClick={onToggleLink}><Link2Off size={13}/>{linked ? tr('解除关联') : tr('恢复自动核验')}</button>
      </div>
    </>}
  </div>;
}
