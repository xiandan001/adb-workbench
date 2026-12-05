const { once, EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const { makeWifiAdbAdapter } = require('../electron/lib/device-wifi-adb.cjs');
const { registerDeviceWifi } = require('../electron/lib/device-wifi-ipc.cjs');

function row(serial, id, type, state = 'DEVICE') {
  return `device {\n  serial: ${JSON.stringify(serial)}\n  state: ${state}\n  connection_type: ${type}\n  transport_id: ${id}\n}\n`;
}

function fixture(initial) {
  const fixture = { listing: initial, calls: [], input: [], privateOutput: 'Connection initiated\n' };
  fixture.adapter = makeWifiAdbAdapter({
    assertConfirmed: () => {},
    run: async (argv, options) => { fixture.calls.push(argv); fixture.runOptions = options; return fixture.runOutput || { ok: true, stdout: '' }; },
    spawn(argv, options) {
      fixture.calls.push(argv);
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
      child.kill = () => {};
      if (options.stdio[0] === 'pipe') {
        child.stdin.on('data', input => fixture.input.push(input.toString()));
        once(child.stdin, 'end').then(() => {
          child.stdout.write(fixture.privateOutput);
          child.emit('close', 0);
        });
      } else {
        const payload = fixture.listing, frame = Buffer.byteLength(payload).toString(16).padStart(4, '0') + payload.replace(/\n/g, '\r\n');
        // The CLI can fragment the header and the converted CRLF pair on Windows.
        setImmediate(() => Array.from(frame).forEach(byte => child.stdout.write(byte)));
      }
      return child;
    }
  });
  return fixture;
}

test('only a positively identified, unique online USB transport may mutate Wi-Fi', async () => {
  const f = fixture(row('board-01', 5, 'USB') + row('board-socket._adb-tls-connect._tcp', 9, 'SOCKET') + row('disconnected', 12, 'USB', 'OFFLINE'));
  const usb = await f.adapter.resolveTarget('board-01');
  const wireless = await f.adapter.resolveTarget('board-socket._adb-tls-connect._tcp');
  assert.deepEqual(usb, { id: 'board-01', transportId: '5', canWrite: true });
  assert.equal(wireless.canWrite, false);
  assert.equal(await f.adapter.resolveTarget('disconnected'), null);
  assert.equal((await f.adapter.runWifi(wireless, ['status'])).ok, true);
  assert.equal((await f.adapter.readWifiConnectivity(wireless)).ok, true);
  assert.deepEqual(f.calls.at(-1), ['-t', '9', 'shell', 'dumpsys', '-t', '3', 'connectivity', 'networks']);
  assert.equal((await f.adapter.runWifi(wireless, ['start-scan'])).ok, false);
  assert.equal((await f.adapter.runWifi(usb, ['set-wifi-enabled', 'enabled'])).ok, true);
  assert.ok(f.calls.some(a => a.join(' ') === '-t 5 shell cmd wifi set-wifi-enabled enabled'));
  f.listing = row('board-01', 5, 'USB') + row('board-01', 19, 'SOCKET');
  assert.equal(await f.adapter.resolveTarget('board-01'), null);
  f.listing = row('board-01', 19, 'USB');
  assert.equal((await f.adapter.runWifi(usb, ['start-scan'])).ok, false);
  assert.equal((await f.adapter.runPrivateWifi(usb, ['connect-network', 'target', 'open'])).ok, false);
  assert.equal(f.input.length, 0);
});

test('private transport quotes arguments on stdin, never exposes them in host argv or returned errors', async () => {
  const f = fixture(row('board-01', 5, 'USB'));
  const target = await f.adapter.resolveTarget('board-01');
  const password = "pass'; $variable`xyz`";
  f.privateOutput = `Connection failed\nUnexpected vendor echo: ${password}\n`;
  const result = await f.adapter.runPrivateWifi(target, ['connect-network', 'Office A', 'wpa2', password]);
  assert.deepEqual(result, { ok: false, stdout: '' });
  assert.ok(f.calls.some(a => a.join(' ') === '-t 5 shell -T sh'));
  assert.ok(f.calls.every(a => !a.join(' ').includes('Office A') && !a.join(' ').includes(password)));
  assert.deepEqual(f.input, ["exec cmd wifi 'connect-network' 'Office A' 'wpa2' 'pass'\\''; $variable`xyz`'\n"]);
});

test('password diagnostics read only a fixed USB transport and retain no raw status text', async () => {
  const f = fixture(row('board-01', 5, 'USB') + row('board-wifi', 6, 'SOCKET'));
  const usb = await f.adapter.resolveTarget('board-01');
  const wireless = await f.adapter.resolveTarget('board-wifi');
  f.runOutput = { ok: true, stdout: 'WifiConfigManager - Configured networks Begin ----\n' +
    '- DSBLE ID: 2 SSID: "Office A" PROVIDER-NAME: null BSSID: null\n' +
    ' mNetworkSelectionDisableReason NETWORK_SELECTION_DISABLED_BY_WRONG_PASSWORD\n' +
    'NETWORK_SELECTION_DISABLED_BY_WRONG_PASSWORD counter:1\n KeyMgmt: WPA_PSK Protocols: RSN\n' +
    ' PSK/SAE: fake-private-dump-value\nWifiConfigManager - Configured networks End ----\n' };
  const result = await f.adapter.readWifiPasswordState(usb, 'Office A', 'wpa2');
  assert.deepEqual(result, { networkId: 2, wrongPasswordCount: 1, disabledByWrongPassword: true });
  assert.deepEqual(f.calls.at(-1), ['-t', '5', 'shell', 'dumpsys', '-t', '2', 'wifi']);
  assert.deepEqual(f.runOptions, { deviceId: 'board-01', timeoutMs: 2500, maxBuffer: 1024 * 1024 });
  assert.equal(f.calls.length, 3);
  assert.equal(await f.adapter.readWifiPasswordState(wireless, 'Office A', 'wpa2'), null);
  assert.equal(f.calls.length, 3);
  f.runOutput.ok = false;
  assert.equal(await f.adapter.readWifiPasswordState(usb, 'Office A', 'wpa2'), null);
});

test('saved connection transfers only the fixed helper on a verified USB transport', async () => {
  const f = fixture(row('board-01', 5, 'USB') + row('board-network', 9, 'SOCKET'));
  const usb = await f.adapter.resolveTarget('board-01');
  const wireless = await f.adapter.resolveTarget('board-network');
  assert.deepEqual(await f.adapter.runSavedWifi(wireless, '42'), { ok: false, code: 'READ_ONLY' });
  assert.deepEqual(await f.adapter.openWifiSettings(wireless), { ok: false, code: 'READ_ONLY' });
  assert.equal((await f.adapter.runSavedWifi(usb, '42; invalid')).ok, false);
  assert.equal(f.input.length, 0);
  f.privateOutput = 'VEYLO_WIFI_SAVED_REQUESTED\r\n';
  assert.deepEqual(await f.adapter.runSavedWifi(usb, '42'), { ok: true });
  const invocation = f.calls.at(-1);
  assert.deepEqual(invocation.slice(0, 4), ['-t', '5', 'shell', '-T']);
  assert.match(invocation[4], /VeyloWifiSavedConnect 42$/);
  assert.match(invocation[4], /trap .*rm -f/);
  assert.match(invocation[4], /base64 -d/);
  assert.match(f.input[0], /^[A-Za-z0-9+/]+=*$/);
  assert.equal(Buffer.from(f.input[0], 'base64').toString('ascii', 0, 4), 'dex\n');
  assert.deepEqual(await f.adapter.openWifiSettings(usb), { ok: true });
  assert.deepEqual(f.calls.at(-1), ['-t', '5', 'shell', 'am', 'start', '-a', 'android.settings.WIFI_SETTINGS']);
});

test('Wi-Fi IPC rejects other windows, nested frames and untrusted documents without echoing errors', async () => {
  const handlers = new Map();
  const appRoot = resolve(__dirname, '..');
  const frame = { url: pathToFileURL(resolve(appRoot, 'dist/index.html')).href };
  const contents = { mainFrame: frame };
  const event = { sender: contents, senderFrame: frame };
  let invoked = 0;
  registerDeviceWifi({ handle: handlers.set.bind(handlers) }, {
    getOwner: () => ({ isDestroyed: () => false, webContents: contents }), appRoot,
    service: {
      connect: input => { invoked++; throw new Error(input.password); },
      details: ({ deviceId }) => ({ ok: true, details: { ssid: deviceId } })
    }
  });
  const connect = handlers.get('device-wifi:connect');
  const input = { password: 'fixture-should-not-leak' };
  for (const denied of [{ ...event, sender: {} }, { ...event, senderFrame: { ...frame } }]) {
    assert.deepEqual(await connect(denied, input), { ok: false, code: 'NOT_AUTHORIZED' });
  }
  assert.equal(invoked, 0);
  assert.deepEqual(await connect(event, input), { ok: false, code: 'DEVICE_UNAVAILABLE' });
  assert.equal(invoked, 1);
  const details = handlers.get('device-wifi:details');
  assert.deepEqual(await details({ ...event, senderFrame: { ...frame } }, { deviceId: 'fixture' }), { ok: false, code: 'NOT_AUTHORIZED' });
  assert.deepEqual(await details(event, { deviceId: 'fixture' }), { ok: true, details: { ssid: 'fixture' } });
});
