const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeviceWifiService } = require('../electron/lib/device-wifi-service.cjs');

const ON = 'Wifi is enabled\r\nWifi scanning is only available when wifi is enabled\n';
const OFF = 'Wifi is disabled\nWifi scanning is always available\n';
const DISCONNECTED = ON + 'Wifi is not connected\n';
const connected = ssid => ON + `==== Primary ClientModeManager instance ====\nWifi is connected to "${ssid}"\n` +
  `WifiInfo: SSID: "${ssid}", BSSID: 04:12:34:56:78:90, Supplicant state: COMPLETED\n`;
const scanHeader = 'BSSID Frequency RSSI Age(sec) SSID Flags\r\n';
const savedHeader = 'Network Id SSID Security type\r\n';
const profile = (id, ssid, type) => `${String(id).padEnd(12)} ${ssid.padEnd(32)} ${type.padEnd(4)}\r\n`;
const row = (num, ssid, flags, { rssi = '-68', age = '0.021' } = {}) =>
  `04:12:34:56:78:${String(num).padStart(2, '0')}  2437   ${rssi}(0: -58/1:-62)    ${age} ${ssid.padEnd(32)} ${flags}\r\n`;
const ok = (stdout = '') => ({ ok: true, stdout });

function fixture({ canWrite = true, outputs = {}, privateOutput = ok('Connection initiated'), savedOutput = ok(), settingsOutput = ok(), readWifiPasswordState, onSleep, target = { id: 'test', transportId: '71', canWrite } } = {}) {
  const calls = [];
  const service = createDeviceWifiService({
    resolveTarget: async id => id === 'test' ? target : null,
    readWifiPasswordState,
    runWifi: async (ref, args) => {
      assert.equal(ref, target);
      calls.push(args);
      const queue = outputs[args[0]];
      return queue?.length ? (queue.length > 1 ? queue.shift() : queue[0]) : ok(DISCONNECTED);
    },
    runPrivateWifi: async (ref, args) => {
      assert.equal(ref, target);
      calls.push(args);
      if (privateOutput instanceof Error) throw privateOutput;
      return privateOutput;
    },
    runSavedWifi: async (ref, id) => {
      assert.equal(ref, target);
      calls.push(['connect-saved', id]);
      return savedOutput;
    },
    openWifiSettings: async ref => {
      assert.equal(ref, target);
      calls.push(['open-wifi-settings']);
      return settingsOutput;
    },
    sleep: onSleep || (async () => {})
  });
  return { service, calls };
}

test('status handles disabled, connected, unknown/redacted and ambiguous link states', async () => {
  const { service } = fixture({ outputs: { status: [ok(OFF), ok(connected(' 实验室 Wi-Fi ')), ok(ON + 'Wifi is connected to <unknown ssid>'),
    ok(ON + '==== ClientModeManager instance: 1 ====\nWifi is connected to "One"\n==== ClientModeManager instance: 2 ====\nWifi is connected to "Two"\n'),
    ok(ON + 'WifiInfo: SSID: "Not connected", Supplicant state: ASSOCIATING')] } });
  const status = () => service.status({ deviceId: 'test' });
  assert.deepEqual(await status(), { ok: true, canWrite: true, enabled: false, ssid: '', connectionKnown: true });
  assert.equal((await status()).ssid, ' 实验室 Wi-Fi ');
  for (let i = 0; i < 3; i++) {
    const info = await status();
    assert.equal(info.ssid, '');
    assert.equal(info.connectionKnown, false);
  }
});

test('opening the view projects known status before the cached list, on one target and without a scan or write', async () => {
  const target = { id:'usb', transportId:'T1', canWrite:true }, calls = [];
  let release; const gate = new Promise(r => { release = r; });
  const service = createDeviceWifiService({ resolveTarget: async () => { calls.push('resolve'); return target; },
    runWifi: async (ref, [op]) => {
      assert.equal(ref,target); calls.push(op);
      if (op === 'status') return ok(connected('Current'));
      if (op === 'list-scan-results') { await gate; return ok(scanHeader+row(1,'Nearby','[ESS]')); }
      assert.equal(op,'list-networks'); return ok('No networks');
    } });
  const pending = service.view({deviceId:'usb'}, state=>{ assert.equal(state.ssid,'Current'); calls.push('visible'); });
  await new Promise(r=>setImmediate(r)); assert.deepEqual(calls,['resolve','status','visible','list-scan-results']);
  release(); assert.equal((await pending).networks[0].ssid,'Nearby'); assert.equal(calls.at(-1),'list-networks');
});

