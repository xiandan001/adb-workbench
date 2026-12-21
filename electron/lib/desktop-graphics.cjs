const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Runs before ready: never transfer a compositor workaround to a new driver.
// Persist the combination only, not user identifiers or display instance paths.
function configureDesktopGraphics({ app, driver, platform = process.platform, release = os.release(), storage = fs }) {
  if (platform !== 'win32' || !(Number(release.split('.')[2]) >= 22000)) return null;
  const file = path.join(app.getPath('userData'), 'window-composition.json');
  function combination() {
    try {
      const versions = driver();
      if (!versions || !/^[\da-f]{4}:[\da-f]{4}:\d+(?:\.\d+){1,4}(?:;[\da-f]{4}:[\da-f]{4}:\d+(?:\.\d+){1,4})*$/i.test(versions)) return '';
      return createHash('sha256').update(release + ':' + versions).digest('hex');
    } catch { return ''; }
  }

  let saved = '';
  try {
    const value = JSON.parse(storage.readFileSync(file, 'utf8'));
    if (/^[a-f0-9]{64}$/.test(value?.redirect)) saved = value.redirect;
  } catch { /* No explicit opt-in, including unreadable preferences. */ }
  const applied = Boolean(saved && saved === combination());
  if (applied) app.commandLine.appendSwitch('disable-direct-composition');

  let gpuExits = 0, gpuRestarts = 0, gpuPid, firstPaintMs = null;
  app.on('child-process-gone', (_, details) => {
    if (details?.type === 'GPU') gpuExits++;
  });
  app.on('gpu-info-update', () => {
    if (app.isReady?.() === false) return;
    const pid = app.getAppMetrics?.().find(row => row.type === 'GPU')?.pid;
    if (!pid) return;
    if (gpuPid && gpuPid !== pid) gpuRestarts++;
    gpuPid = pid;
  });
  function snapshot(current) {
    return { available: Boolean(current), enabled: Boolean(saved && saved === current), applied, firstPaintMs, gpuExits, gpuRestarts };
  }
  return {
    track: owner => owner.once('ready-to-show', () => { firstPaintMs ??= Math.round(process.uptime() * 1000); }),
    read: () => snapshot(combination()),
    set(enabled) {
      if (typeof enabled !== 'boolean') return null;
      const current = combination();
      if (enabled && !current) return null;
      const redirect = enabled ? current : '';
      try { storage.writeFileSync(file, JSON.stringify({ redirect }), 'utf8'); }
      catch { return null; }
      saved = redirect;
      return snapshot(current);
    },
  };
}

module.exports = { configureDesktopGraphics };
