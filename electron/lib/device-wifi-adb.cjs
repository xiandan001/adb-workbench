const { runAdb, spawnAdb } = require('./adb-runtime.cjs');
const { assertDeviceDiscoveryConfirmed } = require('./device-registry.cjs');
const { isHarmonyDevice } = require('./device-platform.cjs');
const { parseWifiPasswordState } = require('./device-wifi-password.cjs');

const TIMEOUT = 3500;
const LIMIT = 128 * 1024;
const failed = () => ({ ok: false, stdout: '' });
const unavailable = () => ({ ok: false, code: 'SAVED_CONNECT_UNAVAILABLE' });

// ADB's protobuf-text snapshot includes the real transport type even on Windows,
// where the native USB backend does not always publish a bus path in `devices -l`.
function parseWifiAdbSnapshot(text) {
  return [...text.matchAll(/^device\s*\{\s*\r?\n([\s\S]*?)^\}/gm)].flatMap(([, row]) => {
    const serial = row.match(/^\s*serial: ("(?:[^"\\\r\n]|\\.)*")\r?$/m)?.[1];
    const transportId = row.match(/^\s*transport_id: ([1-9]\d{0,19})\r?$/m)?.[1];
    if (!serial || !transportId || !/^\s*state: DEVICE\r?$/m.test(row)) return [];
    try {
      return [{ id: JSON.parse(serial), transportId, canWrite: /^\s*connection_type: USB\r?$/m.test(row) }];
    } catch { return []; }
  });
}

function makeWifiAdbAdapter({ run = runAdb, spawn = spawnAdb, assertConfirmed = assertDeviceDiscoveryConfirmed,
  getSavedPayload = () => Buffer.from(require('./wifi-saved-connect-payload.cjs'), 'base64') } = {}) {
  function isConfirmed(id) {
    try { assertConfirmed(id); return true; } catch { return false; }
  }

  function snapshot() {
    return collectChild(spawn, ['track-devices', '--proto-text'], { firstFrame: true });
  }

  async function resolveTarget(deviceId) {
    if (typeof deviceId !== 'string' || !deviceId || deviceId.length > 512 || isHarmonyDevice(deviceId) || !isConfirmed(deviceId)) return null;
    const listing = await snapshot();
    if (!listing.ok || !isConfirmed(deviceId)) return null;
    const matches = parseWifiAdbSnapshot(listing.stdout).filter(target => target.id === deviceId);
    return matches.length === 1 ? matches[0] : null;
  }

  async function canMutate(target) {
    if (!target.canWrite) return false;
    const fresh = await resolveTarget(target.id);
    return fresh?.canWrite === true && fresh.transportId === target.transportId;
  }

  async function runWifi(target, args) {
    const [command, value] = args;
    const read = args.length === 1 && ['status', 'list-scan-results', 'list-networks'].includes(command);
    const write = (args.length === 1 && command === 'start-scan') ||
      (args.length === 2 && command === 'set-wifi-enabled' && ['enabled', 'disabled'].includes(value));
    if ((!read && !write) || !isConfirmed(target.id) || (write && !await canMutate(target))) return failed();
    const result = await run(['-t', target.transportId, 'shell', 'cmd', 'wifi', ...args], {
      deviceId: target.id, timeoutMs: TIMEOUT, maxBuffer: LIMIT
    });
    return { ok: result.ok, stdout: result.stdout || '', stderr: result.stderr || '' };
  }

  async function readWifiConnectivity(target) {
    if (!isConfirmed(target.id)) return failed();
    const result = await run(['-t', target.transportId, 'shell', 'dumpsys', '-t', '3', 'connectivity', 'networks'], {
      deviceId: target.id, timeoutMs: 4200, maxBuffer: 1024 * 1024
    });
    return { ok: result.ok, stdout: result.ok ? result.stdout : '' };
  }

  async function readWifiPasswordState(target, ssid, security) {
    if (!target.canWrite || !isConfirmed(target.id)) return null;
    const result = await run(['-t', target.transportId, 'shell', 'dumpsys', '-t', '2', 'wifi'], {
      deviceId: target.id, timeoutMs: 2500, maxBuffer: 1024 * 1024
    });
    return result.ok && isConfirmed(target.id) ? parseWifiPasswordState(result.stdout, ssid, security) : null;
  }

  async function runPrivateWifi(target, args) {
    if (args[0] !== 'connect-network' || !await canMutate(target)) return failed();
    const stdin = `exec cmd wifi ${args.map(shellQuote).join(' ')}\n`;
    const result = await collectChild(spawn, ['-t', target.transportId, 'shell', '-T', 'sh'], { stdin });
    const output = result.stdout.replace(/\r/g, '');
    if (!result.ok || /^Connection failed\.?$/mi.test(output)) return failed();
    return { ok: true, stdout: /^Connection initiated\.?$/mi.test(output) ? 'Connection initiated' : '' };
  }

  async function runSavedWifi(target, networkId) {
    if (typeof networkId !== 'string' || !/^(0|[1-9]\d{0,9})$/.test(networkId) || Number(networkId) > 2147483647) return unavailable();
    if (!target.canWrite) return { ok: false, code: 'READ_ONLY' };
    if (!await canMutate(target)) return { ok: false, code: 'DEVICE_UNAVAILABLE' };
    let payload;
    try { payload = getSavedPayload(); } catch { return unavailable(); }
    if (!Buffer.isBuffer(payload) || payload.length > 64 * 1024 || payload.toString('ascii', 0, 4) !== 'dex\n') return unavailable();
    // Fixed program, ephemeral private directory, numeric network ID only; no Wi-Fi credentials in argv or stdin.
    const script = [
      'wifi_tmp=$(mktemp -d /data/local/tmp/veylo-wifi.XXXXXXXX) || exit 1',
      'trap \'rm -f "$wifi_tmp/connect.dex"; rmdir "$wifi_tmp"\' EXIT',
      'trap \'exit 1\' HUP INT TERM',
      'base64 -d > "$wifi_tmp/connect.dex" && chmod 400 "$wifi_tmp/connect.dex" || exit 1',
      `CLASSPATH="$wifi_tmp/connect.dex" /system/bin/app_process /system/bin VeyloWifiSavedConnect ${networkId}`
    ].join('; ');
    // Windows ADB can translate binary stdin. ASCII Base64 preserves the exact DEX bytes.
    const result = await collectChild(spawn, ['-t', target.transportId, 'shell', '-T', script], { stdin: payload.toString('base64'), timeoutMs: 6000 });
    return result.ok && result.stdout.trim() === 'VEYLO_WIFI_SAVED_REQUESTED' ? { ok: true } : unavailable();
  }

  async function openWifiSettings(target) {
    if (!target.canWrite) return { ok: false, code: 'READ_ONLY' };
    if (!await canMutate(target)) return { ok: false, code: 'DEVICE_UNAVAILABLE' };
    const result = await run(['-t', target.transportId, 'shell', 'am', 'start', '-a', 'android.settings.WIFI_SETTINGS'], {
      deviceId: target.id, timeoutMs: TIMEOUT, maxBuffer: LIMIT
    });
    return { ok: result.ok && !/^(?:Error|Exception)/mi.test(`${result.stdout || ''}\n${result.stderr || ''}`) };
  }

  return { resolveTarget, runWifi, readWifiConnectivity, readWifiPasswordState, runPrivateWifi, runSavedWifi, openWifiSettings };
}

