'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const { wifiStatusScope, readStatusLink, readCurrentNetworkLink, sameWifiLink } = require('./device-wifi-details.cjs');
const { freshConnectionFailure } = require('./device-wifi-password.cjs');
const { validPassword } = require('./wifi-password-format.mjs');

const CONNECT_POLL_LIMIT = 18;
const SCAN_DELAYS_MS = [550, 800, 1050, 1300, 1500];
const VALID_SECURITY = new Set(['open', 'wpa2', 'wpa3']);
const UNSUPPORTED_COMMAND = /^(?:Unknown command\b|cmd: (?:Can't find service|Unknown command)\b|(?:java\.lang\.)?SecurityException\b|Permission Denial\b|Exception occurred while executing\b[^\n]*\n\s*(?:java\.lang\.)?SecurityException\b)/im;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const UNSAFE_SSID = /[\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufffd]/;
const UNKNOWN_SSID = /^<unknown ssid>$/i;
const CONNECTED_SECURITY = { 0: 'open', 2: 'wpa2', 4: 'wpa3' };
const SAVED_SECURITY = new Map([
  ['open', 'open'], ['psk', 'wpa2'], ['wpa2-psk', 'wpa2'], ['sae', 'wpa3'], ['wpa3-sae', 'wpa3']
]);
const failures = code => ({ ok: false, code });

function validSsid(ssid) {
  return typeof ssid === 'string' && ssid.length > 0 && ssid.length <= 32 && ssid.trim() !== '' &&
    Buffer.byteLength(ssid) <= 32 && Buffer.from(ssid).toString() === ssid &&
    !CONTROL.test(ssid) && !UNSAFE_SSID.test(ssid) && !UNKNOWN_SSID.test(ssid);
}

function parseStatus(stdout) {
  const lines = stdout.split(/\r?\n/);
  const switches = lines.map(line => /^Wifi is (enabled|disabled)\s*$/i.exec(line)).filter(Boolean);
  if (switches.length !== 1) return null;
  const enabled = switches[0][1].toLowerCase() === 'enabled';
  if (!enabled) return { enabled, ssid: '', connectionKnown: true };

  // Some rooted images print every client interface. If no primary stanza is
  // marked, don't report an SSID selected arbitrarily from conflicting states.
  const scope = wifiStatusScope(lines);
  const states = scope.flatMap(line => {
    if (/^Wifi is not connected\s*$/i.test(line)) return [''];
    const reported = /^Wifi is connected to (.+)$/i.exec(line)?.[1];
    if (reported === undefined) return [];
    const quoted = reported.startsWith('"') && reported.endsWith('"');
    // Bare hex from WifiInfo represents a non-UTF-8 SSID, not a printable SSID.
    if (!quoted && (/^[\da-f]+$/i.test(reported) || reported.startsWith('"') || reported.endsWith('"'))) return [null];
    const ssid = quoted ? reported.slice(1, -1) : reported;
    return [validSsid(ssid) ? ssid : null];
  });
  const connectionKnown = states.length > 0 && states[0] !== null && states.every(value => value === states[0]);
  const details = scope.filter(line => /^WifiInfo:/i.test(line));
  const security = details.length === 1 && /,\s+Security type:\s*(\d+)(?=\s*(?:,\s+Supplicant state:|$))/i.exec(details[0])?.[1];
  const currentSecurity = connectionKnown && states[0] && security ? CONNECTED_SECURITY[security] || 'unsupported' : undefined;
  return { enabled, ssid: connectionKnown ? states[0] : '', connectionKnown, ...(currentSecurity ? { currentSecurity } : {}) };
}

function matchesNetwork(state, ssid, security) {
  if (!state.ok || !state.enabled || !state.connectionKnown || state.ssid !== ssid) return false;
  // Android can upgrade a WPA2/SAE transition network to SAE, but a same-name
  // open network must never satisfy a request for a protected network.
  return !state.currentSecurity || state.currentSecurity === security ||
    (security === 'wpa2' && state.currentSecurity === 'wpa3');
}

function securityType(flags) {
  if (/WEP|WAPI|EAP|SUITE[-_]B|DPP|OWE|PASSPOINT|\?/i.test(flags)) return 'unsupported';
  // Prefer the compatible PSK mode for transition APs; Android may upgrade it to SAE.
  if (/\[(?:RSN|WPA2)[^\]]*\bPSK\b/i.test(flags)) return 'wpa2';
  if (/\[(?:RSN|WPA3)[^\]]*\bSAE\b/i.test(flags)) return 'wpa3';
  return /^(?:\[(?:ESS|IBSS|WPS|MFPC|MFPR|UTF-8|MBO|OCE)\])+$/i.test(flags) ? 'open' : 'unsupported';
}

function parseScanResults(stdout) {
  if (/^\s*No scan results\s*$/i.test(stdout)) return { networks: [], newestAgeMs: Infinity };
  const lines = stdout.split(/\r?\n/);
  const header = lines.findIndex(line => /^\s*BSSID\s+Frequency\s+RSSI\s+Age(?:\(sec\))?\s+SSID\s+Flags\s*$/i.test(line));
  if (header < 0) return null;
  const strongest = new Map();
  let newestAgeMs = Infinity;
  let parsedRows = 0;
  for (const line of lines.slice(header + 1)) {
    const row = /^\s*(?:[\da-f]{2}:){5}[\da-f]{2}\s+\d+\s+(-?\d+)(?:\([^)]*\))?\s+([\d.,]+|>1000[.,]0|___\?___) (.*)$/i.exec(line);
    if (!row) continue;
    // Stock Android pads the SSID to 32 code units. Keep meaningful leading
    // spaces and brackets in the name; fall back to the compact OEM format.
    const columns = row[3];
    const fixed = /^ ((?:\[[^\]]*\])*)\s*$/.exec(columns.slice(32));
    const compact = /^(.*?)\s+((?:\[[^\]]*\])+)[ \t]*$/.exec(columns);
    if (!fixed && !compact) continue;
    const ssid = (fixed ? columns.slice(0, 32) : compact[1].trimStart()).trimEnd();
    const rssi = Number(row[1]);
    parsedRows++;
    const ageMs = Number(row[2].replace(',', '.')) * 1000;
    if (Number.isFinite(ageMs)) newestAgeMs = Math.min(newestAgeMs, ageMs);
    if (!validSsid(ssid) || rssi < -127 || rssi >= 0) continue;
    const security = securityType(fixed ? fixed[1] : compact[2]);
    const key = `${security}\0${ssid}`;
    if (!strongest.has(key) || strongest.get(key).rssi < rssi) strongest.set(key, { ssid, security, rssi });
  }
  if (!parsedRows && lines.slice(header + 1).some(line => line.trim())) return null;
  return { networks: [...strongest.values()].sort((a, b) => b.rssi - a.rssi).slice(0, 200), newestAgeMs };
}

