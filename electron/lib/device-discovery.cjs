const { randomUUID } = require('node:crypto');
const { runAdb, spawnAdb } = require('./adb-runtime.cjs');
const { runHdc, runHdcHost } = require('./hdc-runtime.cjs');
const { parseAdbDeviceRows } = require('./adb-device-parser.cjs');
const { parseHdcDeviceRows } = require('./hdc-device-parser.cjs');
const { tr } = require('./localization.cjs');
const { registerDiscoveredDevices, markDeviceDiscoveryUnconfirmed, resolveDeviceRef, knownDevices } = require('./device-registry.cjs');

const transports = ['adb', 'hdc'];
// "adb devices" also starts the daemon. Killing the client before its startup
// acknowledgement closes the reply pipe and can make the new daemon exit.
const ADB_LIST_TIMEOUT_MS = 15000;
const nativeMetadata = new Map();

// transport_id values can be recycled when the ADB server restarts. One
// read-only tracker lives exactly as long as that server's client stream.
// Its output is drained, not used as a second source of inventory.
function createServerWatch(start, onLost) {
  let current;
  function observe() {
    if (current) return current.session;
    const child = start(['track-devices','-l'], { stdio:['ignore','pipe','ignore'] });
    const session = randomUUID();
    current = { child, session };
    const lost = () => {
      if (current?.child !== child) return;
      current = undefined;
      onLost();
    };
    child.once('exit', lost);
    child.once('error', lost);
    child.stdout.resume();
    return session;
  }
  function stop() {
    const child = current?.child;
    current = undefined;
    child?.kill();
  }
  return { observe, stop, session: () => current?.session };
}
const server = createServerWatch(spawnAdb, () => markDeviceDiscoveryUnconfirmed('adb'));
if (process.type === 'browser') process.once('exit', server.stop);

async function readInventory(args, options) {
  const previous = server.session();
  const result = await runAdb(args, options);
  if (process.type !== 'browser' || !result.ok || options.isCancelled()) return result;
  if (previous && previous !== server.session()) return { ok:false, code:'ADB_SERVER_CHANGED' };
  return { ...result, serverSession:server.observe() };
}
const probeScript = [
  "printf '__AWB_MODEL__'; param get const.product.model 2>/dev/null; printf '\\n'",
  "printf '__AWB_VERSION__'; param get const.product.software.version 2>/dev/null; printf '\\n'",
  "printf '__AWB_API__'; param get const.ohos.apiversion 2>/dev/null; printf '\\n'",
  ...['uitest', 'snapshot_display', 'screenrecord', 'hilog', 'hidumper', 'bm', 'aa', 'mediatool'].map(name => `if command -v ${name} >/dev/null 2>&1; then printf '__AWB_TOOL__${name}\\n'; fi`),
  "if [ -r /proc/stat ] || [ -r /proc/meminfo ]; then printf '__AWB_METRICS__\\n'; fi",
  'true'
].join('; ');

