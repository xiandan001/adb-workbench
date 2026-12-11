const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocalAiAccounts, parseClaudeStatus, parseCodexAccount } = require('../electron/lib/ai-local-accounts.cjs');

test('Codex account status exposes public identity fields only', () => {
  assert.deepEqual(parseCodexAccount({ account: { type: 'chatgpt', email: 'person@example.test', token: 'SECRET' }, userId: 'ignored' }),
    { status: 'signed-in', accounts: [{ method: 'chatgpt', label: 'person@example.test' }] });
  assert.deepEqual(parseCodexAccount({ account: { type: 'chatgpt', email: 'Bearer SECRET' } }),
    { status: 'signed-in', accounts: [{ method: 'chatgpt' }] });
  assert.deepEqual(parseCodexAccount({ account: { type: 'apiKey', apiKey: 'SECRET' } }),
    { status: 'configured', accounts: [{ method: 'api-key' }] });
  assert.equal(parseCodexAccount({ account: null }).status, 'signed-out');
  assert.equal(parseCodexAccount({}).status, 'unavailable');
});

test('Claude recognizes absent login and installed CLI versions with login method only', () => {
  assert.deepEqual(parseClaudeStatus({ code: 0, stdout: JSON.stringify({
    authMethod: 'claude.ai', loggedIn: true, email: null, configDirectory: 'sensitive-path',
  }) }), { status: 'signed-in', accounts: [{ method: 'oauth' }] });
  assert.equal(parseClaudeStatus({ code: 1, stdout: '{"loggedIn":false}' }).status, 'signed-out');
  assert.equal(parseClaudeStatus({ code: 1, stdout: '{"loggedIn":true}' }).status, 'unavailable');
  assert.equal(parseClaudeStatus({ code: 1, stdout: 'exception with private information' }).status, 'unavailable');
});

test('catalog scan asks Codex for its current account without refresh and isolates failed tools', async () => {
  const toolIds = ['codex', 'claude', 'gemini', 'opencode', 'grokbuild', 'hermes', 'claude-desktop'];
  const calls = [];
  const runner = {
    async available(command) { return command !== 'hermes'; },
    async run(command, args, { input, onLine }) {
      calls.push([command, args]);
      if (command === 'claude') throw new Error('private stdout');
      const outgoing = [];
      assert.equal(JSON.parse(input).method, 'initialize');
      assert.equal(onLine('{"method":"account/updated"}', () => assert.fail('ignore notification')), undefined);
      assert.equal(onLine('{"id":1,"result":{"userAgent":"test"}}', value => outgoing.push(JSON.parse(value))), undefined);
      assert.deepEqual(outgoing, [{ method: 'initialized' }, {
        id: 2, method: 'account/read', params: { refreshToken: false },
      }]);
      return { result: onLine('{"id":2,"result":{"account":{"type":"chatgpt","email":"person@example.test","token":"private-token"}}}', () => {}) };
    },
  };
  let time = 200;
  const detector = createLocalAiAccounts({
    tools: toolIds.map(id => ({ id })), runner, now: () => time,
    gemini: async () => ({ status: 'configured', accounts: [{ method: 'oauth', label: 'a***@example.test' }] }),
  });
  const result = await detector.list();
  assert.equal(result.checkedAt, time);
  assert.deepEqual(result.tools.map(tool => tool.status),
    ['signed-in', 'unavailable', 'configured', 'unsupported', 'unsupported', 'not-installed', 'unsupported']);
  assert.deepEqual(calls.map(call => call[0]), ['codex', 'claude']);
  assert.doesNotMatch(JSON.stringify(result), /private stdout|private-token/);
  assert.equal(await detector.list(), result);
  time += 1000;
  const [first, second] = await Promise.all([detector.list({ force: true }), detector.list({ force: true })]);
  assert.equal(first, second);
  assert.equal(first.checkedAt, time);
  assert.equal(calls.length, 4);
  time += 15001;
  assert.notEqual(await detector.list(), first);
  assert.equal(calls.length, 6);
});
