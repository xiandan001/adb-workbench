const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createLabBookmark } = require('../electron/lib/lab-bookmark.cjs');

test('remembering LAN access does not cache keys, does not auto-connect and rejects a changed file', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lab-recent-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'my-station.json');
  const config = { cert: 'certificate-data', key: 'private-material', integrations: { token: 'do-not-copy' } };
  await fs.writeFile(file, JSON.stringify(config));
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: text => Buffer.from(text).reverse(),
    decryptString: bytes => bytes.reverse().toString()
  };
  const ref = createLabBookmark(dir, storage);
  assert.equal(await ref.has(), false);
  await ref.remember(file, config);
  const reopened = createLabBookmark(dir, storage);
  assert.equal(await reopened.has(), true);
  const bytes = await fs.readFile(path.join(dir, 'lab-last-file.v1'));
  assert.equal(bytes.includes(file), false);
  assert.deepEqual(Object.keys(JSON.parse(storage.decryptString(bytes))).sort(), ['file','hash']);
  let reads = 0;
  const read = async filename => { reads++; return JSON.parse(await fs.readFile(filename)); };
  assert.equal(reads, 0);
  assert.deepEqual(await reopened.load(read), config);
  await fs.writeFile(file, JSON.stringify({ ...config, key: 'replaced' }));
  await assert.rejects(reopened.load(read), /LAB_RESELECT/);
  await reopened.forget();
  assert.equal(await ref.has(), false);
  assert.equal((await read(file)).key, 'replaced');
  const unprotected = createLabBookmark(dir, { ...storage, getSelectedStorageBackend: () => 'basic_text' });
  assert.equal(unprotected.available(), false);
  await assert.rejects(unprotected.remember(file, config), /LAB_STORAGE/);
});