async function enrichHarmonyDevice(device, options) {
  if (device.status !== 'device') return device;
  const ref = resolveDeviceRef(device.id);
  const cached = nativeMetadata.get(device.id);
  if (cached?.generation === ref.generation && Date.now() - cached.at < 60000) return { ...device, ...cached.value };
  const result = await (options.readHdc || runHdc)(device.id, ['shell', probeScript], { timeoutMs: 7000 });
  const text = result.ok ? String(result.stdout) : '';
  const property = name => text.match(new RegExp(`__AWB_${name}__([^\\r\\n]*)`))?.[1]?.trim() || '';
  const tools = new Set([...text.matchAll(/__AWB_TOOL__([a-z_]+)/g)].map(match => match[1]));
  const apiVersion = Number(property('API')) || null;
  const available = name => result.ok ? tools.has(name) : null;
  const capabilities = { probed: result.ok, shell: result.ok ? true : null, files: true, apps: available('bm'),
    logs: available('hilog'), screenshot: available('uitest'), ui: available('uitest'),
    textInput: tools.has('uitest') && apiVersion >= 18, recording: null, mirror: null,
    mediaCandidate: tools.has('uitest') && apiVersion >= 12,
    performance: text.includes('__AWB_METRICS__'), tools: [...tools] };
  const value = { model: property('MODEL') || device.model, systemVersion: property('VERSION'), apiVersion, capabilities };
  if (resolveDeviceRef(device.id, { allowOffline: true }).generation === ref.generation) {
    nativeMetadata.set(device.id, { at: Date.now(), generation: ref.generation, value });
  }
  return { ...device, ...value };
}
function parseChannelRows(transport, result) {
  if (!result?.ok) throw new Error(result?.error || String(result?.stderr || '') || tr('无法读取设备列表，请运行环境自检。'));
  const stdout = String(result.stdout || '');
  if (transport === 'adb') {
    const lines = stdout.split(/\r?\n/);
    const header = lines.findIndex(line => line.trim() === 'List of devices attached');
    const rows = parseAdbDeviceRows(stdout);
    if (header < 0 || (!rows.length && lines.slice(header+1).some(line => line.trim()))) {
      throw new Error(tr('无法读取设备列表，请运行环境自检。'));
    }
    const ids = new Set(), targets = new Set();
    return rows.map(({ id, status, detail }) => {
      const values = detail.split(/\s+/).filter(value => value.startsWith('transport_id:'));
      const transportId = values[0]?.match(/^transport_id:([1-9]\d{0,19})$/)?.[1];
      if (ids.has(id) || values.length > 1 || values.length && (!transportId || targets.has(transportId))) {
        throw new Error(tr('无法确认当前连接编号，请刷新设备后重试。'));
      }
      ids.add(id); if (transportId) targets.add(transportId);
      const connectionType = detail.match(/(?:^|\s)usb:/) ? 'usb' : /:\d+$|\._adb-tls-connect\._tcp\.?$/i.test(id) ? 'tcp' : 'unknown';
      // An explicit mismatch can disprove a binding. Matching model fields
      // alone never establish one; transport and server identity are required.
      const identityKey = detail.split(/\s+/).filter(field=>/^(usb|model|product|device):/.test(field)).sort().join(' ');
      return { id, status, model: detail.match(/model:([^\s]+)/)?.[1] || '', transport: 'adb', platform: 'android',
        endpoint:id, connectionType, transportId, serverSession:result.serverSession, identityKey };
    });
  }
  const rows = parseHdcDeviceRows(stdout);
  if (stdout.trim() && !rows.length && !stdout.split(/\r?\n/).some(line => /^(?:\[?Empty\]?|No (?:devices|targets)(?: found)?\.?)$/i.test(line.trim()))) {
    throw new Error(tr('无法读取设备列表，请运行环境自检。'));
  }
  return rows;
}
function issueCode(result) {
  if (result?.timedOut || result?.code === 'ETIMEDOUT') return 'TIMEOUT';
  if (result?.code === 'ENOENT') return 'NOT_FOUND';
  if (result?.code === 'EACCES') return 'ACCESS_DENIED';
  return result?.ok ? 'INVALID_INPUT' : 'UNAVAILABLE';
}

async function recoverTransportIds(rows, options) {
  const missing = rows.filter(row=>row.status==='device' && !row.transportId);
  if (!missing.length) return;
  let verify = options.readTransport;
  if (!verify && !options.readAdb && process.type === 'browser') {
    // A legacy listing can omit transport_id. Ask for a second read-only
    // inventory instead of guessing from a port, model or serial.
    verify = require('./device-wifi-adb.cjs').makeWifiAdbAdapter({ assertConfirmed:()=>{} }).resolveTarget;
  }
  if (!verify) return;
  await Promise.all(missing.map(async row=>{
    const target=await verify(row.id);
    if (target?.id!==row.id || !/^[1-9]\d{0,19}$/.test(target.transportId)) return;
    if (rows.some(other=>other.transportId===target.transportId)) throw new Error(tr('无法确认当前连接编号，请刷新设备后重试。'));
    row.transportId=target.transportId;
    if (target.canWrite) row.connectionType='usb';
  }));
}

