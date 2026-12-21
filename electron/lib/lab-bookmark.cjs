const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { atomicWriteAsync } = require('./ai-workspace-store-async.cjs');

// Keep only an encrypted pointer and content hash. Loading a bookmark must
// always re-read the original file and still requires explicit confirmation.
function createLabBookmark(root, safeStorage) {
  const ref = path.join(root, 'lab-last-file.v1');
  const available = () => Boolean(safeStorage?.isEncryptionAvailable() &&
    safeStorage.getSelectedStorageBackend?.() !== 'basic_text');
  const fingerprint = config => createHash('sha256').update(JSON.stringify(config)).digest('hex');
  async function has() {
    const info = await fs.lstat(ref).catch(() => null);
    return Boolean(info?.isFile() && info.nlink === 1 && info.size > 0);
  }
  async function remember(file, config) {
    if (!available()) throw Error('LAB_STORAGE');
    const value = JSON.stringify({ file, hash: fingerprint(config) });
    await atomicWriteAsync(ref, safeStorage.encryptString(value));
  }
  async function load(readConfig) {
    try {
      if (!available() || !await has() || (await fs.stat(ref)).size > 65536) throw Error();
      const { file, hash } = JSON.parse(safeStorage.decryptString(await fs.readFile(ref)));
      if (!path.isAbsolute(file) || /^[\\/]{2}/.test(file)) throw Error();
      const config = await readConfig(file);
      if (fingerprint(config) !== hash) throw Error();
      return config;
    } catch { throw Error('LAB_RESELECT'); }
  }
  return { available, has, remember, load, forget: async () => {
    if (await has()) await fs.unlink(ref);
  } };
}
module.exports = { createLabBookmark };