test('the nearby list appears before saved profiles and an uncertain target read may be retried', async () => {
  let finishSaved;
  const partial = [], outputs = { status:ok(connected('Current')), 'list-scan-results':ok(scanHeader+row(1,'Nearby','[ESS]')) };
  const view = createDeviceWifiService({
    resolveTarget: async () => ({id:'test',transportId:'3',canWrite:true}),
    runWifi: async (_target,[cmd]) => cmd === 'list-networks' ? new Promise(r=>{finishSaved=r;}) : outputs[cmd]
  });
  const pending = view.view({deviceId:'test'}, x=>partial.push(x));
  await new Promise(r=>setImmediate(r));
  assert.equal(partial[1]?.networks?.[0]?.ssid,'Nearby');
  finishSaved(ok('No networks')); await pending;
  assert.equal((await createDeviceWifiService({resolveTarget:async()=>({ok:false,code:'STATUS_FAILED'})}).view({deviceId:'test'})).code,'STATUS_FAILED');
});

test('failure of the optional network list does not discard known Wi-Fi state', async () => {
  const {service,calls} = fixture({outputs:{status:[ok(connected('Current'))], 'list-scan-results':[ {ok:false} ]}});
  const result=await service.view({deviceId:'test'});
  assert.equal(result.ok,true); assert.equal(result.ssid,'Current'); assert.equal(result.scanError,'SCAN_FAILED');
  assert.deepEqual(calls,[['status'],['list-scan-results']]);
});

test('a disconnect during saved-profile enrichment overrides partial success; unsupported enrichment does not', async () => {
  for (const code of ['DEVICE_UNAVAILABLE', 'UNSUPPORTED']) {
    const {service} = fixture({ outputs:{ status:[ok(connected('Current'))],
      'list-scan-results':[ok(scanHeader+row(1,'Nearby','[ESS]'))], 'list-networks':[{ok:false,code}] } });
    const partial = [];
    const result = await service.view({deviceId:'test'}, value => partial.push(value));
    assert.equal(partial.at(-1).networks[0].ssid,'Nearby');
    if (code === 'DEVICE_UNAVAILABLE') assert.deepEqual(result, {ok:false,code});
    else { assert.equal(result.ok,true); assert.equal(result.canWrite,true); assert.equal(result.networks[0].ssid,'Nearby'); }
  }
});

test('cached read is available over wireless, but all mutations are rejected', async () => {
  const { service, calls } = fixture({ canWrite: false, outputs: { 'list-scan-results': [ok(scanHeader + row(1, 'Nearby', '[ESS]'))] } });
  const args = { deviceId: 'test' };
  assert.equal((await service.status(args)).canWrite, false);
  assert.equal((await service.scan({ ...args, refresh: false })).networks[0].ssid, 'Nearby');
  for (const response of [await service.scan({ ...args, refresh: true }), await service.setEnabled({ ...args, enabled: false }), await service.connect({ ...args, ssid: 'Nearby', security: 'open' }),
    await service.connect({ ...args, ssid: 'Nearby', security: 'wpa2', useSaved: true }), await service.openSettings(args)]) {
    assert.deepEqual(response, { ok: false, code: 'READ_ONLY' });
  }
  assert.deepEqual(calls.map(([command]) => command), ['status', 'status', 'list-scan-results', 'list-networks']);
});

test('same SSID on an open network does not confirm the selected protected network', async () => {
  const info = type => ok(connected('Office').trimEnd() + `, Security type: ${type}\n`);
  const { service, calls } = fixture({ outputs: { status: [info(0)] } });
  assert.equal((await service.status({ deviceId: 'test' })).currentSecurity, 'open');
  const reply = await service.connect({ deviceId: 'test', ssid: 'Office', security: 'wpa2', password: 'test-1234' });
  assert.deepEqual(reply, { ok: false, code: 'CONNECTION_UNCONFIRMED' });
  assert.equal(calls.filter(([name]) => name === 'connect-network').length, 1);
});

