// node scripts/bench-wifi-connection.cjs <frozen-before-tree> [after-tree]
// No ADB process, credentials, real radios, history files or network sockets.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { parse } = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const source = { deviceId: 'bench-usb', generation: 4, transportId: '31', ssid: 'Bench WiFi' };
const ip = '192.0.2.31', address = ip + ':5555';
const offline = 'Wifi is enabled\nWifi is not connected\n';
const ok = stdout => ({ ok: true, stdout });
const status = value => ok(`Wifi is enabled\nWifi is connected to "${source.ssid}"\nWifiInfo: SSID: "${source.ssid}", BSSID: 04:12:34:56:78:90, IP: /${value}, Security type: 2, Supplicant state: COMPLETED\n`);
const target = { id: source.deviceId, transportId: source.transportId, canWrite: true };
const snapshot = { ...target, generation: source.generation, status: 'device', transport: 'adb' };

async function benchmarkJoin(createService, scenario) {
  let virtualMs = 0, writes = 0, probes = 0, reads = 0;
  const service = createService({
    resolveTarget: async () => target,
    sleep: async ms => { virtualMs += ms; },
    runWifi: async () => {
      reads++;
      if (writes && scenario === 'valid') return status(ip);
      if (writes && scenario === 'noIP') return status('0.0.0.0');
      if (writes && scenario === 'offline') return { ok: false, code: 'DEVICE_UNAVAILABLE' };
      return ok(offline);
    },
    runPrivateWifi: async () => {
      writes++;
      return scenario === 'rejected' ? { ok: false, stdout: '' } : ok('Connection initiated');
    },
    readWifiPasswordState: async () => {
      probes++;
      const fresh = writes && (scenario === 'rejected' || scenario === 'wrong' && virtualMs >= 1000);
      return { networkId: 12, wrongPasswordCount: fresh ? 2 : 1, disabledByWrongPassword: true,
        ...(scenario === 'auth' && writes && { authCount: 2, authFailed: true, disabledByWrongPassword: false }) };
    }
  });
  const reply = await service.connect({ deviceId: source.deviceId, ssid: source.ssid, security: 'wpa2', password: 'fixture-only' });
  assert.equal(writes, 1);
  return { result: reply.ok ? 'ok' : reply.code, virtualMs, writes, reads, probes };
}

function readHandlers(root) {
  const code = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8'), handlers = {};
  traverse(parse(code, { sourceType: 'module', plugins: ['jsx'] }), { VariableDeclarator({ node }) {
    if (['connectDevice', 'connectFromWifiDetails', 'refreshConnectionHistory'].includes(node.id.name)) {
      const expr = node.id.name === 'refreshConnectionHistory' ? node.init.arguments[0] : node.init;
      handlers[node.id.name] = code.slice(expr.start, expr.end);
    }
  } });
  return handlers;
}

async function benchmarkAdb({ handlers, connectDevice, connectWirelessDevice }, scenario) {
  let connects = 0, saves = 0, loads = 0, discovery = 0, finished = false, background;
  const fixture = {
    listDevices: () => [snapshot],
    wifiAdapter: {
      resolveTarget: async () => target,
      runWifi: async () => status(scenario === 'stale' ? '192.0.2.81' : ip)
    },
    runHdcHost: () => assert.fail('unexpected HDC execution'),
    runAdb: async args => {
      if (args[0] === 'connect') { connects++; return ok('already connected to ' + address); }
      if (args[2] === 'get-state') return ok('device');
      assert.equal(args[2], 'shell');
      if (scenario === 'unknown') return ok('android=null');
      return ok('android=' + (scenario === 'reused' && args[0] === '-s' ? 'feab921436727358' : 'acd92128bb266459'));
    }
  };
  const api = {
    adbConnect: (value, options) => connectDevice(value, { ...options, ...fixture }),
    saveConnectionHistory: async () => { saves++; return { success: true }; },
    loadConnectionHistory: async () => { loads++; return { success: true, data: [] }; }
  };
  const ctx = vm.createContext({
    window: { electronAPI: api }, tr: text => text, connectWirelessDevice,
    connectingAddressesRef: { current: new Set() }, historyVersion: { current: 0 },
    setConnectionHistory() {}, setConnectionResults() {}, showToast() {},
    fetchDevices: () => {
      discovery++;
      background = delay(scenario === 'valid' ? 1500 : 0).then(() => { finished = true; });
      return background;
    }
  });
  for (const [name, code] of Object.entries(handlers)) ctx[name] = vm.runInContext('(' + code + ')', ctx);
  const start = performance.now();
  const result = await ctx.connectFromWifiDetails(address, source);
  const feedbackMs = Number((performance.now() - start).toFixed(2)), waitedForDiscovery = finished;
  await background;
  await delay(0);
  return { result: result.success ? 'ok' : result.code, feedbackMs, waitedForDiscovery, connects, discovery, saves, loads };
}

async function run(root) {
  const { createDeviceWifiService } = require(path.join(root, 'electron/lib/device-wifi-service.cjs'));
  const { connectDevice } = require(path.join(root, 'electron/lib/device-connection.cjs'));
  const { connectWirelessDevice } = await import(pathToFileURL(path.join(root, 'src/shared/wirelessConnection.js')));
  const handlers = readHandlers(root);
  const join = {}, adb = {};
  for (const scenario of ['valid', 'rejected', 'wrong', 'auth', 'noIP', 'offline', 'unchanged']) {
    join[scenario] = await benchmarkJoin(createDeviceWifiService, scenario);
  }
  for (const scenario of ['valid', 'stale', 'reused', 'unknown']) {
    adb[scenario] = await benchmarkAdb({ handlers, connectDevice, connectWirelessDevice }, scenario);
  }
  return { join, adb };
}

(async () => {
  const before = await run(path.resolve(process.argv[2] || '.superpowers/dec11-integrated-before'));
  const after = await run(path.resolve(process.argv[3] || '.'));
  console.log(JSON.stringify({ discoveryDelayMs: 1500, before, after }, null, 2));
  assert.equal(after.join.wrong.result, 'WRONG_PASSWORD');
  assert.equal(after.join.rejected.result, 'WRONG_PASSWORD');
  assert.equal(after.join.auth.result, 'AUTH_FAILED');
  assert.equal(after.join.noIP.result, 'IP_UNAVAILABLE');
  assert.equal(after.join.offline.result, 'DEVICE_UNAVAILABLE');
  assert.equal(after.join.unchanged.result, 'CONNECTION_UNCONFIRMED');
  assert.equal(after.adb.valid.result, 'ok');
  assert.equal(after.adb.valid.waitedForDiscovery, false);
  assert.equal(after.adb.valid.loads, 1);
  assert.equal(after.adb.stale.connects, 0);
  for (const key of ['stale', 'reused', 'unknown']) {
    assert.notEqual(after.adb[key].result, 'ok');
    assert.equal(after.adb[key].saves, 0);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
