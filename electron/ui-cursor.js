import { cursorArtwork, hasArtwork } from './cursor-artwork.js';

// The isolated media renderer disallows JSON module requests. Validate
// against the bundled artwork; tests keep the migration manifest in sync.
export const CURSOR_KEY = 'adb-workbench.ui-cursor.v1';
const CHANGED = 'workbench:cursor-changed';

export function readCursor(storage) {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(CURSOR_KEY);
    if (!raw || raw.length > 64) return 'system';
    const id = JSON.parse(raw);
    return hasArtwork(id) ? id : 'system';
  } catch { return 'system'; }
}

export function saveCursor(id, storage = globalThis.localStorage, events = globalThis.window) {
  if (id !== 'system' && !hasArtwork(id)) throw new TypeError('INVALID_CURSOR_ID');
  if (id === 'system') storage.removeItem(CURSOR_KEY);
  else storage.setItem(CURSOR_KEY, JSON.stringify(id));
  events?.dispatchEvent(new Event(CHANGED));
}

export function watchCursor(update, events = window) {
  const storage = event => { if (event.key === CURSOR_KEY || event.key === null) update(); };
  events.addEventListener(CHANGED, update);
  events.addEventListener('storage', storage);
  return () => {
    events.removeEventListener(CHANGED, update);
    events.removeEventListener('storage', storage);
  };
}

export function applyCursor(id, root = document.documentElement) {
  const art = cursorArtwork(id);
  if (!art) {
    delete root.dataset.appCursor;
    root.style.removeProperty('--app-cursor');
    root.style.removeProperty('--app-link-cursor');
    root.style.removeProperty('--app-text-cursor');
    root.style.removeProperty('--app-disabled-cursor');
    return;
  }
  root.style.setProperty('--app-cursor', art.arrowCss);
  root.style.setProperty('--app-link-cursor', art.handCss);
  root.style.setProperty('--app-text-cursor', art.textCss);
  root.style.setProperty('--app-disabled-cursor', art.disabledCss);
  root.dataset.appCursor = id;
}
