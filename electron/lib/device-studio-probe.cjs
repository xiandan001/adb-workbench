'use strict';
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const fs = require('node:fs/promises');
const { inspectPng, captureScreenshot } = require('./harmony-media.cjs');

const preferences = {
  screen_brightness: [1, 255], screen_brightness_mode: [0, 1], screen_off_timeout: [15000, 1800000],
  accelerometer_rotation: [0, 1], font_scale: [0.7, 1.5],
};
const properties = {
  brand: 'ro.product.brand', model: 'ro.product.model', chip: 'ro.soc.model', board: 'ro.board.platform',
  hardware: 'ro.hardware', abi: 'ro.product.cpu.abi', build: 'ro.build.display.id', os: 'ro.build.version.release',
  api: 'ro.build.version.sdk', patch: 'ro.build.version.security_patch', locale: 'persist.sys.locale',
  bootReason: 'sys.boot.reason', product: 'ro.product.device',
};
const light = {
  cpu: 'head -n 1 /proc/stat', uptime: 'cat /proc/uptime', memory: 'cat /proc/meminfo', disk: 'df -k /data',
  temperature: 'dumpsys battery | grep -E "temperature:|present:"', thermal: 'cat /sys/class/thermal/thermal_zone0/temp',
  zone: 'cat /sys/class/thermal/thermal_zone0/type',
};
const full = {
  ...light,
  ...Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, 'getprop ' + v])),
  ...Object.fromEntries(Object.keys(preferences).map(k => [k, 'settings get system ' + k])),
  resolution: 'wm size', density: 'wm density', refresh: 'dumpsys display | grep -m 1 mActiveModeId',
  services: 'service list', packages: 'cmd package list packages --show-versioncode',
  incidents: "logcat -b events -d -t 600 -v brief am_anr:I am_crash:I '*:S'",
  wifi: 'cmd wifi status | grep -E "RSSI|Wifi is" | head -n 3',
};
function script(detailed) {
  const fields = detailed ? full : light;
  return Object.entries(fields).map(([key, command]) => "printf '\\n==AWB:" + key + "==\\n'; " + command)
    .concat("printf '\\n==AWB:end==\\n'; head -n 1 /proc/stat").join('; ');
}
function cpuTicks(line) {
  const current = /^cpu\s+([\d ]+)/.exec(line || '')?.[1].trim().split(/\s+/).slice(0, 8).map(Number);
  return current?.length >= 4 ? { total: current.reduce((sum, n) => sum + n, 0), idle: current[3] + (current[4] || 0) } : null;
}
const round = n => Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
function cpuUsage(before, after) {
  if (!before || !after || after.total <= before.total || after.idle < before.idle) return null;
  const value = (1 - (after.idle - before.idle) / (after.total - before.total)) * 100;
  return value >= 0 && value <= 100 ? round(value) : null;
}
function decodeProbe(source, detailed = false, priorTicks) {
  const pieces = String(source).replace(/\r/g, '').split(/^==AWB:(\w+)==\n/m);
  const rows = Object.create(null);
  for (let i = 1; i < pieces.length; i += 2) rows[pieces[i]] = pieces[i + 1].trim();
  const numeric = (key, re) => Number(re.exec(rows[key] || '')?.[1]);
  const total = numeric('memory', /^MemTotal:\s+(\d+)/m), available = numeric('memory', /^MemAvailable:\s+(\d+)/m);
  const temp = numeric('temperature', /temperature:\s*(-?\d+)/) / 10;
  const thermal = numeric('thermal', /^(-?\d+)$/);
  const soc = Math.abs(thermal) >= 1000 ? thermal / 1000 : thermal;
  const ticks = cpuTicks(rows.end);
  const metrics = {
    cpu: cpuUsage(priorTicks, ticks) ?? cpuUsage(cpuTicks(rows.cpu), ticks),
    memory: total > 0 && available <= total ? round(100 * (1 - available / total)) : null,
    ramMiB: round(total / 1024), storage: round(numeric('disk', /(\d+)%\s+\/data(?:\/|$)/m)),
    temperature: /present:\s*true/.test(rows.temperature) && temp > -40 && temp < 140 ? round(temp) : null,
    thermal: soc > -40 && soc < 160 ? round(soc) : null,
    zone: /^[\w.-]{1,60}$/.test(rows.zone) ? rows.zone : '',
    uptime: round(numeric('uptime', /^(\d+)(?:\.\d+)?\s/)),
  };
  if (!detailed) return { metrics, ticks };
  const info = Object.fromEntries(Object.keys(properties).map(key => [key,
    /^[^\r\n\0]{1,200}$/.test(rows[key]) && !/denied|not found|error:/i.test(rows[key]) ? rows[key] : '']));
  const setting = {};
  for (const key of Object.keys(preferences)) if (/^\d+(?:\.\d+)?$/.test(rows[key])) setting[key] = Number(rows[key]);
  const packages = [...(rows.packages || '').matchAll(/^package:([\w.]+)(?:\s+versionCode:(\d+))?/gm)]
    .map(([, name, version]) => [name, version || '']);
  const services = [...(rows.services || '').matchAll(/^\s*\d+\s+([\w./:-]+):/gm)].map(match => match[1]);
  const incidents = rows.incidents && !/denied|failed|error|not found/i.test(rows.incidents) ? {
    anr: (rows.incidents.match(/\bam_anr\b/g) || []).length,
    crash: (rows.incidents.match(/\bam_crash\b/g) || []).length,
  } : null;
  return { metrics, ticks, info: { ...info, resolution: rows.resolution?.match(/\d+x\d+/g)?.at(-1) || '',
    density: rows.density?.match(/\d+/g)?.at(-1) || '', displayMode: rows.refresh?.match(/mActiveModeId[= ]+(\d+)/)?.[1] || '' },
  settings: setting, packages, services, incidents, wifiDbm: round(numeric('wifi', /RSSI[:=]\s*(-?\d+)/i)) };
}

