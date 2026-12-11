const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createAiCliStatusRunner } = require('../electron/lib/ai-cli-status-runner.cjs');

const root = 'C:\\Program Files\\Fixture CLI';
const desktop = 'C:\\Desktop CLI\\codex.exe';
const home = 'C:\\Home Directory';
const codex = ['app-server', '--listen', 'stdio://'];
const claude = ['auth', 'status'];
const codexShim = root + '\\codex.cmd';
const codexPackage = root + '\\node_modules\\@openai\\codex';
const claudeShim = root + '\\claude.cmd';
const claudePackage = root + '\\node_modules\\@anthropic-ai\\claude-code';

function fixture({ files = {}, found = {}, options = {}, start } = {}) {
  const calls = [];
  const io = {
    stat: async file => {
      if (!Object.hasOwn(files, file)) throw Object.assign(new Error('Missing fixture'), { code: 'ENOENT' });
      return { isFile: () => true, size: Buffer.byteLength(files[file]) };
    },
    readFile: async file => {
      if (!file.endsWith('\\package.json')) throw new Error('Only npm metadata may be read');
      return Buffer.from(files[file]);
    },
  };
  const runner = createAiCliStatusRunner({
    platform: 'win32', arch: 'x64', home, io,
    environment: { Path: root + ';C:\\Desktop CLI', HOME: home, CODEX_HOME: 'C:\\Explicit Codex directory', XDG_DATA_HOME: 'C:\\Data',
      CLAUDE_CONFIG_DIR: 'C:\\Claude config', PI_CODING_AGENT_DIR: 'C:\\Pi data', OPENAI_API_KEY: 'fixture-secret',
      ANTHROPIC_API_KEY: 'fixture-secret', NODE_OPTIONS: 'fixture-secret', RUST_LOG: 'fixture-secret', NO_COLOR: '0' },
    findExecutable: command => found[command],
    spawnProcess(executable, args, spawnOptions) {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kills = 0;
      child.kill = () => { child.kills++; };
      calls.push({ executable, args, spawnOptions, child });
      queueMicrotask(() => start?.(child));
      return child;
    },
    ...options,
  });
  return { runner, calls };
}

test('resolve a standard npm Codex shim to its native architecture package without running a shell', async () => {
  const executable = codexPackage + '\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe';
  const { runner, calls } = fixture({
    found: { codex: codexShim, pi: root + '\\pi.cmd' },
    files: { [codexPackage + '\\package.json']: '{"name":"@openai/codex","bin":{"codex":"bin/codex.js"}}', [executable]: 'binary', [desktop]: 'other binary' },
    start: child => { child.stderr.write('fixture warning'); child.emit('close', 0); },
  });
  assert.equal(await runner.available('codex'), true);
  assert.equal(await runner.available('pi'), true);
  assert.equal(await runner.available('python'), false);
  assert.deepEqual(calls, []);
  assert.deepEqual(await runner.run('codex', codex), { code: 0, stdout: '', stderr: 'fixture warning' });
  const [call] = calls;
  assert.equal(call.executable, executable);
  assert.deepEqual(call.args, codex);
  assert.deepEqual(call.spawnOptions, {
    cwd: home, env: { Path: root + ';C:\\Desktop CLI', HOME: home, CODEX_HOME: 'C:\\Explicit Codex directory', XDG_DATA_HOME: 'C:\\Data',
      CLAUDE_CONFIG_DIR: 'C:\\Claude config', PI_CODING_AGENT_DIR: 'C:\\Pi data', NO_COLOR: '1' },
    windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
  });
});

test('PATH discovery skips an unknown command wrapper and can use a later absolute Codex exe', async () => {
  const { runner, calls } = fixture({ found: { codex: codexShim }, files: { [desktop]: 'binary' },
    start: child => child.emit('close', 2) });
  assert.equal(await runner.available('codex'), true);
  assert.deepEqual(await runner.run('codex', codex), { code: 2, stdout: '', stderr: '' });
  assert.equal(calls[0].executable, desktop);
});