const shellQuote = value => `'${String(value).replace(/'/g, "'\\''")}'`;

function collectChild(spawn, argv, { firstFrame = false, stdin, timeoutMs = TIMEOUT } = {}) {
  return new Promise(resolve => {
    const env = { ...process.env };
    delete env.ADB_TRACE;
    let child;
    try { child = spawn(argv, { stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'], env }); }
    catch { resolve(failed()); return; }
    let output = Buffer.alloc(0), done = false;
    const finish = result => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      resolve(result);
    };
    const timer = setTimeout(() => finish(failed()), timeoutMs);
    child.once('error', () => finish(failed()));
    child.once('close', code => finish(!firstFrame && code === 0 ? { ok: true, stdout: output.toString('utf8') } : failed()));
    child.stderr.resume();
    child.stdout.on('data', chunk => {
      if (done) return;
      if (output.length + chunk.length > LIMIT) return finish(failed());
      output = Buffer.concat([output, chunk]);
      if (!firstFrame || output.length < 4) return;
      const length = output.toString('ascii', 0, 4);
      if (!/^[\da-f]{4}$/i.test(length)) return finish(failed());
      const frameLength = Number.parseInt(length, 16);
      // On Windows the CLI expands LF to CRLF after ADB has framed the bytes.
      let end = 4, received = 0;
      while (end < output.length && received < frameLength) {
        if (output[end] === 13 && output[end + 1] === 10) end++;
        else if (output[end] === 13 && end === output.length - 1) break;
        end++;
        received++;
      }
      if (received === frameLength) finish({ ok: true, stdout: output.toString('utf8', 4, end).replace(/\r\n/g, '\n') });
    });
    if (stdin) {
      child.stdin.on('error', () => finish(failed()));
      child.stdin.end(stdin, 'utf8');
    }
  });
}

module.exports = { makeWifiAdbAdapter, parseWifiAdbSnapshot };
