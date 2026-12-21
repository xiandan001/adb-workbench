const dgram = require('node:dgram');
const os = require('node:os');
const { isIPv4 } = require('node:net');
const { randomBytes } = require('node:crypto');

const PORT = 48372;
const GROUP = '239.255.83.71';
const SERVICE = 'veylo-lab/1';
const SIZE = 512;
const LOOPBACK = '127.0.0.1';
const isPort = port => Number.isInteger(port) && port > 0 && port <= 65535;
const isFingerprint = fp => typeof fp === 'string' && /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(fp);
const isName = name => typeof name === 'string' && name.trim().length && /^[^\p{C}\p{Zl}\p{Zp}]{1,64}$/u.test(name);
const privateIp = ip => isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const number = ip => ip.split('.').reduce((n, part) => (n << 8) | Number(part), 0);
const invalid = () => { throw Error('LAB_DISCOVERY_CONFIG'); };

function onLink({ address, mask }, ip) {
  if (address === LOOPBACK) return ip === LOOPBACK;
  if (!privateIp(ip)) return false;
  const value = number(ip);
  return (number(address) & mask) === (value & mask) && (value & ~mask) !== 0 && (value | mask) !== -1;
}

function localLinks(address) {
  if (address === LOOPBACK) return [{ address }];
  const seen = new Set();
  const links = [];
  for (const row of Object.values(os.networkInterfaces()).flat()) {
    if (!row || row.internal || !privateIp(row.address) || !isIPv4(row.netmask) || seen.has(row.address)) continue;
    if (address !== undefined && row.address !== address) continue;
    const mask = number(row.netmask);
    const link = { address: row.address, mask };
    if (mask === 0 || (~mask & (~mask + 1)) !== 0 || !onLink(link, row.address)) continue;
    links.push(link);
    seen.add(row.address);
  }
  if (address !== undefined && !links.length) invalid();
  return links;
}

function addresses() {
  return localLinks().map(link => link.address);
}

function packet(fields) {
  const payload = Buffer.from(JSON.stringify({ service: SERVICE, ...fields }));
  if (payload.length > SIZE) invalid();
  // A response is never larger than the discovery request.
  const bytes = Buffer.alloc(SIZE, 32);
  payload.copy(bytes);
  return bytes;
}

function read(bytes) {
  if (bytes.length !== SIZE) return;
  try {
    const message = JSON.parse(bytes.toString('utf8'));
    if (message.service === SERVICE && typeof message.nonce === 'string' && /^[0-9a-f]{32}$/.test(message.nonce)) return message;
  } catch { /* Ignore foreign datagrams. */ }
}

function limitReplies() {
  let start = performance.now(), count = 0;
  const perAddress = new Map();
  return address => {
    if (performance.now() - start >= 1000) {
      start = performance.now();
      count = 0;
      perAddress.clear();
    }
    const n = perAddress.get(address) || 0;
    if (count >= 64 || n >= 4) return false;
    count++;
    perAddress.set(address, n + 1);
    return true;
  };
}

async function advertise({ address, port, name, fingerprint, signal, discoveryPort = PORT }) {
  signal?.throwIfAborted();
  if (!address || !isName(name) || !isFingerprint(fingerprint) || !isPort(port) ||
      !(isPort(discoveryPort) || address === LOOPBACK && discoveryPort === 0)) invalid();
  const [link] = localLinks(address);
  const allow = limitReplies();
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    let stopped = false;
    function stop() {
      if (stopped) return;
      stopped = true;
      signal?.removeEventListener('abort', abort);
      socket.close();
    }
    function fail(error) {
      stop();
      reject(error);
    }
    const abort = () => fail(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    socket.on('error', fail);
    socket.on('message', (bytes, peer) => {
      if (stopped || !isPort(peer.port) || !onLink(link, peer.address) || bytes.length !== SIZE || !allow(peer.address)) return;
      const msg = read(bytes);
      if (!msg || msg.type !== 'find' || Object.keys(msg).length !== 3) return;
      const response = packet({ type: 'hub', nonce: msg.nonce, name, port, fingerprint });
      socket.send(response, peer.port, peer.address, () => {});
    });
    // On Windows, receiving LAN multicast requires a wildcard bind. Join only
    // the selected NIC and reject sources outside its own directly attached subnet.
    socket.bind(discoveryPort, address === LOOPBACK ? LOOPBACK : '0.0.0.0', () => {
      if (stopped) return;
      try {
        if (address !== LOOPBACK) socket.addMembership(GROUP, address);
        stop.port = socket.address().port;
        resolve(stop);
      } catch (error) { fail(error); }
    });
  });
}

// Discover candidates only. A fingerprint learned here is not trusted until
// pairing has independently authorized the peer.
async function discover({ signal, address, fingerprint, timeoutMs = 1200, discoveryPort = PORT } = {}) {
  signal?.throwIfAborted();
  if (fingerprint !== undefined && !isFingerprint(fingerprint) || !isPort(discoveryPort) ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) invalid();
  const links = localLinks(address);
  if (!links.length) return [];
  const found = new Map();
  const nonce = randomBytes(16).toString('hex');
  const request = packet({ type: 'find', nonce });
  return new Promise((resolve, reject) => {
    const sockets = new Set();
    let done = false, repeat;
    const abort = () => finish(signal.reason);
    const timer = setTimeout(() => finish(), timeoutMs);
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(repeat);
      signal?.removeEventListener('abort', abort);
      for (const socket of sockets) socket.close();
      if (error) reject(error);
      else resolve([...found.values()]);
    }
    signal?.addEventListener('abort', abort, { once: true });
    const probes = [];
    for (const link of links) {
      const socket = dgram.createSocket('udp4');
      sockets.add(socket);
      const offline = () => {
        if (!done && sockets.delete(socket)) socket.close();
      };
      socket.on('error', offline);
      socket.on('message', (bytes, peer) => {
        if (done || peer.port !== discoveryPort || !onLink(link, peer.address)) return;
        const msg = read(bytes);
        if (!msg || msg.type !== 'hub' || msg.nonce !== nonce || !isName(msg.name) ||
            !isPort(msg.port) || !isFingerprint(msg.fingerprint) || Object.keys(msg).length !== 6 ||
            (fingerprint && msg.fingerprint !== fingerprint) || found.size >= 64) return;
        if (!found.has(msg.fingerprint)) {
          found.set(msg.fingerprint, { name: msg.name, address: peer.address, port: msg.port, fingerprint: msg.fingerprint });
        }
      });
      socket.bind(0, link.address, () => {
        if (done || !sockets.has(socket)) return;
        const local = link.address === LOOPBACK;
        try {
          if (!local) {
            socket.setMulticastInterface(link.address);
            socket.setMulticastTTL(1);
          }
          const probe = () => {
            if (!done && sockets.has(socket)) socket.send(request, discoveryPort, local ? LOOPBACK : GROUP, () => {});
          };
          probes.push(probe);
          probe();
        } catch { offline(); }
      });
    }
    if (timeoutMs >= 600) repeat = setTimeout(() => probes.forEach(probe => probe()), 400);
  });
}

module.exports = { addresses, advertise, discover };
