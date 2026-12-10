const { tr } = require('./localization.cjs');
const { queryWindowsFtdi, installWindowsFtdi } = require('./serial-driver-windows.cjs');

const source = 'https://ftdichip.com/drivers/vcp-drivers/';
const types = ['ftdibus.inf', 'ftdiport.inf'];
const productId = /^[0-9A-F]{4}$/;
const versionPattern = /^\d{1,5}(?:\.\d{1,5}){1,3}$/;
const denied = code => ({ success: false, code });
const empty = state => ({ success: true, state, installed: false, canInstall: false, deviceCount: 0, problemCodes: [], ports: [], packages: [] });

function compareVersion(a, b) {
  const left = (a || '').split('.').map(Number), right = (b || '').split('.').map(Number);
  for (let i = 0; i < 4; i++) {
    const d = (left[i] || 0) - (right[i] || 0);
    if (d) return d;
  }
  return 0;
}

function summarizeFtdi(raw) {
  if (!Array.isArray(raw?.packages) || !Array.isArray(raw?.devices)) return empty('unknown');
  const packages = types.flatMap(name => {
    const matches = raw.packages.filter(row => row?.name === name && typeof row.published === 'string' && /^oem\d+\.inf$/i.test(row.published));
    if (!matches.length) return [];
    const versions = matches.map(row => row.version).filter(value => typeof value === 'string' && versionPattern.test(value))
      .sort((a, b) => compareVersion(b, a));
    return [{ name, provider: 'FTDI', ...(versions[0] ? { version: versions[0] } : {}) }];
  });
  const devices = raw.devices.filter(row => typeof row?.productId === 'string' && productId.test(row.productId) &&
    (row.role === 'converter' || row.role === 'port'));
  const problemCodes = [...new Set(devices.map(row => row.problemCode).filter(code => Number.isInteger(code) && code > 0 && code <= 65535))]
    .sort((a, b) => a - b);
  const ports = [...new Set(devices.filter(row => row.role === 'port' && row.problemCode === 0 &&
    typeof row.port === 'string' && /^COM[1-9][0-9]{0,3}$/i.test(row.port) && Number(row.port.slice(3)) <= 4096)
    .map(row => row.port.toUpperCase()))].sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
  const installed = packages.length === types.length;
  const state = problemCodes.includes(28) ? 'missing' : problemCodes.length ? 'problem'
    : installed && ports.length ? 'ready' : installed ? 'installed'
      : packages.length || ports.length || devices.length ? 'partial' : 'not-detected';
  return { success: true, state, installed, canInstall: true, deviceCount: devices.length, problemCodes, ports, packages,
    productIds: [...new Set(devices.map(row => row.productId))] };
}

function registerSerialDrivers(ipc, {
  getOwner, chooseDirectory, openExternal, reserveInstall, isBusy,
  host = process.platform, query = queryWindowsFtdi, install = installWindowsFtdi,
}) {
  let occupying = false, scanning;
  const currentOwner = event => {
    const owner = getOwner();
    return owner && !owner.isDestroyed() && owner.webContents === event.sender &&
      event.senderFrame && owner.webContents.mainFrame === event.senderFrame ? owner : null;
  };
  function status() {
    if (host !== 'win32') return Promise.resolve(empty('unsupported'));
    if (!scanning) scanning = Promise.resolve().then(query).then(summarizeFtdi, () => empty('unknown'))
      .finally(() => { scanning = null; });
    return scanning;
  }
  ipc.handle('serial-driver:status', async (event, ...args) => {
    if (args.length || !currentOwner(event)) return denied('forbidden');
    const result = await status();
    return currentOwner(event) ? result : denied('forbidden');
  });
  ipc.handle('serial-driver:source', async (event, ...args) => {
    if (args.length || !currentOwner(event)) return denied('forbidden');
    try { await openExternal(source); return { success: true }; }
    catch { return denied('open-failed'); }
  });
  ipc.handle('serial-driver:install', async (event, ...args) => {
    const owner = currentOwner(event);
    if (args.length || !owner) return denied('forbidden');
    if (host !== 'win32') return denied('unsupported');
    if (occupying || isBusy()) return denied('busy');
    occupying = true;
    let release;
    try {
      const before = await status();
      if (!before.canInstall) return { ...denied('not-confirmed'), status: before };
      if (currentOwner(event) !== owner) return denied('forbidden');
      const picked = await chooseDirectory(owner, tr('选择已签名的本机驱动包'));
      if (picked.canceled || picked.filePaths?.length !== 1) return denied('cancelled');
      if (currentOwner(event) !== owner) return denied('forbidden');
      release = reserveInstall();
      if (!release) return denied('busy');
      const fresh = await status();
      if (currentOwner(event) !== owner) return denied('forbidden');
      if (!fresh.canInstall) return { ...denied('not-confirmed'), status: fresh };
      if (isBusy()) return denied('busy');
      const installed = await install(picked.filePaths[0], fresh.productIds.length ? fresh.productIds : ['6010']);
      // A successful exit is not proof that Windows rebound the device.
      const result = await status();
      if (!installed?.ok) return { ...denied(['cancelled', 'untrusted-package', 'signature-check-unavailable'].includes(installed?.code) ? installed.code : 'install-failed'), status: result };
      if (installed.code === 'restart-required') return { success: true, restartRequired: true, status: result };
      if (!result.installed || ['missing', 'problem', 'unknown'].includes(result.state)) return { ...denied('not-confirmed'), status: result };
      return { success: true, status: result };
    } catch { return denied('install-failed'); }
    finally { release?.(); occupying = false; }
  });
}

module.exports = { summarizeFtdi, registerSerialDrivers };
