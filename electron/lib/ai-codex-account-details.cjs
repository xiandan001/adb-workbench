const { createAiCliStatusRunner, CODEX_DETAILS_ARGS } = require('./ai-cli-status-runner.cjs');
const { parseCodexAccount } = require('./ai-local-accounts.cjs');
const { fail } = require('./ai-tools-file-safety.cjs');
const { tr } = require('./localization.cjs');

const PAGE_SIZE = 8;
const MAX_PAGES = 4;
const UNAVAILABLE = 'AI_TOOLS_CODEX_DETAILS_UNAVAILABLE';
const LOGIN_REQUIRED = 'AI_TOOLS_CODEX_LOGIN_REQUIRED';
const unavailable = () => fail(UNAVAILABLE, tr('无法读取本机 AI 账户，请刷新重试。'));
const loginRequired = () => fail(LOGIN_REQUIRED, tr('请在本机 Codex 中使用 ChatGPT 登录后重试。'));

function quotaWindows(result) {
  const byId = result.rateLimitsByLimitId;
  const bucket = byId && Object.hasOwn(byId, 'codex') ? byId.codex : result.rateLimits;
  if (!bucket || bucket.limitId != null && bucket.limitId !== 'codex') return [];
  return [bucket.primary, bucket.secondary].filter(window => Number.isInteger(window?.usedPercent)
    && window.usedPercent >= 0 && window.usedPercent <= 100).map(window => ({
    durationMinutes: Number.isSafeInteger(window.windowDurationMins) && window.windowDurationMins > 0
      ? window.windowDurationMins : null,
    usedPercent: window.usedPercent,
    resetsAt: Number.isSafeInteger(window.resetsAt) && window.resetsAt > 0 && window.resetsAt <= 8640000000000
      ? window.resetsAt * 1000 : null,
  }));
}

function readModel(row) {
  const id = row?.model;
  if (row?.hidden === true || typeof id !== 'string' || !/^[a-z0-9][a-z0-9._:/-]{0,255}$/i.test(id)) return null;
  const modalities = row.inputModalities;
  if (modalities !== undefined && (!Array.isArray(modalities) || !modalities.includes('text'))) return null;
  const displayName = row.displayName;
  const safeName = typeof displayName === 'string' && displayName.length <= 160 && displayName.trim()
    && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(displayName) ? displayName.trim() : id;
  return { id, displayName: safeName, isDefault: row.isDefault === true };
}

function createCodexAccountDetails({ runner = createAiCliStatusRunner(), now = Date.now } = {}) {
  async function read(kind, signal, expectedAccountLabel) {
    let id = 1;
    let phase = 'initialize';
    let accountLabel = null;
    const isQuota = kind === 'quota';
    const models = new Map();
    const cursors = new Set();
    const initialize = {
      id, method: 'initialize', params: {
        clientInfo: { name: 'veylo_codex_details', version: '1.0.0' },
        capabilities: { explicitGatewayOauth: true },
      },
    };

    function sendRequest(send, method, params) {
      send(JSON.stringify({ id: ++id, method, params }));
    }

    function requestModels(send, cursor) {
      sendRequest(send, 'model/list', { modelProvider: 'openai', limit: PAGE_SIZE, includeHidden: false,
        ...(cursor ? { cursor } : {}) });
    }

    let response;
    try {
      response = await runner.run('codex', CODEX_DETAILS_ARGS, {
        signal, input: JSON.stringify(initialize) + '\n',
        onLine(line, send) {
          let message;
          try { message = JSON.parse(line); } catch { return undefined; }
          if (['provider', 'details'].includes(phase) && message?.method === 'account/updated'
            && message.params?.reason !== 'workspaceRoutingReady') return { error: UNAVAILABLE };
          if (message?.id !== id) return undefined;
          const { result } = message;
          if (message.error || !result || typeof result !== 'object' || Array.isArray(result)) return { error: UNAVAILABLE };

          if (phase === 'initialize') {
            phase = 'account';
            send(JSON.stringify({ method: 'initialized' }));
            sendRequest(send, 'account/read', { refreshToken: false });
            return undefined;
          }

          if (phase === 'account') {
            if (!Object.hasOwn(result, 'account')) return { error: UNAVAILABLE };
            if (result.account?.type !== 'chatgpt') return { error: LOGIN_REQUIRED };
            accountLabel = parseCodexAccount(result).accounts[0]?.label ?? null;
            if (expectedAccountLabel !== undefined && (!accountLabel || accountLabel.toLowerCase() !== expectedAccountLabel.toLowerCase())) {
              return { ok: false, accountMismatch: true };
            }
            phase = 'provider';
            sendRequest(send, 'modelProvider/list', {});
            return undefined;
          }

          if (phase === 'provider') {
            // Managed requirements take precedence over the CLI's pinned provider override.
            if (result.defaultProviderId !== 'openai' || !Array.isArray(result.data)
              || !result.data.some(row => row?.id === 'openai' && row.settings?.type === 'openai'
                && row.baseUrl === 'https://chatgpt.com/backend-api/codex')) return { error: UNAVAILABLE };
            phase = 'details';
            if (isQuota) sendRequest(send, 'account/rateLimits/read', {
              supportsLunaReserve: false, excludeResetCreditDetails: true,
            });
            else requestModels(send);
            return undefined;
          }

          if (isQuota) {
            const windows = quotaWindows(result);
            return windows.length ? { ok: true, accountLabel, windows, checkedAt: now() } : { error: UNAVAILABLE };
          }

          if (!Array.isArray(result.data) || result.data.length > PAGE_SIZE) return { error: UNAVAILABLE };
          for (const row of result.data) {
            const model = readModel(row);
            if (model && (!models.has(model.id) || model.isDefault)) models.set(model.id, model);
          }
          const cursor = result.nextCursor;
          if (cursor == null) return { ok: true, accountLabel, models: [...models.values()] };
          if (typeof cursor !== 'string' || !cursor || cursor.length > 512
            || cursors.has(cursor) || cursors.size >= MAX_PAGES - 1) return { error: UNAVAILABLE };
          cursors.add(cursor);
          requestModels(send, cursor);
          return undefined;
        },
      });
    } catch (error) {
      if (signal?.aborted || error?.code === 'AI_TOOLS_CANCELLED') throw fail('AI_TOOLS_CANCELLED', tr('AI 工具操作已取消'));
      throw unavailable();
    }
    if (response?.result?.error === LOGIN_REQUIRED) throw loginRequired();
    if (response?.result?.accountMismatch === true) return { ok: false, accountMismatch: true };
    if (response?.code !== 0 || response.result?.ok !== true) throw unavailable();
    return response.result;
  }

  return { quota: ({ signal, expectedAccountLabel } = {}) => read('quota', signal, expectedAccountLabel),
    models: ({ signal } = {}) => read('models', signal) };
}

module.exports = { createCodexAccountDetails };
