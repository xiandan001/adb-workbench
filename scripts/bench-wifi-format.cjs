const { app, BrowserWindow, contextBridge } = require('electron');
const TEST_DEVICE = { id: 'qa-wifi-device', model: 'Fixture Wi-Fi', status: 'device', transport: 'adb', platform: 'android', generation: 1, connectionType: 'usb' };
const TEST_NETWORK = { ssid: 'Fixture WPA2', security: 'wpa2', rssi: -44 };

if (process.type === 'renderer') setup();
else main().catch(error => { console.error(error); app.exit(1); });

function setup() {
  localStorage.setItem('lastAppVersion', '5.0.12');
  localStorage.setItem('autoUpdateEnabled', 'false');
  localStorage.setItem('adb-workbench.ui-motion.v1', JSON.stringify({ version: 1, reducedMotion: true, startupAnimation: false }));
  const result = { ok: true, enabled: true, ssid: '', connectionKnown: true, canWrite: true };
  let count = 0;
  contextBridge.exposeInMainWorld('wifiFixture', { count: () => count });
  contextBridge.exposeInMainWorld('electronAPI', {
    initialLanguage: 'zh-CN', getVersion: async () => '5.0.12', checkChangelog: async () => ({ needsShow: false }),
    getDevices: async progress => { progress?.({ devices: [TEST_DEVICE], channels: { adb: 'ready', hdc: 'ready' } }); return [TEST_DEVICE]; },
    loadAllSettings: async () => ({ success: true, data: { settings: {} } }), loadConnectionHistory: async () => [], loadTerminalHistory: async () => [],
    deviceWifiStatus: async () => result, deviceWifiScan: async () => ({ ...result, networks: [TEST_NETWORK] }),
    deviceWifiConnect: async args => {
      if (args.deviceId === TEST_DEVICE.id && args.ssid === TEST_NETWORK.ssid && args.password === '1234567') { count++; return {ok:false,code:'INVALID_PASSWORD'}; }
      throw new Error('Unexpected fixture request');
    },
    ...Object.fromEntries(['saveCustomThemes', 'saveScreenshotPath', 'saveScreenRecordPath', 'saveInspectionPath', 'savePerformancePath', 'saveTaskCenterPath',
      'saveQualityCenterPath', 'savePushRemotePathHistory', 'configureAutoUpdates'].map(name => [name, async () => ({ ok: true, success: true })]))
  });
}

async function main() {
  const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
  const base = await fs.realpath(os.tmpdir()), temp = await fs.mkdtemp(path.join(base, 'awb-wifi-password-'));
  assert.equal(path.dirname(temp), base);
  const target = path.resolve(process.argv[2]), file = path.join(target, ...(target.endsWith('.asar') ? ['dist'] : []), 'index.html');
  app.on('window-all-closed', () => {}); app.setPath('userData', temp); await app.whenReady();
  const win = new BrowserWindow({ show: false, width: 1000, height: 720, webPreferences: {
    offscreen: true, sandbox: true, contextIsolation: true, preload: __filename, partition: 'wifi-password-qa'
  } });
  let network = 0;
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_request, reply) => { network++; reply({ cancel: true }); });
  try {
    await win.loadFile(file);
    console.log(JSON.stringify(await win.webContents.executeJavaScript(`(${scenario})()`)));
    assert.equal(network, 0);

  } finally {
    win.destroy(); await fs.rm(temp, { recursive: true, force: true }).catch(error => { if (!['EBUSY', 'EPERM'].includes(error.code)) throw error; });
  }
  app.exit(0);
}

async function scenario() {
  const wait = async (get, label) => {
    for (let i = 0; i < 160; i++) { const value = get(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 35)); }
    throw new Error(label);
  };
  const within = selector => document.querySelector('[data-device-wifi]')?.querySelector(selector);
  const input = () => within('input[type="password"]'), alert = () => within('form [role="alert"]');
  (await wait(() => document.querySelector('[data-wifi-entry]'), 'Wi-Fi entry unavailable')).click();
  (await wait(() => within('[data-wifi-network]'), 'Fixture network unavailable')).click();
  await wait(input, 'Password input unavailable');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input(), '1234567');
  input().dispatchEvent(new Event('input', {bubbles:true}));
  within('form [type="submit"]').click();
  await wait(() => alert()?.textContent.includes('密码格式不正确'), 'Missing format error');
  return {connectRequests:window.wifiFixture.count(),charactersRetained:input().value.length};
}
