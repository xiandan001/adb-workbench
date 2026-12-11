const { tr } = require('./localization.cjs');
const { fail } = require('./ai-tools-file-safety.cjs');

const COMMANDS = Object.freeze({
  chatgpt_status: [],
  chatgpt_sign_in: ['profileId', 'addAccount'],
  chatgpt_cancel: [],
  chatgpt_disconnect: ['profileId'],
  chatgpt_remove: ['profileId', 'restoreBuiltin'],
  chatgpt_models: ['profileId'],
  chatgpt_apply: ['profileId', 'model'],
  chatgpt_usage: ['profileId'],
  chatgpt_usage_open: [],
});
const PROFILE_ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const invalid = () => fail('AI_TOOLS_INVALID_REQUEST', tr('AI 工具请求格式无效'));

function createChatGptCommands({ session, appModel, openBrowser, codexAccount, getLocalUsage, clearLocalUsage }) {
  const pendingUsage = new Map();

  async function readUsage(profileId, signal) {
    const profile = session.getProfile(profileId);
    if (!profile?.connected || !profile.sharing) {
      throw fail('AI_TOOLS_CHATGPT_SHARING_REQUIRED', tr('请先为此账户启用 ChatGPT 套餐用量。'));
    }
    const email = profile.email?.trim().toLowerCase();
    let status = 'not-matched';
    let codex = null;
    // This lookup is only a same-email Codex CLI reference. It cannot identify an app-specific plan limit.
    if (email) {
      try {
        const result = await codexAccount.quota({ signal, expectedAccountLabel: email });
        if (result.ok && result.accountLabel?.toLowerCase() === email && result.windows?.length) {
          codex = { windows: result.windows, checkedAt: result.checkedAt };
          status = 'ok';
        }
      } catch (error) {
        if (error?.code !== 'AI_TOOLS_CODEX_LOGIN_REQUIRED') status = 'unavailable';
      }
    }
    if (signal?.aborted) throw fail('AI_TOOLS_CANCELLED', tr('AI 工具操作已取消'));
    const current = session.getProfile(profileId);
    if (!current?.connected || !current.sharing || current.revision !== profile.revision) {
      throw fail('AI_TOOLS_APP_MODEL_CHANGED', tr('应用内模型的供应商配置或凭据已变化，请重新审阅后发送'));
    }
    return { ok: true, profileId, checkedAt: Date.now(), local: getLocalUsage(profileId), codex, status };
  }

  async function run(command, args, signal) {
    if (!Object.hasOwn(COMMANDS, command) || Object.keys(args).some(key => !COMMANDS[command].includes(key))) throw invalid();
    const { profileId, model } = args;
    if (COMMANDS[command].includes('profileId') && !(command === 'chatgpt_sign_in' && profileId === undefined)) {
      if (typeof profileId !== 'string' || !PROFILE_ID.test(profileId)) throw invalid();
    }
    switch (command) {
      case 'chatgpt_status': return { ok: true, ...session.snapshot() };
      case 'chatgpt_sign_in':
        if (args.addAccount !== undefined && (typeof args.addAccount !== 'boolean' || args.addAccount && profileId)) throw invalid();
        return { ok: true, ...await session.signIn({ profileId, addAccount: args.addAccount, signal }) };
      case 'chatgpt_cancel': return { ok: true, ...session.cancel() };
      case 'chatgpt_disconnect': return { ok: true, ...await session.signOut({ profileId, signal }) };
      case 'chatgpt_remove': {
        if (typeof args.restoreBuiltin !== 'boolean') throw invalid();
        const result = await appModel.removeChatGpt(args, { signal });
        clearLocalUsage(profileId);
        return { ok: true, ...result };
      }
      case 'chatgpt_models': return { ok: true, models: await session.models({ profileId, signal }) };
      case 'chatgpt_apply': return appModel.applyChatGpt({ profileId, model }, { signal });
      case 'chatgpt_usage': {
        if (!pendingUsage.has(profileId)) {
          pendingUsage.set(profileId, readUsage(profileId, signal).finally(() => pendingUsage.delete(profileId)));
        }
        return pendingUsage.get(profileId);
      }
      case 'chatgpt_usage_open':
        await openBrowser('https://chatgpt.com/settings/usage');
        return { ok: true };
      default: throw invalid();
    }
  }
  return { names: Object.keys(COMMANDS), run };
}

module.exports = { createChatGptCommands };
