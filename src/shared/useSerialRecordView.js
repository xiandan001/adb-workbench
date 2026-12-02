import { useLayoutEffect, useRef, useState } from 'react';

// Match both container queries: even a wide records section should not expose
// the side-by-side option when the whole workbench has already stacked.
const WIDE_RECORD_REM = 35;
const WIDE_DESK_REM = 55;

export default function useSerialRecordView() {
  const container = useRef(null);
  const [mode, setMode] = useState('raw');
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const records = container.current;
    if (!records || typeof ResizeObserver !== 'function') return;
    const desk = records.closest('.serial-desk');
    let recordWidth = 0, deskWidth = desk ? 0 : Infinity;
    const observer = new ResizeObserver(boxes => {
      for (const { target, contentRect } of boxes) {
        if (target === records) recordWidth = contentRect.width;
        if (desk && target === desk) deskWidth = contentRect.width;
      }
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setWide(recordWidth >= WIDE_RECORD_REM * rem && deskWidth >= WIDE_DESK_REM * rem);
    });
    observer.observe(records);
    if (desk) observer.observe(desk);
    return () => observer.disconnect();
  }, []);
  const viewMode = mode === 'desk' && !wide ? 'raw' : mode;
  return { container, viewMode, wide, setViewMode: setMode };
}
