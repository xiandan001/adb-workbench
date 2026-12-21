import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import brandIcon from '../../assets/brand/icon-128.png';
import { titleBarSymbolColor } from '../../electron/lib/main-titlebar-contrast.mjs';
import { tr, useLocale } from '../shared/i18n.js';
import { sampleMainTitleBarColor } from '../shared/mainWindowTitleBar.js';

function captionBounds(button) {
  if (document.visibilityState === 'hidden' || !button?.isConnected) return null;
  const rect = button.getBoundingClientRect();
  const rightOffset = window.innerWidth - rect.right;
  if (rightOffset < 0 || rect.top < 0 || rect.width <= 0 || rect.height <= 0) return null;
  return { rightOffset, top: rect.top, width: rect.width, height: rect.height };
}

function captionCommand(command) {
  void window.electronAPI?.mainTitleBarCommand?.(command)?.catch(() => {});
}

export default function MainWindowTitleBar({ theme, ready }) {
  useLocale();
  const [appearance, setAppearance] = useState(() => window.electronAPI?.initialMainTitleBar ?? null);
  const [windowState, setWindowState] = useState(() => null);
  const sample = useRef(null), mounted = useRef(false);
  const request = useRef({ color: appearance?.color, symbolColor: appearance?.symbolColor });
  const maximizeButton = useRef(null);
  const enabled = Boolean(window.electronAPI?.initialMainTitleBar);
  const customControls = appearance?.customControls === true;
  const maximized = (windowState?.maximized ?? appearance?.maximized) === true;
  const snapState = windowState?.snapState ?? appearance?.snapState ?? 0;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => {
    if (!enabled || !ready) return;
    const color = sampleMainTitleBarColor(sample.current, document.querySelector('.workbench-shell'));
    if (!color) return;
    const symbolColor = titleBarSymbolColor(color);
    if (customControls) {
      setAppearance(previous => previous.color === color ? previous : { ...previous, color, symbolColor });
    }
    if (request.current.color === color) return;
    const send = () => {
      const pending = { color, symbolColor };
      request.current = pending;
      Promise.resolve().then(() => window.electronAPI.setMainTitleBarTheme(color)).then(next => {
        if (!mounted.current || request.current !== pending) return;
        if (!next) pending.color = null;
        else if (!customControls) setAppearance(next);
      }).catch(() => { pending.color = null; });
    };
    // Give Chromium a paint before DWM can put a bright border around a dark frame.
    if (customControls && request.current.symbolColor === '#ffffff' && symbolColor === '#000000') {
      let frame = window.requestAnimationFrame(() => { frame = window.requestAnimationFrame(send); });
      return () => window.cancelAnimationFrame(frame);
    }
    send();
  }, [enabled, ready, theme, customControls]);

  useEffect(() => {
    if (!customControls) return;
    return window.electronAPI?.onMainTitleBarState?.(state => {
      setWindowState({ maximized: state?.maximized === true, snapState: state?.snapState === 1 || state?.snapState === 2 ? state.snapState : 0 });
    });
  }, [customControls]);

  useEffect(() => {
    if (!customControls || !maximizeButton.current) return;
    const button = maximizeButton.current;
    const sendBounds = window.electronAPI?.setMainTitleBarMaximizeBounds;
    if (!sendBounds) return;
    const publish = () => { void sendBounds(captionBounds(button))?.catch(() => {}); };
    let resolution;
    const watchResolution = () => {
      resolution?.removeEventListener('change', watchResolution);
      resolution = window.matchMedia?.(`(resolution: ${window.devicePixelRatio}dppx)`);
      resolution?.addEventListener('change', watchResolution);
      publish();
    };
    const observer = new ResizeObserver(publish);
    observer.observe(button);
    window.addEventListener('resize', publish);
    document.addEventListener('visibilitychange', publish);
    watchResolution();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', publish);
      document.removeEventListener('visibilitychange', publish);
      resolution?.removeEventListener('change', watchResolution);
      void sendBounds(null)?.catch(() => {});
    };
  }, [customControls]);

  if (!appearance) return null;
  return <div data-main-window-titlebar data-custom-controls={customControls ? '' : undefined}
    data-caption-tone={appearance.symbolColor === '#ffffff' ? 'dark' : 'light'} className="main-window-titlebar"
    style={{ backgroundColor: appearance.color, color: appearance.symbolColor }}>
    <div className="main-window-titlebar-content">
      <img className="main-window-titlebar-icon" src={brandIcon} alt="" draggable={false} />
      <span className="main-window-titlebar-title">{tr('卓控台')}</span>
    </div>
    {customControls && <div className="main-window-titlebar-controls">
      <button type="button" className="main-window-titlebar-control" data-caption-action="minimize" title={tr('最小化')} aria-label={tr('最小化')}
        onClick={() => captionCommand('minimize')}>
        <CaptionIcon type="minimize" />
      </button>
      <button type="button" className="main-window-titlebar-control" ref={maximizeButton} data-caption-action="toggle-maximize" data-snap-state={snapState}
        title={maximized ? tr('还原窗口') : tr('最大化窗口')} aria-label={maximized ? tr('还原窗口') : tr('最大化窗口')}
        onClick={() => captionCommand('toggle-maximize')}>
        <CaptionIcon type={maximized ? 'restore' : 'maximize'} />
      </button>
      <button type="button" className="main-window-titlebar-control" data-caption-action="close" title={tr('关闭窗口')} aria-label={tr('关闭窗口')}
        onClick={() => captionCommand('close')}>
        <CaptionIcon type="close" />
      </button>
    </div>}
    <span ref={sample} aria-hidden="true" data-theme-preserve className={`main-window-titlebar-sample ${theme.header}`} />
  </div>;
}

function CaptionIcon({ type }) {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {type === 'minimize' ? <path d="M3.5 8h9" /> : type === 'close' ? <path d="m4 4 8 8m0-8-8 8" /> :
      type === 'restore' ? <><rect x="3.5" y="5.5" width="7" height="7" rx=".8" /><path d="M6 3.5h5.5a1 1 0 0 1 1 1V10" /></> :
      <rect x="3.5" y="3.5" width="9" height="9" rx=".8" />}
  </svg>;
}
