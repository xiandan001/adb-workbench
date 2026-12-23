import { useLayoutEffect, useRef, useState } from 'react';
import { tr, useLocale } from '../shared/i18n';

const clamp = value => Math.max(24, Math.min(58, Math.round(value)));

export default function SerialDivider({ mode }) {
  useLocale();
  const key = 'serial.split.' + mode;
  const [ratio, setRatio] = useState(() => {
    try { return clamp(Number(localStorage.getItem(key)) || 34); } catch { return 34; }
  });
  const handle = useRef(null);
  const drag = useRef(null);
  const paint = value => handle.current.parentElement.style.setProperty('--send-ratio', value + '%');
  useLayoutEffect(() => {
    paint(ratio);
    return () => cancelAnimationFrame(drag.current?.frame);
  }, [ratio]);
  function commit(value) {
    paint(value);
    setRatio(value);
    try { localStorage.setItem(key, String(value)); } catch { /* Keep this layout in memory. */ }
  }
  function finish(event) {
    const state = drag.current;
    if (!state || state.id !== event.pointerId) return;
    drag.current = null;
    cancelAnimationFrame(state.frame);
    if (event.type === 'pointerup') commit(state.value);
    else paint(ratio);
  }
  return <div ref={handle} role="separator" tabIndex={0} aria-orientation="vertical"
    aria-valuemin={24} aria-valuemax={58} aria-valuenow={ratio} className="serial-divider"
    aria-label={tr('调整收发区域')} title={tr('拖动调整宽度，双击还原')}
    onDoubleClick={() => commit(34)}
    onKeyDown={event => {
      const value = {ArrowLeft:ratio-2, ArrowRight:ratio+2, Home:24, End:58, Enter:34}[event.key];
      if (typeof value !== 'number') return;
      event.preventDefault(); commit(clamp(value));
    }}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return;
      const {left,width} = event.currentTarget.parentElement.getBoundingClientRect();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {id:event.pointerId,left,width,value:ratio};
    }}
    onPointerMove={event => {
      const state = drag.current;
      if (!state || state.id !== event.pointerId) return;
      state.value = clamp((event.clientX - state.left) * 100 / state.width);
      if (!state.frame) state.frame = requestAnimationFrame(() => { state.frame = 0; paint(state.value); });
    }}
    onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}><span/></div>;
}