test('explicit scan waits for fresh radio results, parses Android radio columns and deduplicates only matching security', async () => {
  const stale = scanHeader + row(1, 'Old', '[ESS]', { age: '>1000.0' });
  const fresh = scanHeader + row(2, ' Lab Wi-Fi', '[RSN-PSK-CCMP][ESS]') + row(3, ' Lab Wi-Fi', '[WPA2-PSK-CCMP][ESS]', { rssi: '-40' }) +
    row(4, ' Lab Wi-Fi', '[ESS]', { rssi: '-55' }) + row(5, 'Enterprise [test]', '[RSN-EAP/SHA1-CCMP][ESS]') +
    row(6, 'SAE', '[RSN-SAE-CCMP][ESS]') + row(7, 'Transition', '[WPA2-PSK-CCMP][RSN-PSK+SAE-CCMP][ESS]') + row(8, '', '[ESS]');
  const { service, calls } = fixture({ outputs: { 'list-scan-results': [ok(stale), ok(fresh)] } });
  const result = await service.scan({ deviceId: 'test', refresh: true });
  assert.equal(result.scanFresh, true);
  assert.deepEqual(result.networks, [
    { ssid: ' Lab Wi-Fi', security: 'wpa2', rssi: -40 }, { ssid: ' Lab Wi-Fi', security: 'open', rssi: -55 },
    { ssid: 'Enterprise [test]', security: 'unsupported', rssi: -68 }, { ssid: 'SAE', security: 'wpa3', rssi: -68 },
    { ssid: 'Transition', security: 'wpa2', rssi: -68 }
  ]);
  assert.deepEqual(calls.map(([command]) => command), ['status', 'start-scan', 'list-scan-results', 'list-scan-results', 'list-networks']);
});

test('no new scan leaves cached data marked stale; Wi-Fi disabled scan does not toggle or scan', async () => {
  const cached = fixture({ outputs: { 'list-scan-results': [ok(scanHeader + row(1, 'Old', '[ESS]', { age: '21.000' }))] } });
  const result = await cached.service.scan({ deviceId: 'test', refresh: true });
  assert.equal(result.scanFresh, false);
  assert.equal(result.networks[0].ssid, 'Old');

  const disabled = fixture({ outputs: { status: [ok(OFF)] } });
  assert.equal((await disabled.service.scan({ deviceId: 'test', refresh: true })).code, 'WIFI_DISABLED');
  assert.deepEqual(disabled.calls, [['status']]);
});

test('on/off returns the switch after readback, not after the shell accepts it', async () => {
  const { service, calls } = fixture({ outputs: { status: [ok(OFF), ok(OFF), ok(DISCONNECTED)] } });
  const result = await service.setEnabled({ deviceId: 'test', enabled: true });
  assert.equal(result.enabled, true);
  assert.deepEqual(calls, [['status'], ['set-wifi-enabled', 'enabled'], ['status'], ['status']]);

  const blocked = fixture({ outputs: { status: [ok(OFF)] } });
  assert.equal((await blocked.service.setEnabled({ deviceId: 'test', enabled: true })).code, 'SWITCH_FAILED');
});

