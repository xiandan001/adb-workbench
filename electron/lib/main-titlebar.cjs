const HEIGHT = 32;
const DEFAULT_COLOR = '#ffffff';

function normalizeMainTitleBarColor(value) {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}

function mainTitleBarAppearance(value) {
  const color = normalizeMainTitleBarColor(value) || DEFAULT_COLOR;
  const [red, green, blue] = color.slice(1).match(/../g).map(hex => {
    const srgb = parseInt(hex, 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  const luminance = red * 0.2126 + green * 0.7152 + blue * 0.0722;
  return { color, symbolColor: luminance >= 0.179 ? '#000000' : '#ffffff', height: HEIGHT };
}

function createMainTitleBar({ getOwner, saveColor, initialColor }) {
  let appearance = mainTitleBarAppearance(initialColor);
  let lastWrite = normalizeMainTitleBarColor(initialColor) ? { color: appearance.color } : null;
  const windowOptions = () => ({ titleBarStyle: 'hidden', titleBarOverlay: { ...appearance } });
  const argument = () => `--veylo-main-titlebar=${appearance.color},${appearance.symbolColor}`;

  function ownerFor(event) {
    try {
      const owner = getOwner();
      if (owner && !owner.isDestroyed() && !owner.webContents.isDestroyed() && event?.sender === owner.webContents
        && event.senderFrame && event.senderFrame === owner.webContents.mainFrame) return owner;
    } catch { /* The sender's window or frame may have been destroyed. */ }
    return null;
  }

  function update(event, value) {
    const owner = ownerFor(event);
    const color = normalizeMainTitleBarColor(value);
    if (!owner || !color) return null;
    if (color !== appearance.color) {
      const next = mainTitleBarAppearance(color);
      try { owner.setTitleBarOverlay(next); } catch { return null; }
      appearance = next;
    }
    if (lastWrite?.color !== color) {
      const write = { color };
      lastWrite = write;
      void Promise.resolve().then(() => saveColor(color)).catch(() => {
        if (lastWrite === write) lastWrite = null;
      });
    }
    return { ...appearance };
  }

  function register(ipcMain) {
    ipcMain.on('main-titlebar:initial', event => { event.returnValue = ownerFor(event) ? { ...appearance } : null; });
    ipcMain.handle('main-titlebar:set-theme', update);
  }

  return { windowOptions, argument, register };
}

module.exports = { createMainTitleBar, mainTitleBarAppearance, normalizeMainTitleBarColor };
