'use strict';

const { isIP } = require('node:net');

const INVALID_BSSIDS = new Set(['02:00:00:00:00:00', '00:00:00:00:00:00', 'ff:ff:ff:ff:ff:ff']);
const MAX_ADDRESSES = 12;

function wifiStatusScope(lines) {
  const primary = lines.findIndex(line => /^==== Primary ClientModeManager instance\b/i.test(line));
  if (primary < 0) return lines;
  const end = lines.findIndex((line, index) => index > primary && /^====/.test(line));
  return lines.slice(primary + 1, end < 0 ? undefined : end);
}

function wifiInfo(text, ssid) {
  const prefix = [`SSID: "${ssid}", BSSID: `, `SSID: ${ssid}, BSSID: `].find(value => text.startsWith(value));
  if (!prefix) return null;
  const [mac, ...values] = text.slice(prefix.length).split(/,\s+/);
  const fields = new Map();
  for (const value of values) {
    const pair = /^([\w .-]{1,32}):\s*(.*?)(?:>\s*\].*)?$/.exec(value.trim());
    if (pair) fields.set(pair[1], fields.has(pair[1]) ? '' : pair[2]);
  }
  const compact = mac.trim().toLowerCase();
  const bssid = /^(?:[\da-f]{2}:){5}[\da-f]{2}$/.test(compact) && !INVALID_BSSIDS.has(compact) ? compact : undefined;
  const id = fields.get('Net ID');
  const netId = /^(?:0|[1-9]\d{0,9})$/.test(id || '') && Number(id) <= 2147483647 ? id : undefined;
  const primary = /^(?:1|true)(?:>|$)/i.test(fields.get('IsPrimary') || '');
  return { bssid, netId, primary, fields };
}

function selectUniquePrimary(items) {
  if (items.length === 1) return items[0];
  const primary = items.filter(item => item.primary);
  return primary.length === 1 ? primary[0] : undefined;
}

