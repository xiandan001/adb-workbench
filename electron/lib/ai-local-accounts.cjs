const { tr } = require('./localization.cjs');
const { fail } = require('./ai-tools-file-safety.cjs');
const { createAiCliStatusRunner } = require('./ai-cli-status-runner.cjs');
const { readGeminiAccounts } = require('./ai-cli-extra-accounts.cjs');

const COMMAND_NAMES = Object.freeze({ grokbuild: 'grok' });
const CACHE_MS = 15000;
const empty = status => ({ status, accounts: [] });
const account = (status, method, label) => ({ status, accounts: [{ method, ...(label ? { label } : {}) }] });

function publicEmail(value) {
  if (typeof value !== 'string' || value.length > 254 || !/^[A-Z\d.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Z\d](?:[A-Z\d.-]*[A-Z\d])?\.[A-Z]{2,63}$/i.test(value)) return undefined;
  return value;
}

function parseCodexAccount(result) {
  if (!result || !Object.hasOwn(result, 'account')) return empty('unavailable');
  const info = result.account;
  if (info === null) return empty('signed-out');
  if (info?.type === 'chatgpt') return account('signed-in', 'chatgpt', publicEmail(info.email));
  if (info?.type === 'apiKey') return account('configured', 'api-key');
  if (info?.type === 'amazonBedrock') return account('configured', 'third-party');
  return empty('unavailable');
}

async function readCodex(runner, signal) {
  let initialized = false;
  const initialize = { id: 1, method: 'initialize', params: { clientInfo: { name: 'veylo_account_status', version: '1.0.0' } } };
  const { result } = await runner.run('codex', ['app-server', '--listen', 'stdio://'], {
    signal, input: JSON.stringify(initialize) + '\n',
    onLine(line, send) {
      let message;
      try { message = JSON.parse(line); } catch { return undefined; }
      if (message?.id === 1 && !initialized) {
        if (!message.result || message.error) return empty('unavailable');
        initialized = true;
        send(JSON.stringify({ method: 'initialized' }));
        send(JSON.stringify({ id: 2, method: 'account/read', params: { refreshToken: false } }));
      } else if (initialized && message?.id === 2) {
        return message.error ? empty('unavailable') : parseCodexAccount(message.result);
      }
      return undefined;
    },
  });
  return result ?? empty('unavailable');
}

function parseClaudeStatus({ code, stdout }) {
  let info;
  try { info = JSON.parse(stdout); } catch { return empty('unavailable'); }
  if (code === 1 && info?.loggedIn === false) return empty('signed-out');
  if (code !== 0 || info?.loggedIn !== true) return empty('unavailable');
  switch (info.authMethod) {
    case 'claude.ai': return account('signed-in', 'oauth', publicEmail(info.email));
    case 'oauth_token': return account('configured', 'oauth');
    case 'api_key': case 'api_key_helper': return account('configured', 'api-key');
    case 'third_party': return account('configured', 'third-party');
    default: return empty('unavailable');
  }
}

function createLocalAiAccounts({ tools, runner = createAiCliStatusRunner(), gemini = readGeminiAccounts, now = Date.now }) {
  let cached;
  let pending;
  const cancelled = () => fail('AI_TOOLS_CANCELLED', tr('AI 工具操作已取消'));
  async function detect({ id }, signal) {
    if (id === 'claude-desktop') return { toolId: id, ...empty('unsupported') };
    let result;
    try {
      if (signal?.aborted) throw cancelled();
      const installed = await runner.available(COMMAND_NAMES[id] ?? id);
      if (!installed) result = empty('not-installed');
      else if (id === 'codex') result = await readCodex(runner, signal);
      else if (id === 'claude') result = parseClaudeStatus(await runner.run('claude', ['auth', 'status'], { signal }));
      else if (id === 'gemini') result = await gemini({ signal });
      else result = empty('unsupported');
    } catch {
      if (signal?.aborted) throw cancelled();
      result = empty('unavailable');
    }
    return { toolId: id, ...result };
  }

  async function list({ force = false, signal } = {}) {
    if (signal?.aborted) throw cancelled();
    if (!force && cached && now() - cached.checkedAt < CACHE_MS) return cached;
    if (!pending) pending = Promise.all(tools.map(tool => detect(tool, signal))).then(detected => {
      if (signal?.aborted) throw cancelled();
      cached = { ok: true, tools: detected, checkedAt: now() };
      return cached;
    }).finally(() => { pending = undefined; });
    return pending;
  }

  return { list };
}

module.exports = { createLocalAiAccounts, parseCodexAccount, parseClaudeStatus };