function parseSavedProfiles(stdout) {
  if (/^\s*No networks\s*$/i.test(stdout)) return new Map();
  const lines = stdout.split(/\r?\n/).filter(line => line.trim());
  if (!/^\s*Network\s+Id\s+SSID\s+Security\s+type\s*$/i.test(lines[0] || '')) return null;
  const profiles = new Map();
  const ids = new Map();
  for (const line of lines.slice(1)) {
    // AOSP formats the ID and SSID at widths 12 and 32 respectively. Use the
    // column boundaries rather than interpreting spaces in the network name.
    const columns = /^(.{12}) (.{32}) (\S.*?)\s*$/.exec(line);
    if (!columns) return null;
    const networkId = columns[1].trimEnd();
    const ssid = columns[2].trimEnd();
    if (!/^(?:0|[1-9]\d{0,9})$/.test(networkId) || Number(networkId) > 2147483647 ||
      (ids.has(networkId) && ids.get(networkId) !== ssid)) return null;
    // Some ROMs report a transition profile on two lines with the same network ID.
    ids.set(networkId, ssid);
    if (!validSsid(ssid)) continue;
    const modes = new Set(columns[3].split('/').map(token => SAVED_SECURITY.get(token.trim().toLowerCase().replace(/\^$/, ''))));
    for (const security of modes) {
      if (!security) continue;
      const key = `${security}\0${ssid}`;
      if (!profiles.has(key)) profiles.set(key, networkId);
      else if (profiles.get(key) !== networkId) profiles.set(key, null);
    }
  }
  return profiles;
}