function ipAddress(raw, hasPrefix = false) {
  const value = raw.trim().replace(/^\//, '').toLowerCase();
  const [address, prefix, ...extra] = value.split('/');
  const family = isIP(address);
  if (!family || extra.length || (prefix !== undefined && (!hasPrefix || !/^\d{1,3}$/.test(prefix) || Number(prefix) > (family === 4 ? 32 : 128)))) return null;
  if (address === '0.0.0.0' || (family === 6 && /^[0:]+$/.test(address))) return null;
  return { address, family };
}

function numericField(fields, name, pattern, min, max) {
  const value = Number(pattern.exec(fields.get(name) || '')?.[1]);
  return Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

function readStatusLink(stdout, state) {
  const info = selectUniquePrimary(wifiStatusScope(stdout.split(/\r?\n/)).flatMap(line => {
    if (!line.startsWith('WifiInfo: ')) return [];
    const parsed = wifiInfo(line.slice(10), state.ssid);
    return parsed?.fields.get('Supplicant state') === 'COMPLETED' ? [parsed] : [];
  }));
  const details = { ssid: state.ssid };
  if (state.currentSecurity) details.security = state.currentSecurity;
  if (!info) return { details };
  if (info.bssid) details.bssid = info.bssid;
  const ip = ipAddress(info.fields.get('IP') || '');
  if (ip) details[ip.family === 4 ? 'ipv4' : 'ipv6'] = [ip.address];
  const rssi = numericField(info.fields, 'RSSI', /^(-?\d+)$/, -126, 0);
  const frequencyMHz = numericField(info.fields, 'Frequency', /^(\d+)\s*MHz$/i, 1, 100000);
  const linkSpeedMbps = numericField(info.fields, 'Link speed', /^(\d+)\s*Mbps$/i, 1, 1000000);
  return {
    details: { ...details, ...(rssi !== undefined ? { rssi } : {}), ...(frequencyMHz ? { frequencyMHz } : {}), ...(linkSpeedMbps ? { linkSpeedMbps } : {}) },
    netId: info.netId,
    missingAddress: /^(?:\/?0\.0\.0\.0|null|<none>)$/i.test(info.fields.get('IP') || '')
  };
}

function unique(values) {
  return [...new Set(values)].slice(0, MAX_ADDRESSES);
}

function readLinkProperties(text) {
  // Never read nested stacked link (e.g. CLAT) fields in place of the base link.
  const props = text.split(/\s+Stacked(?:Links)?:/i, 1)[0];
  const match = /(?:^|[\s{])InterfaceName:\s+([a-z\d_.:-]{1,15})(?=\s|$)/i.exec(props);
  if (!match) return null;
  const interfaceName = match[1];
  const records = label => (new RegExp(`(?:^|\\s)${label}:\\s*\\[([^\\]]*)\\]`).exec(props)?.[1] || '').split(',');
  const addresses = records('LinkAddresses').flatMap(record => record.trim().split(/\s+/).map(value => ipAddress(value, true)).filter(Boolean));
  const ipv4 = unique(addresses.filter(ip => ip.family === 4).map(ip => ip.address));
  const ipv6 = unique(addresses.filter(ip => ip.family === 6).map(ip => ip.address));
  const dns = unique(records('DnsAddresses').flatMap(record => record.trim().split(/\s+/).map(value => ipAddress(value)?.address).filter(Boolean)));
  const gateways = unique(records('Routes').flatMap(record => {
    const route = /^\s*(0\.0\.0\.0|[0:]+)\/0\s*->\s*(\S+)\s+([a-z\d_.:-]{1,15})(?=\s|$)/i.exec(record);
    if (!route || route[3] !== interfaceName) return [];
    const gateway = ipAddress(route[2]);
    return gateway?.family === isIP(route[1]) ? [gateway.address] : [];
  }));
  return { interfaceName, ...(ipv4.length ? { ipv4 } : {}), ...(ipv6.length ? { ipv6 } : {}), ...(dns.length ? { dns } : {}), ...(gateways.length ? { gateways } : {}) };
}

function readCurrentNetworkLink(stdout, { details, netId }) {
  if (!details.bssid) return null;
  const lines = stdout.split(/\r?\n/);
  const section = lines.findIndex(line => /^\s*Current Networks:\s*$/.test(line));
  // The bounded `connectivity networks` subdump begins with active agent rows;
  // the full dump places the same rows after its Current Networks heading.
  const start = section >= 0 ? section + 1 : lines.findIndex(line => line.trim() && !/^\s*DUMP OF SERVICE connectivity:\s*$/.test(line));
  if (start < 0 || (section < 0 && !/^\s*NetworkAgentInfo\{/.test(lines[start]))) return null;
  const candidates = [];
  for (const line of lines.slice(start)) {
    if (!line.trim()) continue;
    const agent = /^\s*NetworkAgentInfo\{.*?\sni\{WIFI\s+CONNECTED\b[^}]*\}.*?\slp\{\{(.*?)\}\}\s+nc\{\[\s*Transports:\s+WIFI\s+Capabilities:\s+(\S+)[\s\S]*?\sTransportInfo:\s*<(SSID: .*)$/.exec(line);
    if (!agent) {
      if (!/^\s*NetworkAgentInfo\{/.test(line) && /^[ \t]*\S[^{}]*:\s*$/.test(line)) break;
      continue;
    }
    if (!agent[2].split('&').includes('NOT_VPN')) continue;
    const info = wifiInfo(agent[3], details.ssid);
    if (!info || info.bssid !== details.bssid || (netId !== undefined && info.netId !== netId)) continue;
    candidates.push({ primary: info.primary, link: readLinkProperties(agent[1]) });
  }
  return selectUniquePrimary(candidates)?.link ?? null;
}

function sameWifiLink(before, after) {
  return before.details.ssid === after.details.ssid && !!before.details.bssid && before.details.bssid === after.details.bssid &&
    before.netId === after.netId && before.details.security === after.details.security;
}

module.exports = { wifiStatusScope, readStatusLink, readCurrentNetworkLink, sameWifiLink };
