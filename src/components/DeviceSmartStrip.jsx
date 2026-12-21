import { useEffect, useRef, useState } from 'react';
import { Activity, ChevronRight } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { isReadable, openStudio, requestReading, targetKey } from '../shared/deviceStudio.js';

function reading(value, unit) {
  return Number.isFinite(value) ? value + unit : '—';
}

export default function DeviceSmartStrip({ device, theme }) {
  useLocale();
  const element = useRef(null);
  const [sample, setSample] = useState(null);
  const key = targetKey(device), online = isReadable(device), transport=device.transport;
  useEffect(() => {
    const node = element.current;
    if (!online || !node || !window.electronAPI?.studioProbe) return;
    let stopped = false, timer, inView = false, busy = false;
    const active = () => !stopped && inView && !document.hidden;
    const check = async () => {
      if (!active() || busy) return;
      busy = true;
      const result = await requestReading({...JSON.parse(key),transport,status:'device'}, 'metrics', active);
      busy = false;
      if (!active()) return;
      setSample(result.ok ? { ...result.metrics, key } : { key });
      timer = setTimeout(check, 15000);
    };
    const refresh = () => { clearTimeout(timer); if (active()) timer = setTimeout(check, 240); };
    const watch = new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; refresh(); });
    watch.observe(node);
    document.addEventListener('visibilitychange', refresh);
    return () => { stopped = true; clearTimeout(timer); watch.disconnect(); document.removeEventListener('visibilitychange', refresh); };
  }, [online, key, transport]);
  const current = online && sample?.key === key ? sample : {};
  const temp = current.temperature ?? current.thermal;
  return <button ref={element} type="button" className={'smart-device-strip ' + theme.textMuted}
    title={tr('打开设备健康与履历')} onClick={() => openStudio(device.id, 'overview')}>
    <Activity size={15} aria-hidden="true" />
    <span>CPU <b>{reading(current.cpu,'%')}</b></span>
    <span>{tr('内存')} <b>{reading(current.memory,'%')}</b></span>
    <span>{tr('温度')} <b>{reading(temp,'°C')}</b></span>
    <ChevronRight size={14} className="ml-auto" aria-hidden="true"/>
  </button>;
}
