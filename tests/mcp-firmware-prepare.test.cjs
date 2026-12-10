const test = require('node:test');
const assert = require('node:assert/strict');
const { createFirmwarePreparation } = require('../electron/lib/mcp-firmware-prepare.cjs');

const owner = 'fixture-session';
const draftPath = 'C:/bench/merged';
const entryPath = 'C:/bench/merged/download_agent/flash.xml';
const name = 'firmware_prepare';
const mtkModes = ['download-only', 'firmware-upgrade', 'format-all-download'];
const formatRestriction = { mode: 'format-all-download', reason: 'requires-explicit-data-erase-approval',
  erasesData: true, profileFlag: 'allowDataErase', requestFlag: 'confirmDataErase' };

function assertModeScopes(result) {
  assert.deepEqual(result.allowedModes, mtkModes);
  assert.equal(result.allowedModesScope, 'unattended-mcp');
  assert.deepEqual(result.desktopProfileModes, mtkModes);
  assert.deepEqual(result.unattendedMcpModes, mtkModes);
  assert.deepEqual(result.modeRestrictions, [formatRestriction]);
  assert.equal(result.firmwareCompatibilityVerified, false);
  assert.match(result.modeNotice, /allowDataErase=true/);
  assert.match(result.modeNotice, /confirmDataErase=true/);
  assert.doesNotMatch(result.modeNotice, /未开放/);
}

function fixture(options = {}) {
  const calls = [];
  let release;
  const provider = createFirmwarePreparation({
    resolve: async (platform, input) => { calls.push(['path', platform, input]); return entryPath; },
    preflight: async (platform, file, flags) => {
      calls.push(['preflight', platform, file, flags.requireCanonical]);
      return { ok: true, sizeBytes: 250, chip: 'MT8189', project: 'aiot8391p2_64_bsp',
        files: [{ name: 'boot.img', sizeBytes: 200, status: 'present' }] };
    },
    digest: async (platform, file, { signal, onProgress, onBytes, expectedPreflight }) => {
      calls.push(['hash', platform, file, expectedPreflight.chip]);
      onProgress({ checked: 1, total: 2 });
      onBytes({ readBytes: 250, totalBytes: 450 });
      return await new Promise((resolve, reject) => {
        release = () => resolve({ sha256: 'a'.repeat(64), files: [{}, {}] });
        signal.addEventListener('abort', () => { calls.push(['abort']); reject(Error('Aborted')); }, { once: true });
      });
    },
    ...options,
  });
  return { provider, calls, complete: () => release() };
}

test('one path starts one check and yields only a same-session, non-approved profile draft', async t => {
  const { provider, calls, complete } = fixture();
  t.after(() => provider.dispose());
  const args = { platform: 'mtk', path: draftPath };
  assert.equal((await provider.call(name, { ...args, mode: 'format-all-download' }, owner)).ok, false);
  assert.deepEqual(calls, []);
  const queued = await provider.call(name, args, owner);
  assert.deepEqual([queued.state, queued.approved, queued.firmwarePath, queued.dependencyCount, queued.sizeBytes],
    ['hashing', false, entryPath, 1, 450]);
  assertModeScopes(queued);
  assert.equal((await provider.call(name, args, owner)).draftRef, queued.draftRef);
  assert.equal((await provider.call(name, args, 'other')).code, 'FIRMWARE_PRESET_BUSY');
  assert.equal((await provider.call(name, { draftRef: queued.draftRef }, 'other')).code, 'FIRMWARE_PRESET_STALE');
  const progress = await provider.call(name, { draftRef: queued.draftRef, waitMs: 0 }, owner);
  assert.deepEqual(progress.progress, { checked: 1, total: 2, readBytes: 250, totalBytes: 450, percent: 55 });
  assert.equal(progress.firmwarePath, undefined);
  complete();
  await new Promise(resolve => setImmediate(resolve));
  const ready = await provider.call(name, { draftRef: queued.draftRef }, owner);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.approved, false);
  assertModeScopes(ready);
  assert.deepEqual(ready.profileDraft, { platform: 'mtk', firmwarePath: entryPath, sha256: 'a'.repeat(64) });
  assert.equal(ready.checkedFiles, 2);
  assert.ok(!Object.hasOwn(ready, 'profileId'));
  assert.deepEqual(calls.map(call => call[0]), ['path', 'preflight', 'hash']);
});

test('one waiting query returns as soon as the digest resolves, without duplicate hashing', async t => {
  const { provider, complete, calls } = fixture();
  t.after(() => provider.dispose());
  const args = { platform: 'mtk', path: draftPath };
  const { draftRef } = await provider.call(name, args, owner);
  let answered = false;
  const waiting = provider.call(name, { draftRef }, owner).then(value => { answered = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(answered, false);
  complete();
  assert.equal((await waiting).state, 'ready');
  assert.equal(calls.filter(call => call[0] === 'hash').length, 1);
});

test('caches only an intact receipt for new drafts and rehashes after change', async t => {
  let intact = true, checks = 0;
  const { provider, complete, calls } = fixture({ revalidate: async () => { checks++; return intact; } });
  t.after(() => provider.dispose());
  const args = { platform: 'mtk', path: draftPath };
  const { draftRef } = await provider.call(name, args, owner);
  complete();
  assert.equal((await provider.call(name, { draftRef }, owner)).reusedDigest, false);
  assert.equal((await provider.call(name, { draftRef }, 'other')).code, 'FIRMWARE_PRESET_STALE');
  const cached = await provider.call(name, args, 'other');
  assert.equal(cached.state, 'ready');
  assert.equal(cached.reusedDigest, true);
  assert.notEqual(cached.draftRef, draftRef);
  assert.equal(cached.approved, false);
  assert.equal(checks, 1);
  intact = false;
  const changed = await provider.call(name, args, owner);
  assert.equal(changed.state, 'hashing');
  assert.equal(calls.filter(call => call[0] === 'hash').length, 2);
  complete();
});

test('rejects missing and unrelated inputs before hashing', async () => {
  for (const [inspection, code] of [
    [{ ok: false, code: 'missing-files', files: [{ status: 'missing' }] }, 'FIRMWARE_PRESET_INCOMPLETE'],
    [{ ok: true, sizeBytes: 1, files: [{ name: 'secret.txt', sizeBytes: 10 }] }, 'FIRMWARE_PRESET_INVALID_FIRMWARE'],
    [{ ok: true, sizeBytes: 65 * 1024 ** 3, files: [] }, 'FIRMWARE_PRESET_LIMIT'],
  ]) {
    const { provider, calls } = fixture({ preflight: async () => inspection });
    const value = await provider.call(name, { platform: 'mtk', path: draftPath }, owner);
    assert.equal(value.code, code);
    assert.deepEqual(calls.map(call => call[0]), ['path']);
    provider.dispose();
  }
});

test('disconnect or server disposal hides drafts and aborts hashing', async () => {
  for (const close of [provider => provider.discardSession(owner), provider => provider.dispose()]) {
    const { provider, calls } = fixture();
    const { draftRef } = await provider.call(name, { platform: 'mtk', path: draftPath }, owner);
    close(provider);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.at(-1), ['abort']);
    assert.equal((await provider.call(name, { draftRef }, owner)).ok, false);
    provider.dispose();
  }
});
