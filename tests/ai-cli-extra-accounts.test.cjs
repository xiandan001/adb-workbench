const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { readGeminiAccounts } = require('../electron/lib/ai-cli-extra-accounts.cjs');

const unavailable = { status: 'unavailable', accounts: [] };

async function withGeminiHome(run) {
  const localTemp = fs.realpathSync(os.tmpdir());
  const home = fs.mkdtempSync(path.join(localTemp, 'awb-gemini-account-'));
  const previousHome = process.env.GEMINI_CLI_HOME;
  const previousSandbox = process.env.SANDBOX;
  process.env.GEMINI_CLI_HOME = home;
  delete process.env.SANDBOX;
  try {
    const settings = path.join(home, '.gemini');
    fs.mkdirSync(settings);
    await run(settings);
  } finally {
    if (previousHome === undefined) delete process.env.GEMINI_CLI_HOME;
    else process.env.GEMINI_CLI_HOME = previousHome;
    if (previousSandbox === undefined) delete process.env.SANDBOX;
    else process.env.SANDBOX = previousSandbox;
    assert.equal(path.dirname(fs.realpathSync(home)), localTemp);
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('Gemini reads the configured home and masks only the cached active email', async () => {
  await withGeminiHome(async settings => {
    fs.writeFileSync(path.join(settings, 'google_accounts.json'), JSON.stringify({
      active: 'fixture.user+test@Example.TEST', old: ['old-user@example.test']
    }));
    assert.deepEqual(await readGeminiAccounts(), { status: 'configured', accounts: [{ label: 'f***@example.test', method: 'oauth' }] });
  });
});

test('missing or inactive Gemini cache does not infer a sign-out or inspect credential files', async () => {
  await withGeminiHome(async settings => {
    fs.writeFileSync(path.join(settings, 'oauth_creds.json'), '{"active":"must-not-read@secret.test"}');
    assert.deepEqual(await readGeminiAccounts(), unavailable);
    fs.writeFileSync(path.join(settings, 'google_accounts.json'), '{"active":null,"old":["old@example.test"]}');
    assert.deepEqual(await readGeminiAccounts(), unavailable);
  });
});

test('Gemini does not expose malformed, unexpected, linked, or oversized cache data', async () => {
  await withGeminiHome(async settings => {
    const cache = path.join(settings, 'google_accounts.json');
    for (const body of ['[{"active":"someone@example.test"}]', '{"active":"not-an-email"}', '{"active":"ok@example.test","token":"unexpected"}',
      '{"active":"ok@example.test","old":[{"email":"bad@example.test"}]}', '{"active":"ok@example.test"\u0000}', ' '.repeat(16 * 1024 + 1)]) {
      fs.writeFileSync(cache, body);
      assert.deepEqual(await readGeminiAccounts(), unavailable);
    }
    fs.unlinkSync(cache);
    const credential = path.join(settings, 'fixture-not-account.json');
    fs.writeFileSync(credential, '{"active":"linked@example.test"}');
    fs.linkSync(credential, cache);
    assert.deepEqual(await readGeminiAccounts(), unavailable);
  });
});

test('Gemini rejects cancelled account reads and ambiguous home paths', async () => {
  await withGeminiHome(async settings => {
    fs.writeFileSync(path.join(settings, 'google_accounts.json'), '{"active":"fixture@example.test"}');
    const controller = new AbortController();
    controller.abort();
    assert.deepEqual(await readGeminiAccounts({ signal: controller.signal }), unavailable);
    process.env.GEMINI_CLI_HOME = '.';
    assert.deepEqual(await readGeminiAccounts(), unavailable);
  });
});
