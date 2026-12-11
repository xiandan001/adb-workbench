const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeviceWifiService } = require('../electron/lib/device-wifi-service.cjs');

const SSID = '实验室, BSSID: 假值';
const MAC = '04:12:34:56:78:9a';
const status = ({ ssid = SSID, bssid = MAC, id = '12', ip = '/192.0.2.20', extra = '' } = {}) => `Wifi is enabled\nWifi scanning is always available\n` +
  `==== Primary ClientModeManager instance ====\nWifi is connected to "${ssid}"\n` +
  `WifiInfo: SSID: "${ssid}", BSSID: ${bssid}, MAC: 02:00:00:00:00:00, IP: ${ip}, Security type: 2, Supplicant state: COMPLETED, Wi-Fi standard: 11ac, RSSI: -58, Link speed: 390Mbps, Tx Link speed: 350Mbps, Frequency: 5180MHz, Net ID: ${id}, IsPrimary: 1\n${extra}`;
const agent = ({ tracks = 'WIFI', bssid = MAC, id = '12', connected = 'CONNECTED', primary = '1', iface = 'wlan0', dns = '/203.0.113.53, /2001:db8::53', ssid = SSID, capabilities = 'INTERNET&NOT_VPN&VALIDATED' } = {}) =>
  `NetworkAgentInfo{network{418} handle{1800} ni{${tracks} ${connected} extra: <none>} lp{{InterfaceName: ${iface} LinkAddresses: [ fe80::40/64,192.0.2.20/24, 2001:db8::20/64, junk, 192.0.2.20/24 ] DnsAddresses: [ ${dns} ] Domains: internal.example Routes: [ 192.0.2.0/24 -> 0.0.0.0 ${iface} mtu 0,0.0.0.0/0 -> 192.0.2.1 ${iface} mtu 0,::/0 -> fe80::1%${iface} ${iface} mtu 0,10.0.0.0/8 -> 192.0.2.2 ${iface} mtu 0,::/0 -> :: ${iface} mtu 0 ]}} nc{[ Transports: ${tracks} Capabilities: ${capabilities} TransportInfo: <SSID: "${ssid}", BSSID: ${bssid}, MAC: 02:00:00:00:00:00, IP: /192.0.2.20, Security type: 2, Supplicant state: COMPLETED, Net ID: ${id}, IsPrimary: ${primary}> ]}}`;
const dump = (...agents) => ['Current Networks:', ...agents.map(a => '  ' + a), 'Network Requests:'].join('\n');

function fixture({ statuses = [status()], connectivity = dump(agent()), wired = false } = {}) {
  const target = { id: 'test', transportId: '71', canWrite: wired };
  const calls = [];
  const service = createDeviceWifiService({
    resolveTarget: async id => id === target.id ? target : null,
    runWifi: async (ref, args) => {
      assert.equal(ref, target);
      calls.push(args);
      const response = statuses.length > 1 ? statuses.shift() : statuses[0];
      return typeof response === 'string' ? { ok: true, stdout: response } : response;
    },
    readWifiConnectivity: async ref => {
      assert.equal(ref, target);
      calls.push(['read-connectivity']);
      return typeof connectivity === 'string' ? { ok: true, stdout: connectivity } : connectivity;
    }
  });
  return { run: () => service.details({ deviceId: 'test' }), calls };
}

test('details combines only the current Wi-Fi link data and works on wireless ADB without writes', async () => {
  const { run, calls } = fixture({ connectivity: dump(agent(), agent({ tracks: 'WIFI|VPN', dns: '/203.0.113.99' }), agent({ tracks: 'ETHERNET', iface: 'eth0', dns: '/203.0.113.99' })) });
  assert.deepEqual(await run(), { ok: true, details: {
    ssid: SSID, bssid: MAC, rssi: -58, frequencyMHz: 5180, linkSpeedMbps: 390, security: 'wpa2',
    interfaceName: 'wlan0', ipv4: ['192.0.2.20'], ipv6: ['fe80::40', '2001:db8::20'], gateways: ['192.0.2.1', 'fe80::1%wlan0'], dns: ['203.0.113.53', '2001:db8::53']
  } });
  assert.deepEqual(calls, [['status'], ['read-connectivity'], ['status']]);
  const headless = fixture({ connectivity: `\n${agent()}\n  NetworkRequest [ REQUEST id=12 ]\n` });
  assert.deepEqual((await headless.run()).details.dns, ['203.0.113.53', '2001:db8::53']);
});

