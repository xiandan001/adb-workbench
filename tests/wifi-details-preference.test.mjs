import test from 'node:test';
import assert from 'node:assert/strict';
import { WIFI_DETAILS_EXPANDED_KEY, readWifiDetailsExpanded, rememberWifiDetailsExpanded } from '../src/shared/wifiDetailsPreference.js';

test('Wi-Fi details default to expanded and remember only the last explicit boolean across openings', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  assert.equal(readWifiDetailsExpanded(storage), true);
  assert.equal(values.size, 0, 'reading the default does not create a written preference');
  rememberWifiDetailsExpanded(false, storage);
  assert.equal(readWifiDetailsExpanded(storage), false);
  assert.deepEqual([...values], [[WIFI_DETAILS_EXPANDED_KEY, 'false']]);
  rememberWifiDetailsExpanded(true, storage);
  assert.equal(readWifiDetailsExpanded(storage), true);
  rememberWifiDetailsExpanded('SSID/password', storage);
  assert.deepEqual([...values], [[WIFI_DETAILS_EXPANDED_KEY, 'true']]);
});

test('unavailable or malformed Wi-Fi detail storage falls back safely', () => {
  const unavailable = { getItem() { throw Error('denied'); }, setItem() { throw Error('denied'); } };
  assert.equal(readWifiDetailsExpanded(unavailable), true);
  assert.doesNotThrow(() => rememberWifiDetailsExpanded(false, unavailable));
  assert.equal(readWifiDetailsExpanded({ getItem: () => '{"ssid":"unexpected"}' }), true);
});
