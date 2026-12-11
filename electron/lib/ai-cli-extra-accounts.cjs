const os = require('node:os');
const path = require('node:path');
const { readSafe } = require('./ai-tools-file-safety.cjs');

const MAX_ACCOUNT_CACHE_BYTES = 16 * 1024;
const unavailable = () => ({ status: 'unavailable', accounts: [] });
const safeEmail = /^[A-Za-z0-9][A-Za-z0-9._+%-]{0,63}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

function cachedGeminiAccount(bytes) {
  const cache = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!cache || Array.isArray(cache) || typeof cache !== 'object'
    || Object.keys(cache).some(key => key !== 'active' && key !== 'old')
    || (cache.old !== undefined && (!Array.isArray(cache.old) || cache.old.some(email => typeof email !== 'string')))) return unavailable();
  const email = cache.active;
  if (typeof email !== 'string' || email.length > 254 || !safeEmail.test(email)) return unavailable();
  const domain = email.slice(email.indexOf('@') + 1).toLowerCase();
  return { status: 'configured', accounts: [{ label: email[0] + '***@' + domain, method: 'oauth' }] };
}

async function readGeminiAccounts({ signal } = {}) {
  if (signal?.aborted) return unavailable();
  const home = process.env.GEMINI_CLI_HOME || os.homedir();
  if (!path.isAbsolute(home) || /^[/\\]{2}/.test(home) || /[\x00-\x1f\x7f]/.test(home)
    || (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(home))) return unavailable();
  // Match Gemini's global runtime directory. The account cache is not an OAuth credential store.
  const runtime = process.platform === 'darwin' && process.env.SANDBOX === 'sandbox-exec' ? path.join(home, '.cache') : home;
  try {
    const { bytes } = readSafe(path.join(runtime, '.gemini', 'google_accounts.json'), undefined, MAX_ACCOUNT_CACHE_BYTES);
    return bytes && !signal?.aborted ? cachedGeminiAccount(bytes) : unavailable();
  } catch {
    return unavailable();
  }
}

module.exports = { readGeminiAccounts };