async function harmonySnapshot(ref, detailed) {
  const { collectHarmonySnapshot } = require('./harmony-metrics.cjs');
  const { readHarmonyDeviceInfo } = require('./harmony-quality-native.cjs');
  const options = { deviceRef: ref, includeProcesses: false, timeoutMs: 9000 };
  const snapshot = await collectHarmonySnapshot(ref.id, options);
  const metrics = { cpu: round(snapshot.cpu?.usage), memory: round(snapshot.memory?.usage),
    storage: round(snapshot.disk?.find(item => item.mount === '/data')?.usage),
    ramMiB: round(snapshot.memory?.totalKb / 1024), temperature: round(snapshot.battery?.temperature),
    thermal: round(snapshot.thermal?.hottest), uptime: null };
  if (!detailed) return { metrics };
  const { props } = await readHarmonyDeviceInfo(ref.id, options);
  const packages = await require('./harmony-apps.cjs').listPackages(ref.id, options).catch(() => []);
  return { metrics, info: { model: props['const.product.model'] || ref.model, build: props['const.product.software.version'],
    api: props['const.ohos.apiversion'] }, packages: packages.map(p => [p.packageName, p.versionCode ?? p.versionName ?? '']),
  services: [], settings: {}, incidents: null };
}

async function readFrame(ref, runAdb) {
  let data;
  if (ref.transport === 'hdc') {
    const dir = await fs.mkdtemp(join(tmpdir(), 'awb-studio-'));
    const file = join(dir, randomUUID() + '.png');
    try {
      const result = await captureScreenshot(ref.id, file, { deviceRef: ref });
      if (!result.ok) throw Object.assign(new Error(),{code:'UNAVAILABLE'});
      data = await fs.readFile(file);
    } finally {
      await fs.unlink(file).catch(() => {});
      await fs.rmdir(dir).catch(() => {});
    }
  } else {
    const result = await runAdb(['-s', ref.id, 'exec-out', 'screencap', '-p'],
      { deviceRef: ref, timeoutMs: 7000, maxBuffer: 32 * 1024 * 1024, encoding: 'buffer' });
    if (!result.ok) throw Object.assign(new Error(),{code:'UNAVAILABLE'});
    data = result.stdout;
  }
  return { ...inspectPng(data), data };
}

// Keep geometry and lengths only. The surrounding XML can include typed
// messages, account names and unlock views and never leaves this process.
function publicLayout(source, width, height) {
  const layout = [];
  for (const match of String(source).matchAll(/<node\s+([^>]{1,16000})>/g)) {
    const attrs = match[1];
    const id = /\bresource-id="([\w.:/-]{1,240})"/.exec(attrs)?.[1];
    const bounds = /\bbounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(attrs);
    if (!id || !bounds || /\bpassword="true"/.test(attrs)) continue;
    const [x,y,right,bottom]=bounds.slice(1).map(Number);
    if(right<=x || bottom<=y)continue;
    const text = /\btext="([^"]*)"/.exec(attrs)?.[1] || '';
    layout.push({ id, x:(x+right)/(2*width), y:(y+bottom)/(2*height), length:text.length,
      truncated: /(?:…|\.{3})$/.test(text) || right>width || bottom>height });
    if(layout.length>=1500)break;
  }
  return layout;
}
module.exports = { preferences, script, decodeProbe, harmonySnapshot, readFrame, publicLayout };
