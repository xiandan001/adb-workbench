const { CURSOR_SIZE, cursorArtwork } = require('../cursor-artwork.js');

// The native bridge expects a top-down, premultiplied BGRA image.
function premultiply(rgba) {
  if (!(rgba instanceof Uint8Array) || rgba.length !== (CURSOR_SIZE * 2) ** 2 * 4) return null;
  const bgra = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const alpha = rgba[i + 3];
    bgra[i] = Math.round(rgba[i + 2] * alpha / 255);
    bgra[i + 1] = Math.round(rgba[i + 1] * alpha / 255);
    bgra[i + 2] = Math.round(rgba[i] * alpha / 255);
    bgra[i + 3] = alpha;
  }
  return bgra;
}

function frameStyle(id, hand, arrow) {
  if (id === 'system') return [null, null];
  const art = cursorArtwork(id);
  if (!art) return null;
  const palette = [parseInt(art.start.slice(1), 16), parseInt(art.end.slice(1), 16)];
  if (hand === null) return palette;
  const action = premultiply(hand);
  if (!action) return null;
  const style = [...palette, action, ...art.handHotspot];
  if (arrow == null) return style;
  const pointer = premultiply(arrow);
  return pointer ? [...style, pointer, ...art.arrowHotspot] : null;
}

function createFrameCursor(bridge) {
  const windows = new Set();
  let current;
  function apply(win) {
    if (!win.isDestroyed()) {
      try { bridge.setResizeCursor(win.getNativeWindowHandle(), ...current); }
      catch { /* Keep the system cursor if the native frame isn't available. */ }
    }
  }
  function attach(win) {
    if (!bridge?.setResizeCursor || windows.has(win)) return;
    windows.add(win);
    win.once('closed', () => windows.delete(win));
    if (current) apply(win);
  }
  function update(id, hand, arrow) {
    const style = frameStyle(id, hand, arrow);
    if (!style) return false;
    current = style;
    windows.forEach(apply);
    return true;
  }
  return { attach, update };
}

module.exports = { createFrameCursor };