function commandFailure(result, fallback) {
  if (result?.code === 'DEVICE_UNAVAILABLE' || result?.code === 'READ_ONLY' || result?.code === 'UNSUPPORTED' || result?.code === 'STATUS_FAILED') return result.code;
  if (UNSUPPORTED_COMMAND.test(result?.stdout || '') || UNSUPPORTED_COMMAND.test(result?.stderr || '')) return 'UNSUPPORTED';
  return result?.ok === true ? '' : fallback;
}

function createDeviceWifiService({ resolveTarget, runWifi, runPrivateWifi, runSavedWifi, openWifiSettings, readWifiConnectivity, readWifiPasswordState, sleep = delay }) {
  const pending = new Set();
  // The connected details panel opens just after the first status event. Keep only
  // its parsed link, for one matching read; never cache a write permission or a password.
  let openingLink = null;

  async function withTarget(args, writable, fallback, action) {
    const deviceId = args?.deviceId;
    if (typeof deviceId !== 'string' || !deviceId || deviceId.length > 255 || CONTROL.test(deviceId)) return failures('DEVICE_UNAVAILABLE');
    if (writable && pending.has(deviceId)) return failures('BUSY');
    if (writable) { pending.add(deviceId); openingLink = null; }
    try {
      const target = await resolveTarget(deviceId, { writable });
      if (target?.code === 'STATUS_FAILED') return failures('STATUS_FAILED');
      if (!target || target.id !== deviceId) return failures('DEVICE_UNAVAILABLE');
      if (writable && target.canWrite !== true) return failures('READ_ONLY');
      return await action(target);
    } catch {
      // Transport or OEM output may include sensitive arguments. Never relay it.
      return failures(fallback);
    } finally {
      if (writable) pending.delete(deviceId);
    }
  }

  async function readStatus(target, withLink = false, foreground = false) {
    const result = await runWifi(target, ['status'], { foreground });
    const code = commandFailure(result, 'STATUS_FAILED');
    if (code) return failures(code);
    const status = parseStatus(result.stdout || '');
    if (!status) return failures('STATUS_FAILED');
    const response = { ok: true, canWrite: target.canWrite === true, ...status };
    if (withLink && status.connectionKnown && status.ssid) response.link = readStatusLink(result.stdout, status);
    return response;
  }

  async function readDetails(target, addressOnly = false) {
    const first = openingLink;
    const reuse = !addressOnly && first && first.id === target.id && target.transportId && first.transportId === target.transportId &&
      performance.now() - first.at < 1500 && !pending.has(target.id);
    openingLink = null;
    const before = reuse ? first.status : await readStatus(target, true, true);
    if (!before.ok) return before;
    if (!before.link) return failures(before.connectionKnown ? 'NOT_CONNECTED' : 'DETAILS_FAILED');
    const basic = { ok: true, details: before.link.details };
    if (addressOnly && basic.details.ipv4?.length) return basic;
    if (!before.link.details.bssid || !readWifiConnectivity) return basic;
    let result;
    try { result = await readWifiConnectivity(target); } catch { /* basic status is still available */ }
    if (result?.code === 'DEVICE_UNAVAILABLE') return failures(result.code);
    const extra = result?.ok && readCurrentNetworkLink(result.stdout || '', before.link);
    if (!extra && !reuse) return basic;
    const after = await readStatus(target, true);
    if (!after.ok) return after;
    if (!after.link) return failures(after.connectionKnown ? 'NOT_CONNECTED' : 'DETAILS_FAILED');
    if (!sameWifiLink(before.link, after.link)) return failures('DETAILS_FAILED');
    return { ok: true, details: { ...after.link.details, ...extra } };
  }

  async function listScanResults(target, foreground = false) {
    const result = await runWifi(target, ['list-scan-results'], { foreground });
    const code = commandFailure(result, 'SCAN_FAILED');
    if (code) return failures(code);
    const scan = parseScanResults(result.stdout || '');
    return scan ? { ok: true, ...scan } : failures('SCAN_FAILED');
  }

  async function listSavedProfiles(target, foreground = false) {
    try {
      const result = await runWifi(target, ['list-networks'], { foreground });
      const code = commandFailure(result, 'SAVED_NETWORK_UNAVAILABLE');
      const profiles = code ? null : parseSavedProfiles(result.stdout || '');
      if (!profiles) return failures(code === 'DEVICE_UNAVAILABLE' ? code : 'SAVED_NETWORK_UNAVAILABLE');
      return { ok: true, profiles };
    } catch {
      return failures('SAVED_NETWORK_UNAVAILABLE');
    }
  }

  function annotateSavedNetworks(networks, saved) {
    return saved.ok ? networks.map(network => saved.profiles.get(`${network.security}\0${network.ssid}`) ? { ...network, saved: true } : network) : networks;
  }

  async function markSavedNetworks(target, networks) {
    return networks.length ? annotateSavedNetworks(networks, await listSavedProfiles(target)) : networks;
  }

  async function confirmNetwork(target, ssid, security, checkFailure) {
    const deadline = performance.now() + 18000;
    let matchingReads = 0;
    let checkedLastRead = false, missingAddress = false;
    for (let attempt = 0; attempt < CONNECT_POLL_LIMIT && performance.now() < deadline; attempt++) {
      await sleep(attempt === 0 ? 500 : 800);
      const { link, ...after } = await readStatus(target, true);
      if (!after.ok && after.code === 'DEVICE_UNAVAILABLE') return after;
      if (after.ok && !after.enabled) return failures('WIFI_DISABLED');
      const matches = matchesNetwork(after, ssid, security);
      missingAddress = matches && link?.missingAddress;
      matchingReads = matches && !missingAddress ? matchingReads + 1 : 0;
      if (matchingReads >= 2) return after;
      // A full Wi-Fi dump is relatively expensive. Probe only stalled joins at
      // 1.3 s and 4.5 s, never during the two consecutive success reads.
      checkedLastRead = !matchingReads && (attempt === 1 || attempt === 5);
      const reason = checkedLastRead && await checkFailure?.();
      if (reason) return failures(reason);
    }
    const reason = !matchingReads && !checkedLastRead && await checkFailure?.();
    return failures(reason || (missingAddress ? 'IP_UNAVAILABLE' : 'CONNECTION_UNCONFIRMED'));
  }

  async function passwordState(target, ssid, security) {
    if (security === 'open' || typeof readWifiPasswordState !== 'function') return null;
    try { return await readWifiPasswordState(target, ssid, security); }
    catch { return null; }
  }

  async function connectSaved(target, ssid, security, before) {
    const saved = await listSavedProfiles(target);
    if (!saved.ok) return saved;
    const networkId = saved.profiles.get(`${security}\0${ssid}`);
    if (!networkId) return failures('SAVED_NETWORK_UNAVAILABLE');
    if (matchesNetwork(before, ssid, security)) return { ...before, alreadyConnected: true };
    if (typeof runSavedWifi !== 'function') return failures('SAVED_CONNECT_UNAVAILABLE');
    const reply = await runSavedWifi(target, networkId);
    const code = commandFailure(reply, 'SAVED_CONNECT_UNAVAILABLE');
    if (reply?.code === 'SAVED_NETWORK_UNAVAILABLE') return failures(reply.code);
    if (code || /^\s*Connection failed\b/im.test(reply.stdout || '')) {
      return failures(code === 'DEVICE_UNAVAILABLE' || code === 'READ_ONLY' ? code : 'SAVED_CONNECT_UNAVAILABLE');
    }
    return confirmNetwork(target, ssid, security);
  }

  return {
    view: (args, onStatus) => withTarget(args, false, 'STATUS_FAILED', async target => {
      const { link, ...status } = await readStatus(target, true, true);
      if (!status.ok || !status.enabled) return status;
      if (link?.details.bssid && target.transportId && readWifiConnectivity && !pending.has(target.id)) {
        openingLink = { id:target.id, transportId:target.transportId, at:performance.now(), status:{...status,link} };
      }
      onStatus?.(status);
      try {
        const scan = await listScanResults(target, true);
        if (!scan.ok) return scan.code === 'DEVICE_UNAVAILABLE' ? scan : { ...status, scanError: scan.code };
        if (!scan.networks.length) return { ...status, networks: [] };
        onStatus?.({ ...status, networks: scan.networks });
        const saved = await listSavedProfiles(target, true);
        if (saved.code === 'DEVICE_UNAVAILABLE') return saved;
        return { ...status, networks: annotateSavedNetworks(scan.networks, saved) };
      } catch { return { ...status, scanError: 'SCAN_FAILED' }; }
    }),
    status: args => withTarget(args, false, 'STATUS_FAILED', target => readStatus(target, false, true)),
    details: args => withTarget(args, false, 'DETAILS_FAILED', async target => {
      if (args.expectedTransportId && (!target.canWrite || target.transportId !== args.expectedTransportId)) return failures('DEVICE_UNAVAILABLE');
      const result = await readDetails(target, Boolean(args.expectedTransportId));
      return result.ok && target.canWrite ? { ...result, transportId: target.transportId } : result;
    }),
    openSettings: args => withTarget(args, true, 'UNSUPPORTED', async target => {
      const code = commandFailure(await openWifiSettings?.(target), 'UNSUPPORTED');
      return code ? failures(code) : { ok: true };
    }),
    scan(args) {
      if (typeof args?.refresh !== 'boolean') return failures('SCAN_FAILED');
      return withTarget(args, args.refresh, 'SCAN_FAILED', async target => {
        const before = await readStatus(target);
        if (!before.ok) return before;
        if (!before.enabled) return failures('WIFI_DISABLED');
        if (!args.refresh) {
          const cached = await listScanResults(target);
          return cached.ok ? { ...before, networks: await markSavedNetworks(target, cached.networks) } : cached;
        }
        const start = performance.now();
        const code = commandFailure(await runWifi(target, ['start-scan']), 'SCAN_FAILED');
        if (code) return failures(code);
        let scan;
        for (const pollDelay of SCAN_DELAYS_MS) {
          await sleep(pollDelay);
          scan = await listScanResults(target);
          if (!scan.ok) return scan;
          if (scan.newestAgeMs <= performance.now() - start + 250) {
            return { ...before, networks: await markSavedNetworks(target, scan.networks), scanFresh: true };
          }
        }
        return { ...before, networks: await markSavedNetworks(target, scan.networks), scanFresh: false };
      });
    },
    setEnabled(args) {
      if (typeof args?.enabled !== 'boolean') return failures('SWITCH_FAILED');
      return withTarget(args, true, 'SWITCH_FAILED', async target => {
        const before = await readStatus(target);
        if (!before.ok || before.enabled === args.enabled) return before;
        const code = commandFailure(await runWifi(target, ['set-wifi-enabled', args.enabled ? 'enabled' : 'disabled']), 'SWITCH_FAILED');
        if (code) return failures(code);
        for (let attempt = 0; attempt < 8; attempt++) {
          await sleep(500);
          const after = await readStatus(target);
          if (!after.ok || after.enabled === args.enabled) return after;
        }
        return failures('SWITCH_FAILED');
      });
    },
    connect(args) {
      const { ssid, security, password, useSaved } = args || {};
      if (!validSsid(ssid) || !VALID_SECURITY.has(security)) return failures('INVALID_NETWORK');
      if (useSaved !== undefined && typeof useSaved !== 'boolean') return failures('INVALID_NETWORK');
      if (!validPassword(useSaved ? 'open' : security, password)) return failures('INVALID_PASSWORD');
      return withTarget(args, true, useSaved ? 'SAVED_CONNECT_UNAVAILABLE' : 'CONNECT_FAILED', async target => {
        const { link, ...before } = await readStatus(target, true);
        if (!before.ok) return before;
        if (!before.enabled) return failures('WIFI_DISABLED');
        if (link?.missingAddress && matchesNetwork(before, ssid, security)) return failures('IP_UNAVAILABLE');
        if (useSaved) return connectSaved(target, ssid, security, before);
        if (matchesNetwork(before, ssid, security)) return { ...before, alreadyConnected: true };
        let baseline = await passwordState(target, ssid, security);
        const checkFailure = baseline && (async () => {
          const current = await passwordState(target, ssid, security);
          const reason = freshConnectionFailure(baseline, current);
          // Once Android creates a new profile, do not attribute a replacement
          // profile's counters to the original attempt.
          if (baseline.networkId === null && Number.isInteger(current?.networkId)) baseline = current;
          return reason;
        });
        const reply = await runPrivateWifi(target, ['connect-network', ssid, security, ...(security === 'open' ? [] : [password])]);
        const code = commandFailure(reply, 'CONNECT_FAILED');
        if (code && code !== 'CONNECT_FAILED') return failures(code);
        if (code || /^\s*Connection failed\b/im.test(reply.stdout || '')) {
          return failures(await checkFailure?.() || 'CONNECT_FAILED');
        }
        return confirmNetwork(target, ssid, security, checkFailure);
      });
    }
  };
}

module.exports = { createDeviceWifiService };