test('secure join confirms the exact SSID twice, without an open connection using the same secret path', async () => {
  const targetSSID = '办公网络 [东]';
  const secret = "d'oll$\"ar123";
  const { service, calls } = fixture({ outputs: { status: [ok(DISCONNECTED), ok(connected(targetSSID + '-5G')), ok(connected(targetSSID)), ok(DISCONNECTED), ok(connected(targetSSID)), ok(connected(targetSSID))] } });
  const result = await service.connect({ deviceId: 'test', ssid: targetSSID, security: 'wpa2', password: secret });
  assert.equal(result.ssid, targetSSID);
  assert.equal(result.connectionKnown, true);
  assert.deepEqual(calls[1], ['connect-network', targetSSID, 'wpa2', secret]);
  assert.equal(calls.filter(([command]) => command === 'status').length, 6);
  assert.doesNotMatch(JSON.stringify(result), /d'oll/);

  const open = fixture({ outputs: { status: [ok(DISCONNECTED), ok(connected('Open')), ok(connected('Open'))] } });
  assert.equal((await open.service.connect({ deviceId: 'test', ssid: 'Open', security: 'open', password: '' })).ok, true);
  assert.deepEqual(open.calls[1], ['connect-network', 'Open', 'open']);
});

test('acceptance without target link is not success, and rejection/throw text cannot escape', async () => {
  const args = { deviceId: 'test', ssid: 'Target', security: 'wpa3', password: 's3cret-thrown' };
  const timedOut = fixture({ outputs: { status: [ok(connected('Another network'))] } });
  assert.equal((await timedOut.service.connect(args)).code, 'CONNECTION_UNCONFIRMED');

  const fail = fixture({ privateOutput: ok('Connection failed\nsecret: ' + args.password) });
  assert.deepEqual(await fail.service.connect(args), { ok: false, code: 'CONNECT_FAILED' });
  const thrown = fixture({ privateOutput: new Error(args.password) });
  assert.deepEqual(await thrown.service.connect(args), { ok: false, code: 'CONNECT_FAILED' });
});

test('password failure is reported separately only for fresh target-specific Android evidence', async () => {
  const args = { deviceId: 'test', ssid: 'Target', security: 'wpa3', password: 'fixture-secret' };
  const states = [2, 3].map(wrongPasswordCount => ({ networkId: 6, wrongPasswordCount, disabledByWrongPassword: true }));
  const reads = [];
  const f = fixture({ readWifiPasswordState: async (target, ssid, security) => {
    reads.push([target.transportId, ssid, security]);
    return states.shift();
  } });
  assert.deepEqual(await f.service.connect(args), { ok: false, code: 'WRONG_PASSWORD' });
  assert.deepEqual(reads, [['71', 'Target', 'wpa3'], ['71', 'Target', 'wpa3']]);
  assert.equal(f.calls.filter(([command]) => command === 'connect-network').length, 1);

  const unchanged = { networkId: 6, wrongPasswordCount: 2, disabledByWrongPassword: true };
  for (const before of [null, unchanged]) {
    const replies = [before, unchanged];
    const stable = fixture({ readWifiPasswordState: async () => replies.shift() });
    assert.deepEqual(await stable.service.connect(args), { ok: false, code: 'CONNECTION_UNCONFIRMED' });
  }
  const broken = fixture({ readWifiPasswordState: async () => { throw new Error(args.password); } });
  assert.deepEqual(await broken.service.connect(args), { ok: false, code: 'CONNECTION_UNCONFIRMED' });
  const success = fixture({ outputs: { status: [ok(DISCONNECTED), ok(connected('Target'))] }, readWifiPasswordState: async () => unchanged });
  assert.equal((await success.service.connect(args)).ssid, 'Target');
});

test('immediate rejection and delayed wrong-password evidence stop early without retrying a credential write', async () => {
  const args = { deviceId: 'test', ssid: 'Target', security: 'wpa2', password: 'fixture-secret' };
  for (const [privateOutput, expectedMs] of [[ok('Connection failed'), 0], [{ ok: false, stdout: '' }, 0], [ok('Connection initiated'), 1300]]) {
    let elapsed = 0, reads = 0;
    const f = fixture({ privateOutput, onSleep: async ms => { elapsed += ms; },
      readWifiPasswordState: async () => ({ networkId: 1, wrongPasswordCount: reads++, disabledByWrongPassword: true }) });
    assert.deepEqual(await f.service.connect(args), { ok: false, code: 'WRONG_PASSWORD' });
    assert.equal(elapsed, expectedMs);
    assert.equal(f.calls.filter(([command]) => command === 'connect-network').length, 1);
  }
  const samples = [null, 7, 8, 8].map((networkId, i) => ({ networkId, wrongPasswordCount: i < 2 ? 0 : 1, disabledByWrongPassword: i >= 2 }));
  const replaced = fixture({ readWifiPasswordState: async () => samples.shift() });
  assert.equal((await replaced.service.connect(args)).code, 'CONNECTION_UNCONFIRMED');
});

test('explicit missing IP is not success; a later DHCP lease can still confirm and device loss takes precedence', async () => {
  const args = { deviceId: 'test', ssid: 'Target', security: 'wpa2', password: 'fixture-secret' };
  const link = ip => ok(connected('Target').replace('Supplicant state', 'IP: ' + ip + ', Supplicant state'));
  const previous = fixture({ outputs: { status: [link('null')] } });
  assert.equal((await previous.service.connect(args)).code, 'IP_UNAVAILABLE');
  assert.deepEqual(previous.calls, [['status']]);
  for (const [tail, expected] of [[[], 'IP_UNAVAILABLE'], [[link('/192.0.2.18')], undefined], [[{ ok: false, code: 'DEVICE_UNAVAILABLE' }], 'DEVICE_UNAVAILABLE']]) {
    const f = fixture({ outputs: { status: [ok(DISCONNECTED), link('/0.0.0.0'), link('null'), ...tail] } });
    const reply = await f.service.connect(args);
    assert.equal(reply.code, expected);
    assert.equal(reply.ok, !expected);
    assert.equal(f.calls.filter(([command]) => command === 'connect-network').length, 1);
  }
});

test('same current SSID is not reconfigured, and invalid requests never run credential command', async () => {
  const { service, calls } = fixture({ outputs: { status: [ok(connected('Already'))] } });
  const args = { deviceId: 'test', ssid: 'Already', security: 'wpa2', password: 'valid-passphrase' };
  assert.equal((await service.connect(args)).alreadyConnected, true);
  assert.equal((await service.connect({ ...args, ssid: 'x\r\nfoo' })).code, 'INVALID_NETWORK');
  assert.equal((await service.connect({ ...args, security: 'unsupported' })).code, 'INVALID_NETWORK');
  assert.equal((await service.connect({ ...args, password: 'short' })).code, 'INVALID_PASSWORD');
  assert.equal((await service.connect({ ...args, password: 'a'.repeat(64) })).code, 'INVALID_PASSWORD');
  assert.deepEqual(calls, [['status']]);
});

test('only one mutation can be in progress; an unplugged transport is not followed to a new device', async () => {
  let started;
  const waiting = new Promise(resolve => { started = resolve; });
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  const { service, calls } = fixture({ onSleep: async () => { started(); await paused; }, outputs: { status: [ok(DISCONNECTED), { ok: false, code: 'DEVICE_UNAVAILABLE' }] } });
  const args = { deviceId: 'test' };
  const joining = service.connect({ ...args, ssid: 'Target', security: 'open' });
  await waiting;
  assert.deepEqual(await service.setEnabled({ ...args, enabled: false }), { ok: false, code: 'BUSY' });
  release();
  assert.equal((await joining).code, 'DEVICE_UNAVAILABLE');
  assert.equal(calls.some(([command]) => command === 'set-wifi-enabled'), false);
});

test('unsupported ROM and unavailable targets get distinct stable errors', async () => {
  const { service, calls } = fixture({ outputs: { status: [ok('Unknown command: status')] } });
  assert.deepEqual(await service.status({ deviceId: 'test' }), { ok: false, code: 'UNSUPPORTED' });
  assert.deepEqual(await service.status({ deviceId: 'unknown' }), { ok: false, code: 'DEVICE_UNAVAILABLE' });
  assert.deepEqual(calls, [['status']]);
});

test('scan annotates only unambiguous saved profiles; device IDs and opaque output stay private', async () => {
  const available = scanHeader + row(1, ' Office [East]', '[RSN-PSK-CCMP][ESS]') + row(2, ' Office [East]', '[ESS]') +
    row(3, 'Ambiguous', '[RSN-PSK-CCMP][ESS]') + row(4, 'Separate', '[RSN-SAE-CCMP][ESS]') +
    row(5, 'Wrong security', '[RSN-PSK-CCMP][ESS]');
  const saved = savedHeader + profile(871, ' Office [East]', 'wpa2-psk') + profile(871, ' Office [East]', 'wpa3-sae^') + profile(872, 'Ambiguous', 'PSK/SAE^') +
    profile(873, 'Ambiguous', 'wpa2-psk') + profile(874, 'Separate', 'wpa3-sae') + profile(875, 'Wrong security', 'open') +
    profile(876, 'Not nearby', 'wpa3 enterprise 192-bit');
  const { service, calls } = fixture({ outputs: { 'list-scan-results': [ok(available)], 'list-networks': [ok(saved)] } });
  const reply = await service.scan({ deviceId: 'test', refresh: false });
  assert.deepEqual(reply.networks.filter(network => network.saved).map(({ ssid, security }) => [ssid, security]), [
    [' Office [East]', 'wpa2'], ['Separate', 'wpa3']
  ]);
  assert.doesNotMatch(JSON.stringify(reply), /871|874|Not nearby|networkId/);
  assert.equal(calls.filter(([command]) => command === 'list-networks').length, 1);
});

test('saved connection re-reads the profile and calls only the saved-network adapter before confirmation', async () => {
  const ssid = 'Saved Office';
  const args = { deviceId: 'test', ssid, security: 'wpa2', useSaved: true };
  const { service, calls } = fixture({ outputs: {
    status: [ok(DISCONNECTED), ok(DISCONNECTED), ok(connected(ssid)), ok(connected(ssid))],
    'list-scan-results': [ok(scanHeader + row(1, ssid, '[RSN-PSK-CCMP][ESS]'))],
    'list-networks': [ok(savedHeader + profile(30, ssid, 'wpa2-psk')), ok(savedHeader + profile(43, ssid, 'wpa2-psk'))]
  } });
  assert.equal((await service.scan({ deviceId: 'test', refresh: false })).networks[0].saved, true);
  assert.equal((await service.connect(args)).ssid, ssid);
  assert.deepEqual(calls.filter(([name]) => /connect/.test(name)), [['connect-saved', '43']]);
  assert.equal(calls.filter(([name]) => name === 'list-networks').length, 2);
  assert.deepEqual(await service.connect({ ...args, password: 'not-a-saved-password' }), { ok: false, code: 'INVALID_PASSWORD' });
});

test('missing, unparseable or duplicate saved profiles fail closed without a password fallback', async () => {
  const args = { deviceId: 'test', ssid: 'Office', security: 'wpa2', useSaved: true };
  for (const stdout of ['No networks\n', 'OEM output with no known schema', savedHeader + profile(1, 'Office', 'open'),
    savedHeader + profile(1, 'Office', 'PSK') + profile(2, 'Office', 'wpa2-psk'),
    savedHeader + profile(1, 'Office', 'PSK') + profile(1, 'Other Office', 'PSK')]) {
    const { service, calls } = fixture({ outputs: { 'list-networks': [ok(stdout)] } });
    assert.deepEqual(await service.connect(args), { ok: false, code: 'SAVED_NETWORK_UNAVAILABLE' });
    assert.deepEqual(calls, [['status'], ['list-networks']]);
  }
});

test('saved adapter rejection and accepted-but-unconfirmed link stay distinct; Settings opens only through its action', async () => {
  const args = { deviceId: 'test', ssid: 'Office', security: 'wpa3', useSaved: true };
  const outputs = { 'list-networks': [ok(savedHeader + profile(15, 'Office', 'SAE'))] };
  const denied = fixture({ outputs, savedOutput: { ok: false, stderr: 'Permission Denial: private details' } });
  assert.deepEqual(await denied.service.connect(args), { ok: false, code: 'SAVED_CONNECT_UNAVAILABLE' });
  assert.equal(denied.calls.some(([name]) => name === 'open-wifi-settings'), false);
  assert.deepEqual(await denied.service.openSettings({ deviceId: 'test' }), { ok: true });
  assert.deepEqual(denied.calls.at(-1), ['open-wifi-settings']);

  const timeout = fixture({ outputs });
  assert.equal((await timeout.service.connect(args)).code, 'CONNECTION_UNCONFIRMED');
  const noSettings = fixture({ settingsOutput: { ok: false, error: 'sensitive output' } });
  assert.deepEqual(await noSettings.service.openSettings({ deviceId: 'test' }), { ok: false, code: 'UNSUPPORTED' });
});
