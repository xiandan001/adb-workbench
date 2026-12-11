const test = require('node:test');
const assert = require('node:assert/strict');
const { createChatGptCommands } = require('../electron/lib/ai-chatgpt-commands.cjs');

const profileId = '804dfa04-ac99-4345-ada8-ef7a9585261a';
const profile = { id: profileId, email: 'owner@example.test', connected: true, sharing: true, revision: 'grant-one' };
const local = { requests: 2, inputTokens: 25, outputTokens: 17, totalTokens: 42, updatedAt: 3000 };
const windows = [{ durationMinutes: 10080, usedPercent: 17, resetsAt: 1797000000000 }];

function fixture(quota, getProfile = () => profile) {
  return createChatGptCommands({
    session: { getProfile },
    codexAccount: { quota },
    getLocalUsage(id) { assert.equal(id, profileId); return local; },
  });
}

test('concurrent ChatGPT card reads use one CLI quota lookup and expose local totals separately', async () => {
  let requests = 0;
  const commands = fixture(async ({ expectedAccountLabel }) => {
    assert.equal(expectedAccountLabel, profile.email);
    requests++;
    return { ok: true, windows, checkedAt: 9000, accountLabel: 'Owner@EXAMPLE.TEST' };
  });
  const [first, second] = await Promise.all([
    commands.run('chatgpt_usage', { profileId }),
    commands.run('chatgpt_usage', { profileId }),
  ]);
  assert.equal(requests, 1);
  assert.equal(first.status, 'ok');
  assert.equal(first.profileId, profileId);
  assert.deepEqual(first.codex, { windows, checkedAt: 9000 });
  assert.deepEqual(first.local, local);
  assert.deepEqual(second, first);
  assert.doesNotMatch(JSON.stringify(first), /@|grant-one/);
});

test('unmatched or unavailable Codex login preserves real application counts without guessing limits', async () => {
  const mismatch = fixture(async () => ({ ok: true, windows, accountLabel: 'other@example.test' }));
  const result = await mismatch.run('chatgpt_usage', { profileId });
  assert.equal(result.status, 'not-matched');
  assert.equal(result.codex, null);
  assert.deepEqual(result.local, local);
  const noCli = fixture(async () => { throw new Error('private network detail'); });
  const fallback = await noCli.run('chatgpt_usage', { profileId });
  assert.equal(fallback.status, 'unavailable');
  assert.equal(fallback.codex, null);
  assert.deepEqual(fallback.local, local);
  assert.doesNotMatch(JSON.stringify(fallback), /private network detail/);
});

test('disconnected, ungranted and replaced profiles never receive usage from an earlier grant', async () => {
  let calls = 0;
  for (const item of [null, { ...profile, connected: false }, { ...profile, sharing: false }]) {
    const commands = fixture(async () => { calls++; }, () => item);
    await assert.rejects(commands.run('chatgpt_usage', { profileId }), { code: 'AI_TOOLS_CHATGPT_SHARING_REQUIRED' });
  }
  assert.equal(calls, 0);
  let current = profile;
  const switched = fixture(async () => {
    current = { ...profile, revision: 'grant-two' };
    return { ok: true, windows, accountLabel: profile.email };
  }, () => current);
  await assert.rejects(switched.run('chatgpt_usage', { profileId }), { code: 'AI_TOOLS_APP_MODEL_CHANGED' });
  await assert.rejects(switched.run('chatgpt_usage', { profileId, email: profile.email }), { code: 'AI_TOOLS_INVALID_REQUEST' });
});
