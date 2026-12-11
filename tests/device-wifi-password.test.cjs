const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseWifiPasswordState, isFreshWrongPassword, freshConnectionFailure } = require('../electron/lib/device-wifi-password.cjs');

const wrong = 'NETWORK_SELECTION_DISABLED_BY_WRONG_PASSWORD';
const profile = (id, ssid = 'Office [East]', keyMgmt = 'WPA_PSK', reason = wrong, count = 1) =>
  `- DSBLE ID: ${id} SSID: "${ssid}" PROVIDER-NAME: null BSSID: null\n` +
  ` NetworkSelectionStatus NETWORK_SELECTION_PERMANENTLY_DISABLED\n` +
  (reason ? ` mNetworkSelectionDisableReason ${reason}\n` : '') +
  (count ? `${wrong} counter:${count}\n` : '') + ` KeyMgmt: ${keyMgmt} Protocols: RSN\n PSK/SAE: fixture-must-stay-private\n`;
const dump = (...rows) => `WifiConfigManager - Configured networks Begin ----\n${rows.join('\n')}` +
  'WifiConfigManager - Configured networks End ----\n';
const selected = (value, security = 'wpa2') => parseWifiPasswordState(value, 'Office [East]', security);

test('authentication and DHCP require their own fresh counters; neither proves an incorrect password', () => {
  for (const [suffix, outcome] of [['AUTHENTICATION_FAILURE', 'AUTH_FAILED'], ['DHCP_FAILURE', 'IP_UNAVAILABLE']]) {
    const reason = 'NETWORK_SELECTION_DISABLED_' + suffix;
    const state = (id, count) => selected(dump(profile(id, undefined, undefined, reason, count).replace(wrong, reason)));
    const prior = state(16, 2), current = state(16, 3);
    assert.equal(isFreshWrongPassword(prior, current), false);
    assert.equal(freshConnectionFailure(prior, current), outcome);
    assert.equal(freshConnectionFailure(prior, prior), '');
    assert.equal(freshConnectionFailure(prior, state(17, 4)), '');
  }
});

test('only a freshly incremented current wrong-password reason from the selected configured network is used', () => {
  const stale = selected(dump(profile(16, undefined, undefined, wrong, 3)));
  const fresh = selected(dump(profile(16, undefined, undefined, wrong, 4)));
  assert.deepEqual(fresh, { networkId: 16, wrongPasswordCount: 4, disabledByWrongPassword: true });
  assert.equal(isFreshWrongPassword(stale, fresh), true);
  assert.equal(isFreshWrongPassword(stale, stale), false);
  assert.equal(isFreshWrongPassword(fresh, stale), false);
  assert.equal(isFreshWrongPassword(stale, selected(dump(profile(42)))), false, 'a different configured id can have old reasons');
  assert.equal(isFreshWrongPassword(stale, selected(dump(profile(16, undefined, undefined, 'NETWORK_SELECTION_DISABLED_AUTHENTICATION_FAILURE', 6)))), false);
  assert.doesNotMatch(JSON.stringify(fresh), /fixture-must-stay-private/);
});

test('explicitly absent baseline can confirm a new matching profile; ambiguous, other, unsupported and incomplete data cannot', () => {
  const empty = selected(dump(profile(21, 'Office [East]-guest')));
  assert.deepEqual(empty, { networkId: null, wrongPasswordCount: 0, disabledByWrongPassword: false });
  const fresh = selected(dump(profile(17)));
  assert.equal(isFreshWrongPassword(empty, fresh), true);
  assert.equal(isFreshWrongPassword(null, fresh), false);
  assert.equal(selected(dump(profile(17), profile(18))), null);
  assert.equal(selected(dump(profile(17)) + dump(profile(18))), null);
  assert.equal(selected(profile(17)), null);
  assert.equal(selected(dump(profile(17)).split('WifiConfigManager - Configured networks End')[0]), null);
  assert.equal(isFreshWrongPassword(empty, selected(dump(profile(15, 'Other'), profile(17, undefined, 'WPA_EAP')))), false);
  assert.equal(isFreshWrongPassword(empty, selected(dump(profile(17)), 'wpa3')), false);
  assert.equal(isFreshWrongPassword(empty, selected(dump(profile(17, undefined, 'SAE')), 'wpa3')), true);
});
