'use strict';

const LIMIT = 1024 * 1024;
const BEGIN = 'WifiConfigManager - Configured networks Begin ----';
const END = 'WifiConfigManager - Configured networks End ----';
const RECORD_START = /^\s*(?:\* |- DSBLE )?ID: /;
const HEADER = /^\s*(?:\* |- DSBLE )?ID: (\d{1,10}) SSID: (.+?) PROVIDER-NAME: /;
const KEY_MGMT = /^\s*KeyMgmt:([ A-Z0-9_?-]*) Protocols:/;
const DISABLE_REASON = /^\s*mNetworkSelectionDisableReason ([A-Z0-9_]+)\s*$/;
const WRONG_PASSWORD_COUNT = /^\s*NETWORK_SELECTION_DISABLED_BY_WRONG_PASSWORD counter:(\d{1,10})\s*$/;
const AUTH_COUNT = /^\s*NETWORK_SELECTION_DISABLED_AUTHENTICATION_FAILURE counter:(\d{1,10})\s*$/;
const DHCP_COUNT = /^\s*NETWORK_SELECTION_DISABLED_DHCP_FAILURE counter:(\d{1,10})\s*$/;
const WRONG_PASSWORD = 'NETWORK_SELECTION_DISABLED_BY_WRONG_PASSWORD';
const WPA2 = /^(?:WPA_PSK|WPA2_PSK|FT_PSK|WPA_PSK_SHA256)$/;
const WPA3 = /^(?:SAE|FT_SAE)$/;
const absent = () => ({ networkId: null, wrongPasswordCount: 0, disabledByWrongPassword: false });

function singleField(lines, pattern) {
  const values = lines.map(line => pattern.exec(line)?.[1]).filter(value => value !== undefined);
  return values.length > 1 ? null : values[0];
}

function parseProfile(lines, ssid, security) {
  const header = HEADER.exec(lines[0]);
  if (!header) return null;
  if (header[2] !== `"${ssid}"`) return absent();
  const keyManagement = singleField(lines, KEY_MGMT);
  if (!keyManagement) return null;
  const keys = keyManagement.trim().split(/ +/);
  const hasWpa2 = keys.some(key => WPA2.test(key));
  const hasWpa3 = keys.some(key => WPA3.test(key));
  if (security === 'wpa2' ? !hasWpa2 : !hasWpa3) return absent();
  if (keys.some(key => !WPA2.test(key) && !WPA3.test(key))) return null;
  const reason = singleField(lines, DISABLE_REASON);
  const count = singleField(lines, WRONG_PASSWORD_COUNT);
  const auth = singleField(lines, AUTH_COUNT), dhcp = singleField(lines, DHCP_COUNT);
  const networkId = Number(header[1]);
  if (reason === null || [networkId, count, auth, dhcp].some(value => value === null || Number(value) > 0x7fffffff)) return null;
  return { networkId, wrongPasswordCount: Number(count || 0), disabledByWrongPassword: reason === WRONG_PASSWORD,
    ...(auth && { authCount: Number(auth) }), ...(dhcp && { dhcpCount: Number(dhcp) }),
    ...(reason === 'NETWORK_SELECTION_DISABLED_AUTHENTICATION_FAILURE' && { authFailed: true }),
    ...(reason === 'NETWORK_SELECTION_DISABLED_DHCP_FAILURE' && { dhcpFailed: true }) };
}

function parseWifiPasswordState(output, ssid, security) {
  if (typeof output !== 'string' || Buffer.byteLength(output) > LIMIT || !['wpa2', 'wpa3'].includes(security)) return null;
  const lines = output.split(/\r?\n/);
  const begin = lines.indexOf(BEGIN), end = lines.indexOf(END);
  if (begin < 0 || end <= begin || begin !== lines.lastIndexOf(BEGIN) || end !== lines.lastIndexOf(END)) return null;
  const starts = [];
  for (let i = begin + 1; i < end; i++) if (RECORD_START.test(lines[i])) starts.push(i);
  if (lines.slice(begin + 1, starts[0] ?? end).some(line => line.trim())) return null;
  let selected = absent();
  for (let i = 0; i < starts.length; i++) {
    const profile = parseProfile(lines.slice(starts[i], starts[i + 1] ?? end), ssid, security);
    if (!profile) return null;
    if (profile.networkId === null) continue;
    if (selected.networkId !== null) return null;
    selected = profile;
  }
  return selected;
}

function freshConnectionFailure(before, after) {
  if (!before || !Number.isInteger(after?.networkId) || (before.networkId !== null && before.networkId !== after.networkId)) return '';
  if (after.disabledByWrongPassword && after.wrongPasswordCount > before.wrongPasswordCount) return 'WRONG_PASSWORD';
  if (after.authFailed && after.authCount > (before.authCount ?? 0)) return 'AUTH_FAILED';
  if (after.dhcpFailed && after.dhcpCount > (before.dhcpCount ?? 0)) return 'IP_UNAVAILABLE';
  return '';
}

const isFreshWrongPassword = (before, after) => freshConnectionFailure(before, after) === 'WRONG_PASSWORD';
module.exports = { parseWifiPasswordState, isFreshWrongPassword, freshConnectionFailure };