test('opening details reuses its own fresh status only and always verifies the final link', async () => {
  for (const replace of [false, true]) {
    let transportId = '71'; let reads = 0;
    const service = createDeviceWifiService({
      resolveTarget: async id => ({ id, transportId, canWrite:false }),
      runWifi: async (_target,[command]) => {
        if (command === 'list-scan-results') return {ok:true,stdout:'No scan results'};
        assert.equal(command,'status'); reads++;
        return {ok:true,stdout:status()};
      },
      readWifiConnectivity: async () => ({ok:true,stdout:dump(agent())})
    });
    const args = {deviceId:'test'};
    const opened = await service.view(args);
    assert.ok(opened.ok); assert.equal(opened.link,undefined);
    if (replace) transportId = '72';
    assert.deepEqual((await service.details(args)).details.gateways,['192.0.2.1','fe80::1%wlan0']);
    assert.equal(reads, replace ? 3 : 2);
    await service.details(args);
    assert.equal(reads, replace ? 5 : 4);
  }
});

test('automatic details after the view cannot mix network addresses after roaming', async () => {
  let reads = 0;
  const service = createDeviceWifiService({
    resolveTarget: async id => ({id,transportId:'71',canWrite:true}),
    runWifi: async (_target,[cmd]) => ({ok:true,stdout:cmd === 'status'
      ? status(++reads === 1 ? {} : { bssid:'24:ab:47:4c:f1:00' }) : 'No scan results'}),
    readWifiConnectivity: async () => ({ok:true,stdout:dump(agent())})
  });
  await service.view({deviceId:'test'});
  assert.deepEqual(await service.details({deviceId:'test'}),{ok:false,code:'DETAILS_FAILED'});
  assert.equal(reads,2);
});

test('details falls back to Wi-Fi status if dumpsys is unsupported, stale, or ambiguous', async () => {
  for (const connectivity of [{ ok: false, error: 'raw error' }, dump(agent({ id: '25' })), dump(agent({ connected: 'DISCONNECTED' })),
    dump(agent({ bssid: '12:11:22:33:44:55' })), dump(agent(), agent({ dns: '/203.0.113.99' })),
    'Old Network History:\n' + agent()]) {
    const { run } = fixture({ connectivity, wired: true });
    assert.deepEqual(await run(), { ok: true, transportId: '71', details: { ssid: SSID, bssid: MAC, ipv4: ['192.0.2.20'], rssi: -58, frequencyMHz: 5180, linkSpeedMbps: 390, security: 'wpa2' } });
  }
});

test('details prefers one verified primary Wi-Fi agent and never mixes after a roaming or disconnect', async () => {
  const secondary = agent({ primary: '0', iface: 'wlan1', dns: '/203.0.113.99' });
  assert.deepEqual((await fixture({ connectivity: dump(secondary, agent()) }).run()).details.dns, ['203.0.113.53', '2001:db8::53']);
  for (const after of [status({ bssid: '12:11:22:33:44:55' }), status({ id: '13' }), status({ ssid: 'Different Wi-Fi' })]) {
    const switched = fixture({ statuses: [status(), after] });
    assert.deepEqual(await switched.run(), { ok: false, code: 'DETAILS_FAILED' });
  }
  assert.deepEqual(await fixture({ statuses: [status(), 'Wifi is enabled\nWifi is not connected\n'] }).run(), { ok: false, code: 'NOT_CONNECTED' });
});

test('details reports no connection or transport error without probing arbitrary network interfaces', async () => {
  const off = fixture({ statuses: ['Wifi is disabled\n'] });
  assert.deepEqual(await off.run(), { ok: false, code: 'NOT_CONNECTED' });
  assert.deepEqual(off.calls, [['status']]);
  const redacted = fixture({ statuses: ['Wifi is enabled\nWifi is connected to <unknown ssid>\n'] });
  assert.deepEqual(await redacted.run(), { ok: false, code: 'DETAILS_FAILED' });
  const disconnected = fixture({ statuses: [{ ok: false, code: 'DEVICE_UNAVAILABLE' }] });
  assert.deepEqual(await disconnected.run(), { ok: false, code: 'DEVICE_UNAVAILABLE' });
});
