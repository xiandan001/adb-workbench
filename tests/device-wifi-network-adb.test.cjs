const { test } = require('node:test');
const assert = require('node:assert/strict');
const { connectDevice } = require('../electron/lib/device-connection.cjs');

const source = { deviceId: 'fixture', transportId: '71', generation: 3, ssid: 'Office' };
const boot = '0221eab0-2133-4882-80c9-abbaf8a930a9';
const status = ip => ({ ok: true, stdout: `Wifi is enabled\nWifi is connected to "Office"\nWifiInfo: SSID: "Office", BSSID: 04:12:34:56:78:90, IP: /${ip}, Security type: 2, Supplicant state: COMPLETED\n` });
function fixture() {
  const target = { id: source.deviceId, transportId: source.transportId, canWrite: true };
  const device = { id: target.id, generation: source.generation, transport: 'adb', status: 'device' };
  return { adbOnly: true, source, listDevices: () => [device], wifiAdapter: {
    resolveTarget: async () => target, runWifi: async () => status('192.0.2.45')
  } };
}

test('the IPv4 shortcut only connects to the given endpoint and verifies that ADB is authorized', async () => {
  const address = '192.0.2.45:5555';
  const calls = [];
  const options = {
    ...fixture(),
    runAdb: async argv => {
      calls.push(argv);
      return { ok: true, stdout: argv[0] === 'connect' ? `already connected to ${address}\n` : argv[2] === 'shell' ? `boot=${boot}\n` : 'device\r\n' };
    },
    runHdcHost: () => assert.fail('IPv4 Wi-Fi shortcut must not open HDC')
  };
  assert.deepEqual(await connectDevice(address, options), { success: true, deviceId: address, transport: 'adb' });
  assert.deepEqual(calls.map(args => args.slice(0, 3)), [['connect', address], ['-s', address, 'get-state'], ['-t', '71', 'shell'], ['-s', address, 'shell']]);
});

test('the IPv4 shortcut does not accept an unauthorized ADB session or change the device debugging mode', async () => {
  const address = '192.0.2.45:5555';
  const calls = [];
  const options = {
    ...fixture(),
    runAdb: async argv => {
      calls.push(argv);
      return argv[0] === 'connect' ? { ok: true, stdout: `connected to ${address}` } : { ok: false, stdout: '', stderr: 'unauthorized' };
    },
    runHdcHost: () => assert.fail('must not fall back to HDC')
  };
  assert.equal((await connectDevice(address, options)).code, 'NETWORK_ADB_UNAVAILABLE');
  assert.equal((await connectDevice('[2001:db8::1]:5555', options)).success, false);
  assert.deepEqual(calls, [['connect', address], ['-s', address, 'get-state']]);
});

test('failed endpoint and device authorization have distinct next steps without repeating a command', async () => {
  const address = '192.0.2.45:5555';
  for (const [stdout, expected] of [['cannot connect to 192.0.2.45:5555', /调试端口/], ['failed to authenticate to 192.0.2.45:5555', /设备屏幕上允许/]]) {
    const calls = [];
    const result = await connectDevice(address, { ...fixture(), runAdb: async args => { calls.push(args); return { ok: false, stdout }; } });
    assert.match(result.error, expected);
    assert.deepEqual(calls, [['connect', address]]);
  }
});

test('stale USB generation, transport, SSID or IP fails before adb connect', async () => {
  for (const patch of [{ generation: 1 }, { transportId: '9' }, { ssid: 'Other' }, { deviceId: 'other' }, { transportId: undefined }]) {
    const result = await connectDevice('192.0.2.45', { ...fixture(), source: { ...source, ...patch }, runAdb: () => assert.fail('stale target') });
    assert.equal(result.success, false);
  }
  const result = await connectDevice('192.0.2.46', { ...fixture(), runAdb: () => assert.fail('wrong IP') });
  assert.equal(result.code, 'NETWORK_ADB_STALE_ADDRESS');
});

test('both transports must agree; changed IP or generation during connect is rejected and identifiers stay private', async () => {
  for (const [scenario, code] of [['mismatch', 'NETWORK_ADB_IDENTITY_MISMATCH'], ['unknown', 'NETWORK_ADB_UNVERIFIED'],
    ['ip', 'NETWORK_ADB_STALE_ADDRESS'], ['generation', 'NETWORK_ADB_STALE_SOURCE'], ['android', null]]) {
    const options = fixture();
    let connects = 0;
    options.wifiAdapter.runWifi = async () => status(scenario === 'ip' && connects ? '192.0.2.77' : '192.0.2.45');
    options.runAdb = async args => {
      if (args[0] === 'connect') {
        connects++;
        if (scenario === 'generation') options.listDevices()[0].generation++;
        return { ok: true, stdout: 'connected to 192.0.2.45:5555' };
      }
      if (args[2] === 'get-state') return { ok: true, stdout: 'device' };
      const alt = scenario === 'mismatch' && args[0] === '-s';
      return { ok: true, stdout: scenario === 'unknown' ? 'android=0123456789ABCDEF' :
        (scenario === 'android' ? '' : 'boot=' + (alt ? boot.replace('0221', '0222') : boot)) + '\nandroid=dc9dc571373815c4' };
    };
    const result = await connectDevice('192.0.2.45', options);
    assert.equal(connects, 1);
    assert.equal(result.code ?? null, code);
    assert.equal(result.success, !code);
    assert.doesNotMatch(JSON.stringify(result), /dc9dc571373815c4|0221eab0/);
  }
});
