const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { makeWifiAdbAdapter } = require('./device-wifi-adb.cjs');

const channels = { status: 'status', details: 'details', scan: 'scan', 'set-enabled': 'setEnabled', connect: 'connect', 'open-settings': 'openSettings' };

function registerDeviceWifi(ipc, { getOwner, appRoot, isDev, service }) {
  const api = service || require('./device-wifi-service.cjs').createDeviceWifiService(makeWifiAdbAdapter());
  const page = pathToFileURL(resolve(appRoot, 'dist/index.html')).href;

  function trusted(event) {
    const owner = getOwner(), contents = owner?.webContents, frame = event.senderFrame;
    if (!owner || owner.isDestroyed() || contents !== event.sender || !frame || frame !== contents.mainFrame) return false;
    try {
      const url = new URL(frame.url);
      url.hash = '';
      return url.href === page || (isDev && url.href === 'http://localhost:5173/');
    } catch { return false; }
  }

  ipc.handle('device-wifi:view', async (event, args, requestId) => {
    if (!trusted(event) || !Number.isSafeInteger(requestId) || requestId < 1) return { ok: false, code: 'NOT_AUTHORIZED' };
    try {
      return await api.view(args, status => {
        if (trusted(event)) event.senderFrame.send('device-wifi:view-status', requestId, status);
      });
    } catch { return { ok: false, code: 'STATUS_FAILED' }; }
  });
  for (const [channel, method] of Object.entries(channels)) {
    ipc.handle(`device-wifi:${channel}`, async (event, request) => {
      if (!trusted(event)) return { ok: false, code: 'NOT_AUTHORIZED' };
      try { return await api[method](request); }
      catch { return { ok: false, code: ({ status: 'STATUS_FAILED', details: 'DETAILS_FAILED', scan: 'SCAN_FAILED',
        setEnabled: 'SWITCH_FAILED', connect: 'CONNECT_FAILED', openSettings: 'OPEN_SETTINGS_FAILED' })[method] }; }
    });
  }
}

module.exports = { registerDeviceWifi };
