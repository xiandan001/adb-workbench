const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { X509Certificate, createPrivateKey, generateKeyPair, randomBytes, randomUUID, sign } = require('node:crypto');

const host = 'lab.veylo.invalid';
const fail = code => { throw Object.assign(new Error(code), { code }); };

// Fixed, local X.509 leaf. Only the certificate envelope is encoded here;
// the runtime supplies key generation, SPKI, ECDSA, verification and PEM.
function der(tag, ...items) {
  const data = Buffer.concat(items);
  const n = data.length;
  if (n > 65535) fail('LAB_CERT');
  const length = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), data]);
}
const sequence = (...items) => der(0x30, ...items);
const oid = hex => der(0x06, Buffer.from(hex, 'hex'));
function dateField(time) {
  const stamp = new Date(time).toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z';
  return stamp.slice(0, 4) < '2050' ? der(0x17, Buffer.from(stamp.slice(2))) : der(0x18, Buffer.from(stamp));
}

async function issue(address) {
  const { publicKey, privateKey } = await promisify(generateKeyPair)('ec', { namedCurve: 'prime256v1' });
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 1;
  const algorithm = sequence(oid('2a8648ce3d040302')); // ecdsa-with-SHA256
  const name = sequence(der(0x31, sequence(oid('550403'), der(0x0c, Buffer.from(host)))));
  const now = Date.now();
  const extensions = sequence(
    sequence(oid('551d13'), der(0x04, sequence())), // CA=false
    // Express the TLS purposes via EKU only. Electron's BoringSSL rejects a
    // directly pinned self-signed leaf with a digitalSignature-only KeyUsage.
    sequence(oid('551d25'), der(0x04, sequence(oid('2b06010505070301'), ...(address ? [] : [oid('2b06010505070302')])))),
    sequence(oid('551d11'), der(0x04, sequence(address ? der(0x87, Buffer.from(address.split('.').map(Number))) : der(0x82, Buffer.from(host))))),
  );
  const body = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), algorithm, name,
    sequence(dateField(now - 300000), dateField(now + (address ? 3600000 : 3650 * 86400000))), name,
    publicKey.export({ type: 'spki', format: 'der' }), der(0xa3, extensions),
  );
  const signature = await promisify(sign)('sha256', body, privateKey);
  const cert = new X509Certificate(sequence(body, algorithm, der(0x03, Buffer.from([0]), signature)));
  return { version: 1, cert: cert.toString(), key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

function verify({ version, cert, key }) {
  const leaf = new X509Certificate(cert);
  if (version !== 1 || typeof key !== 'string' || leaf.ca || leaf.checkHost(host) !== host ||
      !leaf.verify(leaf.publicKey) || !leaf.checkPrivateKey(createPrivateKey(key)) ||
      !(Date.parse(leaf.validFrom) <= Date.now() && Date.now() < Date.parse(leaf.validTo))) fail('LAB_IDENTITY');
  return { tls: { cert: leaf.toString(), key }, fingerprint: leaf.fingerprint256 };
}

// A concurrent first launch must adopt the winning identity, not replace it.
// Link only an already synced, encrypted temp file, then remove its temp name.
async function publish(file, bytes) {
  const stage = file + '.' + randomUUID() + '.tmp';
  const handle = await fs.open(stage, 'wx', 0o600);
  try {
    try { await handle.writeFile(bytes); await handle.sync(); }
    finally { await handle.close(); }
    try { await fs.link(stage, file); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  } finally { await fs.unlink(stage); }
}

async function loadIdentity({ root, safeStorage }) {
  if (!safeStorage?.isEncryptionAvailable?.() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') fail('LAB_STORAGE');
  const file = path.join(root, 'identity-v1.bin');
  let exists;
  try {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(root)).isDirectory()) fail('LAB_STORAGE');
    exists = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  } catch { fail('LAB_STORAGE'); }
  if (!exists) {
    let identity;
    try { identity = await issue(); verify(identity); }
    catch { fail('LAB_CERT'); }
    try { await publish(file, safeStorage.encryptString(JSON.stringify(identity))); }
    catch { fail('LAB_STORAGE'); }
  }
  try {
    const meta = await fs.lstat(file);
    if (!meta.isFile() || !meta.size || meta.size > 16384) fail('LAB_IDENTITY');
    return verify(JSON.parse(safeStorage.decryptString(await fs.readFile(file))));
  } catch { fail('LAB_IDENTITY'); }
}

// A one-off server leaf, never the workbench's persisted mTLS key.
async function mobileIdentity(address) {
  const { endpoint } = require('./lab-dashboard.cjs');
  if (endpoint('https://' + address).hostname !== address) fail('LAB_IDENTITY');
  const { key, cert } = await issue(address);
  const leaf = new X509Certificate(cert);
  if (!leaf.checkIP(address) || !leaf.checkPrivateKey(createPrivateKey(key))) fail('LAB_IDENTITY');
  return { key, cert, fingerprint: leaf.fingerprint256 };
}

module.exports = { loadIdentity, mobileIdentity };
