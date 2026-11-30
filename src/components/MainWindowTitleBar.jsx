import { useEffect, useRef, useState } from 'react';
import brandIcon from '../../assets/brand/icon-128.png';
import { tr, useLocale } from '../shared/i18n.js';
import { sampleMainTitleBarColor } from '../shared/mainWindowTitleBar.js';

export default function MainWindowTitleBar({ theme, ready }) {
  useLocale();
  const [appearance, setAppearance] = useState(() => window.electronAPI?.initialMainTitleBar ?? null);
  const sample = useRef(null), mounted = useRef(false);
  const request = useRef({ color: appearance?.color, ticket: 0 });
  const enabled = Boolean(window.electronAPI?.initialMainTitleBar);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!enabled || !ready) return;
    const color = sampleMainTitleBarColor(sample.current, document.querySelector('.workbench-shell'));
    if (!color || request.current.color === color) return;
    const ticket = request.current.ticket + 1;
    request.current = { color, ticket };
    Promise.resolve().then(() => window.electronAPI.setMainTitleBarTheme(color)).then(next => {
      if (!mounted.current || request.current.ticket !== ticket) return;
      if (next) setAppearance(next);
      else request.current.color = null;
    }).catch(() => {
      if (request.current.ticket === ticket) request.current.color = null;
    });
  }, [enabled, ready, theme]);

  if (!appearance) return null;
  return <div data-main-window-titlebar className="main-window-titlebar" style={{ backgroundColor: appearance.color, color: appearance.symbolColor }}>
    <div className="main-window-titlebar-content">
      <img className="main-window-titlebar-icon" src={brandIcon} alt="" draggable={false} />
      <span className="main-window-titlebar-title">{tr('卓控台')}</span>
    </div>
    <span ref={sample} aria-hidden="true" className={`main-window-titlebar-sample ${theme.header}`} />
  </div>;
}
