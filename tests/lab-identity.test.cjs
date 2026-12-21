const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const https = require('node:https');
const { once } = require('node:events');
const { X509Certificate, createPrivateKey, randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { loadIdentity } = require('../electron/lib/lab-identity.cjs');

// This key belongs to the isolated test process, not the machine's credential store.
function testStorage() {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(value), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]);
    },
    decryptString(bytes) {
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString();
    }
  };
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lab-identity-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, safeStorage: testStorage() };
}

test('parallel first use and restart retain one encrypted LAN identity', async t => {
  const options = await fixture(t);
  const attempts = await Promise.all(Array.from({ length: 5 }, () => loadIdentity(options)));
  const { tls, fingerprint } = await loadIdentity(options);
  assert.match(fingerprint, /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.ok(attempts.every(item => item.fingerprint === fingerprint));
  const cert = new X509Certificate(tls.cert);
  assert.equal(cert.fingerprint256, fingerprint);
  assert.ok(cert.verify(cert.publicKey));
  assert.ok(cert.checkPrivateKey(createPrivateKey(tls.key)));
  assert.equal(cert.ca, false);
  assert.equal(cert.checkHost('lab.veylo.invalid'), 'lab.veylo.invalid');
  const files = await fs.readdir(options.root);
  assert.equal(files.length, 1);
  const bytes = await fs.readFile(path.join(options.root, files[0]));
  assert.equal(bytes.includes('PRIVATE KEY'), false);
  assert.equal(bytes.includes(tls.key), false);
});

test('secure storage required; a damaged or foreign identity never gets silently regenerated', async t => {
  const options = await fixture(t);
  for (const safeStorage of [null, { isEncryptionAvailable: () => false },
    { ...testStorage(), getSelectedStorageBackend: () => 'basic_text' }]) {
    await assert.rejects(loadIdentity({ ...options, safeStorage }), { code: 'LAB_STORAGE' });
  }
  assert.equal((await fs.readdir(options.root)).length, 0);
  const original = await loadIdentity(options);
  await assert.rejects(loadIdentity({ ...options, safeStorage: testStorage() }), { code: 'LAB_IDENTITY' });
  assert.equal((await loadIdentity(options)).fingerprint, original.fingerprint);
  const file = path.join(options.root, (await fs.readdir(options.root))[0]);
  const replacement = await loadIdentity(await fixture(t));
  const bytes = options.safeStorage.encryptString(JSON.stringify({ version: 1, cert: original.tls.cert, key: replacement.tls.key }));
  for (const damaged of [bytes, Buffer.from('broken'), Buffer.alloc(0)]) {
    await fs.writeFile(file, damaged);
    await assert.rejects(loadIdentity(options), { code: 'LAB_IDENTITY' });
    assert.ok((await fs.readFile(file)).equals(damaged));
  }
});

test('real loopback: trust only the pinned HTTPS host, and authenticate the client by its leaf fingerprint', async t => {
  const host = await loadIdentity(await fixture(t));
  const peer = await loadIdentity(await fixture(t));
  assert.notEqual(host.fingerprint, peer.fingerprint);
  let received = 0;
  const server = https.createServer({ ...host.tls, requestCert: true, rejectUnauthorized: false }, (req, res) => {
    if (req.socket.getPeerCertificate()?.fingerprint256 !== peer.fingerprint) {
      res.writeHead(403).end();
      return;
    }
    received++;
    res.end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  function request(identity, ca = host.tls.cert, servername = 'lab.veylo.invalid') {
    return new Promise((resolve, reject) => {
      https.get({ host: '127.0.0.1', port: server.address().port, agent: false, servername,
        rejectUnauthorized: true, ...identity, ca, signal: AbortSignal.timeout(5000) }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
  }
  assert.equal(await request(peer.tls), 200);
  assert.equal(await request({}), 403);
  assert.equal(await request(host.tls), 403);
  await assert.rejects(request(peer.tls, peer.tls.cert));
  await assert.rejects(request(peer.tls, host.tls.cert, 'wrong.invalid'));
  assert.equal(received, 1);
});

// Electron uses BoringSSL, whereas the CLI tests above run on OpenSSL. Both
// must accept the same pin with normal certificate and hostname verification.
if (!process.versions.electron && process.platform === 'win32') {
  test('bundled Electron accepts the generated LAN identity in a standalone loopback process', async () => {
    const run = require('node:util').promisify(require('node:child_process').execFile);
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => /^(?:SystemRoot|WINDIR|TEMP|TMP|PATH|SYSTEMDRIVE)$/i.test(key)));
    const { stdout } = await run(require('electron'), [__filename], {
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 15000, windowsHide: true,
    });
    assert.match(stdout, /real loopback: trust only the pinned HTTPS host/);
  });
}
