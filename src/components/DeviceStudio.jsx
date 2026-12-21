import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { PanelsTopLeft } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { STUDIO_EVENT } from '../shared/deviceStudio.js';
import { createConnectionTracker } from '../shared/deviceLedger.js';

const Studio = lazy(() => import('./device-studio/Panel.jsx'));
const track = createConnectionTracker();

export default function DeviceStudio({ visible = true, devices, activeId, names, theme, onSelect, showToast, mirrorSettings }) {
  useLocale();
  const [entry, setEntry] = useState(null);
  const warned = useRef(false);
  useEffect(() => {
    const launch = event => {
      const { section, deviceId, file, files } = event.detail || {};
      setEntry({ section, deviceId, readOnly: event.detail?.readOnly===true,
        files: (Array.isArray(files) ? files : [file]).filter(f => f instanceof File), nonce: crypto.randomUUID() });
    };
    window.addEventListener(STUDIO_EVENT, launch);
    return () => window.removeEventListener(STUDIO_EVENT, launch);
  }, []);
  useEffect(() => {
    if (!devices) return;
    void track(devices).catch(() => {
      if (warned.current) return;
      warned.current = true;
      showToast?.(tr('无法写入设备履历，请检查本机剩余空间。'));
    });
  }, [devices, showToast]);
  return <>
    {visible && <button type="button" aria-haspopup="dialog" className="workbench-device-tool" title={tr('设备工具')} aria-label={tr('设备工具')}
      onClick={() => setEntry({ deviceId: activeId, nonce: crypto.randomUUID() })}>
      <PanelsTopLeft size={17} aria-hidden="true"/><span>{tr('设备工具')}</span>
    </button>}
    {entry && <Suspense fallback={null}><Studio key={entry.nonce} entry={entry} devices={devices || []} names={names}
      theme={theme} activeId={activeId} onClose={() => setEntry(null)} onSelect={onSelect} mirrorSettings={mirrorSettings} /></Suspense>}
  </>;
}
