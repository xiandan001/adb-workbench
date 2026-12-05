import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validPassword } from '../electron/lib/wifi-password-format.mjs';

test('Wi-Fi form and service use Android passphrase byte limits without normalizing the credential', () => {
  assert.equal(validPassword('wpa2', '1234567'), false);
  assert.equal(validPassword('wpa2', '12345678'), true);
  assert.equal(validPassword('wpa2', '测密码'), true);
  assert.equal(validPassword('wpa3', 'A'), true);
  assert.equal(validPassword('wpa2', '测'.repeat(21)), true);
  assert.equal(validPassword('wpa3', '测'.repeat(22)), false);
  for (const credential of ['1234567\n', '12345678\ud800', 'F'.repeat(64), '']) assert.equal(validPassword('wpa2', credential), false);
  assert.equal(validPassword('open', undefined), true);
});
