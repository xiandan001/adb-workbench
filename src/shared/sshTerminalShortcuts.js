export function terminalShortcut(event) {
  if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return null;
  const key = event.key.toLowerCase();
  if (key === 'a') return event.shiftKey ? '\x01' : 'all';
  if (key === 'f') return event.shiftKey ? '\x06' : 'search';
  if (key === 'm' && event.shiftKey) return 'leave';
  return null;
}

export function zoomFont(current, adjustment) {
  return Math.max(9, Math.min(28, current + adjustment));
}
