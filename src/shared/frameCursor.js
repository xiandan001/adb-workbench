import { CURSOR_SIZE, cursorArtwork } from '../../electron/cursor-artwork.js';
import { readCursor, watchCursor } from '../../electron/ui-cursor.js';

// Windows paints the frame outside the DOM. Rasterize the same artwork at
// double resolution once per selection, never during hover or window resizing.
async function cursorPixels(url) {
  const side = CURSOR_SIZE * 2;
  const image = new Image(side, side);
  image.src = url;
  await image.decode();
  const canvas = new OffscreenCanvas(side, side);
  // A GPU surface can lose its contents during startup. This tiny image
  // is read back immediately, so use a CPU-backed canvas.
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, side, side);
  const pixels = new Uint8Array(ctx.getImageData(0, 0, side, side).data.buffer);
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i]) return pixels;
  }
  return null;
}

export function syncFrameCursor(send, rasterize = cursorPixels) {
  let revision = 0;
  const sync = async () => {
    const ticket = ++revision;
    const id = readCursor();
    const art = cursorArtwork(id);
    const [hand, arrow] = art ? await Promise.all([
      rasterize(art.hand).catch(() => null), rasterize(art.arrow).catch(() => null)
    ]) : [null, null];
    if (revision === ticket) await send(id, hand, arrow).catch(() => {});
  };
  const stop = watchCursor(sync);
  void sync();
  return () => { ++revision; stop(); };
}