test('Claude uses the native npm executable or the official legacy JS entry through node', async () => {
  const manifest = claudePackage + '\\package.json';
  const binary = claudePackage + '\\bin\\claude.exe';
  const jsEntry = claudePackage + '\\cli.js';
  const node = root + '\\node.exe';
  for (const [executable, expectedArgs, files] of [
    [binary, claude, { [manifest]: '{"name":"@anthropic-ai/claude-code","bin":{"claude":"bin/claude.exe"}}', [binary]: 'binary' }],
    [node, [jsEntry, ...claude], {
      [manifest]: '{"name":"@anthropic-ai/claude-code","bin":{"claude":"cli.js"}}', [jsEntry]: 'javascript', [node]: 'binary',
    }],
  ]) {
    const { runner, calls } = fixture({ found: { claude: claudeShim }, files, start: child => child.emit('close', 0) });
    await runner.run('claude', claude);
    assert.equal(calls[0].executable, executable);
    assert.deepEqual(calls[0].args, expectedArgs);
    assert.equal(calls[0].spawnOptions.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
  }
});

test('Codex line handshake sends only complete lines and ends its owned process on a successful result', async () => {
  const writes = [];
  const { runner, calls } = fixture({
    found: { codex: desktop }, files: { [desktop]: 'binary' },
    start(child) {
      child.stdin.on('data', data => writes.push(data.toString()));
      const first = Buffer.from('ready 好\r\n');
      child.stdout.write(first.subarray(0, 7));
      child.stdout.write(first.subarray(7));
      child.stdout.write('checked\n');
      assert.equal(child.stdin.writableEnded, true);
      child.emit('close', 0);
    },
  });
  const lines = [];
  const answer = await runner.run('codex', codex, { input: 'initialize\n', onLine(line, send) {
    lines.push(line);
    if (line === 'ready 好') send('account read');
    else if (line === 'checked') return { mode: 'chatgpt' };
  } });
  assert.deepEqual(lines, ['ready 好', 'checked']);
  assert.deepEqual(writes, ['initialize\n', 'account read\n']);
  assert.deepEqual(answer.result, { mode: 'chatgpt' });
  assert.equal(calls[0].child.kills, 0);
});

test('timeout, cancellation and excess output terminate only the owned child and keep errors generic', async () => {
  const files = { [desktop]: 'binary' }, found = { codex: desktop };
  const deadline = fixture({ files, found, options: { timeoutMs: 10 } });
  await assert.rejects(deadline.runner.run('codex', codex), { code: 'AI_TOOLS_CLI_STATUS_FAILED' });
  assert.equal(deadline.calls[0].child.kills, 1);

  const abort = new AbortController();
  const aborted = fixture({ files, found, start: () => abort.abort() });
  await assert.rejects(aborted.runner.run('codex', codex, { signal: abort.signal }), { code: 'AI_TOOLS_CANCELLED' });
  assert.equal(aborted.calls[0].child.kills, 1);

  const large = fixture({ files, found, options: { maxBytes: 16 }, start: child => {
    child.stdout.write('123456789'); child.stderr.write('fixture-private-value');
  } });
  await assert.rejects(large.runner.run('codex', codex), error => error.code === 'AI_TOOLS_CLI_STATUS_FAILED'
    && !error.message.includes('fixture-private-value'));
  assert.equal(large.calls[0].child.kills, 1);
});

test('reject non-allowlisted launch commands and never execute a shell wrapper', async () => {
  const { runner, calls } = fixture({ found: { codex: codexShim, pi: root + '\\pi.cmd', opencode: root + '\\opencode.cmd' },
    files: { [codexShim]: 'unknown shell wrapper' } });
  assert.equal(await runner.available('codex'), false);
  assert.equal(await runner.available('opencode'), true);
  await assert.rejects(runner.run('codex', ['login']), { code: 'AI_TOOLS_CLI_STATUS_FAILED' });
  await assert.rejects(runner.run('codex', codex), { code: 'AI_TOOLS_CLI_STATUS_FAILED' });
  await assert.rejects(runner.run('pi', ['auth', 'check']), { code: 'AI_TOOLS_CLI_STATUS_FAILED' });
  await assert.rejects(runner.run('opencode', ['auth', 'list', '--format', 'json', '--standalone']), { code: 'AI_TOOLS_CLI_STATUS_FAILED' });
  assert.deepEqual(calls, []);
});

test('an early result closes stdin and stops a server that lingers after EOF', async () => {
  const { runner, calls } = fixture({
    found: { codex: desktop }, files: { [desktop]: 'binary' },
    start: child => child.stdout.write('finished\n'),
  });
  assert.deepEqual(await runner.run('codex', codex, { onLine: () => false }), {
    code: 0, stdout: 'finished\n', stderr: '', result: false,
  });
  assert.equal(calls[0].child.stdin.writableEnded, true);
  assert.equal(calls[0].child.kills, 1);
});


test('OpenClaw installation can be discovered without starting a Gateway connection', async () => {
  const shim = root + '\\openclaw.cmd';
  const { runner, calls } = fixture({ found: { openclaw: shim } });
  assert.equal(await runner.available('openclaw'), true);
  await assert.rejects(runner.run('openclaw', ['models', 'accounts', 'list', '--json']), { code: 'AI_TOOLS_CLI_STATUS_FAILED' });
  assert.deepEqual(calls, []);
});


test('Codex detail argv is pinned and does not admit alternative endpoints or provider IDs', async () => {
  const { CODEX_DETAILS_ARGS } = require('../electron/lib/ai-cli-status-runner.cjs');
  const { runner, calls } = fixture({ found: { codex: desktop }, files: { [desktop]: 'binary' },
    start: child => child.emit('close', 0) });
  const custom = CODEX_DETAILS_ARGS.map(argument => argument.replace('chatgpt.com', 'custom.invalid'));
  await assert.rejects(runner.run('codex', custom), { code: 'AI_TOOLS_CLI_STATUS_FAILED' });
  await runner.run('codex', CODEX_DETAILS_ARGS);
  assert.deepEqual(calls[0].args, [
    '-c', 'model_provider="openai"', '-c', 'chatgpt_base_url="https://chatgpt.com/backend-api/"',
    '-c', 'openai_base_url="https://chatgpt.com/backend-api/codex"', 'app-server', '--listen', 'stdio://',
  ]);
});
