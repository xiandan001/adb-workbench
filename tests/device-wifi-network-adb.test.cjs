const { test } = require('node:test');
const assert = require('node:assert/strict');
const { connectDevice } = require('../electron/lib/device-connection.cjs');

test('the IPv4 shortcut only connects to the given endpoint and verifies that ADB is authorized', async () => {
  const address = '192.0.2.45:5555';
  const calls = [];
  const options = {
    adbOnly: true,
    runAdb: async argv => {
      calls.push(argv);
      return { ok: true, stdout: argv[0] === 'connect' ? `already connected to ${address}\n` : 'device\r\n' };
    },
    runHdcHost: () => assert.fail('IPv4 Wi-Fi shortcut must not open HDC')
  };
  assert.deepEqual(await connectDevice(address, options), { success: true, deviceId: address, transport: 'adb' });
  assert.deepEqual(calls, [['connect', address], ['-s', address, 'get-state']]);
});

test('the IPv4 shortcut does not accept an unauthorized ADB session or change the device debugging mode', async () => {
  const address = '192.0.2.45:5555';
  const calls = [];
  const options = {
    adbOnly: true,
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
    const result = await connectDevice(address, { adbOnly: true, runAdb: async args => { calls.push(args); return { ok: false, stdout }; } });
    assert.match(result.error, expected);
    assert.deepEqual(calls, [['connect', address]]);
  }
});