async function readDeviceChannels(options, publish, flight) {
  const known = knownDevices().filter(device => device.status !== 'disconnected');
  const devices = Object.fromEntries(transports.map(transport => [transport, known.filter(device => device.transport === transport)]));
  flight.startingAdb = devices.adb.length === 0;
  const channels = { adb: 'pending', hdc: 'pending' };
  const errors = {};
  const issues = {};
  const stale = () => flight.replaced;
  let unconnectedTargets = [];
  const snapshot = () => ({
    devices: transports.flatMap(transport => devices[transport]), channels: { ...channels }, errors: { ...errors },
    available: Object.values(channels).includes('ready'), unconnectedTargets, issues: { ...issues }
  });
  async function probe(transport, read) {
    for (let attempt = 0; ; attempt++) {
      if (stale()) return;
      let result;
      const started = Date.now();
      try {
        result = await read();
        if (stale()) return;
        const parsed = parseChannelRows(transport, result);
        if (transport === 'adb') {
          await recoverTransportIds(parsed, options);
          if (!options.readAdb && result.serverSession !== server.session()) throw new Error('ADB_SERVER_CHANGED');
        }
        return parsed;
      } catch (error) {
        if (stale()) return;
        const code = issueCode(result || error);
        if (transport === 'adb') {
          flight.report?.(code, Date.now() - started);
          if (attempt === 0 && !result?.cancelled && !['NOT_FOUND','ACCESS_DENIED'].includes(code)) {
            // Block writes immediately, but don't replace the visible list until the second read settles.
            markDeviceDiscoveryUnconfirmed(transport);
            await new Promise(resolve => setTimeout(resolve, 180));
            continue;
          }
        }
        issues[transport] = code;
        throw error;
      }
    }
  }
  async function discoverChannel(transport, read) {
    try {
      const parsed = await probe(transport, read);
      if (stale()) return;
      if (transport === 'hdc') unconnectedTargets = parsed.filter(device => !['device', 'unauthorized'].includes(device.status));
      const rows = transport === 'hdc' ? parsed.filter(device => ['device', 'unauthorized'].includes(device.status)) : parsed;
      devices[transport] = registerDiscoveredDevices(transport, rows);
      channels[transport] = 'ready';
    } catch (failure) {
      if (stale()) return;
      errors[transport] = failure.message;
      devices[transport] = markDeviceDiscoveryUnconfirmed(transport);
      channels[transport] = 'unconfirmed';
    }
    if (transport === 'adb') flight.startingAdb = false;
    publish?.(snapshot());
    if (transport === 'hdc' && channels.hdc === 'ready') {
      const enriched = await Promise.all(devices.hdc.map(device => enrichHarmonyDevice(device, options).catch(() => device)));
      if (stale()) return;
      devices.hdc = registerDiscoveredDevices('hdc', enriched);
      publish?.(snapshot());
    }
  }
  await Promise.all([
    // Listing is read-only and already single-flight. A slow adb connect must not queue it for seconds.
    discoverChannel('adb', () => (options.readAdb || readInventory)(['devices', '-l'], {
      timeoutMs: ADB_LIST_TIMEOUT_MS, queue: false, isCancelled: stale
    })),
    discoverChannel('hdc', () => (options.readHdcHost || runHdcHost)(['list', 'targets', '-v'], { timeoutMs: 8000 }))
  ]);
  return snapshot();
}
function createDiscovery(options = {}) {
  let current;
  return async (onProgress, manual = false, report) => {
    if (!current || (manual && !current.manual && !current.startingAdb)) {
      const previous = current;
      if (previous) previous.replaced = true;
      const { promise, resolve, reject } = Promise.withResolvers();
      const next = { listeners:new Set(), manual, report, replaced:false, resolve };
      current = next;
      next.promise = promise.finally(() => {
        if (current === next) current = null;
      });
      // Adopt the new promise before either read settles, including for non-UI callers.
      previous?.resolve(next.promise);
      readDeviceChannels(options, snapshot => {
        next.latest = snapshot;
        for (const listener of next.listeners) listener(snapshot);
      }, next).then(resolve, reject);
    }
    const flight = current;
    flight.report ||= report;
    if (onProgress) {
      flight.listeners.add(onProgress);
      if (flight.latest) onProgress(flight.latest);
    }
    try { return await flight.promise; }
    finally { if (onProgress) flight.listeners.delete(onProgress); }
  };
}
const sharedDiscovery = createDiscovery();
// Start the daemon handshake while the workspace loads. The first renderer
// request can join a live scan, but never consumes a cached device list.
async function warmDeviceDiscovery() {
  let reading;
  await sharedDiscovery(snapshot => {
    if (!reading && snapshot.channels.adb==='ready' && snapshot.devices.some(row=>row.serverSession)) {
      reading = require('./device-channel-link.cjs').channelProbe().read(snapshot.devices).catch(() => {});
    }
  });
  await reading;
}
async function discoverDevices(options = {}, onProgress, manual = false, report) {
  const discover = Object.keys(options).length ? createDiscovery(options) : sharedDiscovery;
  return discover(onProgress, manual, report);
}
async function listDevices(options) { return (await discoverDevices(options)).devices; }
module.exports = { discoverDevices, listDevices, enrichHarmonyDevice, createDiscovery, createServerWatch, warmDeviceDiscovery };
