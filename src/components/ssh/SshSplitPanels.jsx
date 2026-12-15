import { tr, useLocale } from '../../shared/i18n.js';
import { useLayoutEffect, useRef } from 'react';
import { splitLimits, splitPosition } from '../../shared/sshWorkspaceView.js';

function measure(handle, axis) {
  const rect = handle.parentElement.getBoundingClientRect();
  const grip = handle.getBoundingClientRect();
  return axis === 'files'
    ? { start:grip.left - rect.left, span:rect.width - grip.width }
    : { start:grip.top - rect.top, span:rect.height - grip.height };
}

const coordinate = (event, axis) => axis === 'files' ? event.clientX : event.clientY;

function release(drag) {
  if (!drag.current) return;
  const { handle, pointerId, frame } = drag.current;
  drag.current = null;
  cancelAnimationFrame(frame);
  handle.style.removeProperty('transform');
  handle.removeAttribute('data-dragging');
  if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
}

export default function SshSplitPanels({ layout, active, filesOpen, editorOpen, terminalOpen, overlay, onDismissFiles, onCommit, left, top, bottom }) {
  useLocale();
  const drag = useRef(null);
  const hasRight = editorOpen || terminalOpen;
  const columns = filesOpen && !overlay && hasRight;
  const rows = editorOpen && terminalOpen;
  const drawer = overlay && hasRight && filesOpen;
  useLayoutEffect(() => () => release(drag), [active, columns, rows, drawer]);
  const start = (event, axis) => {
    if (event.button !== 0 || drag.current) return;
    const handle = event.currentTarget;
    const { start, span } = measure(handle, axis);
    if (span <= splitLimits[axis].before + splitLimits[axis].after) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.setAttribute('data-dragging', '');
    drag.current = { handle, axis, pointerId:event.pointerId, start, span, origin:coordinate(event, axis), frame:null };
  };
  // Move only the composited guide. Reflowing the PTY scrollback or Markdown
  // on every pointer event can stall the next frame for tens of milliseconds.
  const move = event => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const { axis, start, span, origin, handle } = current;
    current.position = splitPosition(axis, span, start + coordinate(event, axis) - origin);
    if (current.frame !== null) return;
    current.frame = requestAnimationFrame(() => {
      current.frame = null;
      handle.style.transform = (axis === 'files' ? 'translateX(' : 'translateY(') + (current.position - start) + 'px)';
    });
  };
  const end = event => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const { axis, start, span, origin } = current;
    release(drag);
    if (event.type !== 'pointerup') return;
    const delta = coordinate(event, axis) - origin;
    const position = splitPosition(axis, span, start + delta);
    if (delta && Math.abs(position - start) >= 0.5) onCommit({ ...layout, [axis]:position / span });
  };
  const key = (event, axis) => {
    if (drag.current) return;
    const negative = axis === 'files' ? 'ArrowLeft' : 'ArrowUp';
    const positive = axis === 'files' ? 'ArrowRight' : 'ArrowDown';
    if (![negative, positive].includes(event.key)) return;
    event.preventDefault();
    const { start, span } = measure(event.currentTarget, axis);
    if (span <= splitLimits[axis].before + splitLimits[axis].after) return;
    const position = splitPosition(axis, span, start + span * (event.key === positive ? 0.02 : -0.02));
    onCommit({ ...layout, [axis]:position / span });
  };
  const separator = (axis, visible) => {
    const files = axis === 'files';
    return <div hidden={!visible} role="separator" aria-label={files ? tr("SSH 文件区宽度") : tr("SSH 编辑区高度")}
      aria-orientation={files ? 'vertical' : 'horizontal'} aria-valuenow={Math.round(layout[axis] * 100)}
      aria-valuemin={splitLimits[axis].min * 100} aria-valuemax={splitLimits[axis].max * 100} tabIndex={visible ? 0 : -1}
      onPointerDown={event => start(event, axis)} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onKeyDown={event => key(event, axis)} className={`ssh-split-handle ${files ? 'cursor-col-resize' : 'cursor-row-resize'}`} />;
  };
  const tracks = axis => {
    const { before, after } = splitLimits[axis];
    return `minmax(${before}px,${layout[axis] * 100}fr) 9px minmax(${after}px,${(1 - layout[axis]) * 100}fr)`;
  };
  return <div className="relative grid h-full min-h-0 min-w-0" data-ssh-panes=""
    style={{ gridTemplateColumns: columns ? tracks('files') : 'minmax(0,1fr)' }}>
    {drawer && <button type="button" tabIndex={-1} onClick={onDismissFiles} aria-label={tr('收起文件区')}
      className="absolute inset-0 z-10 rounded-lg bg-black/25" />}
    <div hidden={!filesOpen} data-ssh-files="" className={`min-h-0 min-w-0 overflow-hidden ${drawer ? 'absolute inset-y-0 left-0 z-20 w-[min(92%,340px)] rounded-lg shadow-xl' : ''}`}>
      {left}
    </div>
    {separator('files', columns)}
    <div hidden={!hasRight} className="grid h-full min-h-0 min-w-0" inert={drawer}
      style={{ gridTemplateRows: rows ? tracks('editor') : 'minmax(0,1fr)' }}>
      <div hidden={!editorOpen} data-ssh-editor="" className="min-h-0 min-w-0 overflow-hidden">{top}</div>
      {separator('editor', rows)}
      <div hidden={!terminalOpen} className="min-h-0 min-w-0 overflow-hidden">{bottom}</div>
    </div>
  </div>;
}
