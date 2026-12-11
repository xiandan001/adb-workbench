import { useLayoutEffect, useRef, useState } from 'react';

const OVERSCAN = 5;
const FOCUSABLE = '[role="button"][tabindex], button:not(:disabled), input:not(:disabled)';

// Both device lists are bounded by a 320px viewport. Keep spare rows on both
// sides so native Tab navigation can bring the next controls into view.
export default function WindowedDeviceList({ items, itemHeight, itemKey, empty, separators, children, ...props }) {
  const list = useRef(null), pending = useRef(null);
  const [offset, setOffset] = useState(0);
  const windowSize = Math.ceil(320 / itemHeight) + 2 * OVERSCAN;
  const start = Math.min(offset, Math.max(0, items.length - windowSize));
  const end = Math.min(items.length, start + windowSize);
  const windowed = items.length > windowSize;

  useLayoutEffect(() => {
    if (!pending.current) return;
    const { index, slot } = pending.current;
    pending.current = null;
    const controls = list.current.querySelector(`[data-list-index="${index}"]`)?.querySelectorAll(FOCUSABLE);
    list.current.scrollTo({ top: index * itemHeight, behavior: 'instant' });
    (controls?.[slot] || controls?.[0])?.focus({ preventScroll: true });
  });

  function move(event) {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const row = event.target.closest('[data-list-index]');
    if (!row) return;
    const index = Number(row.dataset.listIndex), page = Math.max(1, Math.floor(event.currentTarget.clientHeight / itemHeight));
    const keys = { Home: 0, End: items.length - 1, ArrowUp: index - 1, ArrowDown: index + 1, PageUp: index - page, PageDown: index + page };
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(items.length - 1, keys[event.key]));
    const slot = [...row.querySelectorAll(FOCUSABLE)].indexOf(event.target);
    const controls = list.current.querySelector(`[data-list-index="${next}"]`)?.querySelectorAll(FOCUSABLE);
    if (controls?.length) { (controls[slot] || controls[0]).focus(); return; }
    pending.current = { index: next, slot };
    setOffset(Math.max(0, next - OVERSCAN));
  }

  return <div {...props} ref={list} data-windowed-list="" onKeyDown={move}
    onScroll={event => setOffset(Math.max(0, Math.floor(event.currentTarget.scrollTop / itemHeight) - OVERSCAN))}
    style={{ overflowAnchor: 'none' }}>
    {!items.length ? empty : <div className={separators} style={{ paddingTop: start * itemHeight, paddingBottom: (items.length - end) * itemHeight, transitionProperty: 'none' }}>
      {items.slice(start, end).map((item, i) =>
      <div key={itemKey(item)} data-list-index={start + i} style={windowed ? { height: itemHeight } : undefined}>
        {children(item)}
      </div>)}</div>}
  </div>;
}
