const path = require('node:path');
const { createHmac, randomBytes } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { tr } = require('./localization.cjs');
const { atomicReplace, decodeConfig, fail, readSafe } = require('./ai-tools-file-safety.cjs');

const FILE_NAME = 'app-model.v1.json';
const MAX_BYTES = 4096;
// Compare effective settings within this process, without storing credentials in cache keys.
const revisionKey = randomBytes(32);
const revisionOf = value => createHmac('sha256', revisionKey).update(JSON.stringify(value)).digest('hex');

function modelSourceStatus(selection) {
  if (selection?.unavailable) return { ok: true, external: false, unavailable: true };
  const state = { ok: true, external: Boolean(selection) };
  if (selection?.label) state.modelSource = { source: selection.source, label: selection.label, model: selection.model };
  return state;
}
const PROVIDER_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function parseChoice(value) {
  const model = typeof value?.model === 'string' ? value.model.trim() : '';
  const chatGpt = value?.source === 'chatgpt';
  if (!value || Object.keys(value).length !== (chatGpt ? 3 : 2) || typeof value.providerId !== 'string'
    || !PROVIDER_ID.test(value.providerId) || !model || value.model.length > 256
    || /[\x00-\x1f\x7f]/.test(value.model) || ['__proto__', 'prototype', 'constructor'].includes(model)) {
    throw fail('AI_TOOLS_APP_MODEL_INVALID', tr("请选择已保存的供应商并填写有效的模型 ID"));
  }
  return { providerId: value.providerId, model, ...(chatGpt && { source: 'chatgpt' }) };
}

function unavailable() {
  return fail('AI_TOOLS_APP_MODEL_UNAVAILABLE', tr("应用内模型不可用，请在模型供应商中重新选择，或恢复内置模型"));
}

function changed() {
  return fail('AI_TOOLS_APP_MODEL_CHANGED', tr("应用内模型的供应商配置或凭据已变化，请重新审阅后发送"));
}

function createAppModelSelection({ directory, getProvider, describeProvider, chatGpt }) {
  const file = path.join(directory, FILE_NAME);
  const read = () => readSafe(file, undefined, MAX_BYTES);

  function readChoice({ bytes } = read()) {
    if (!bytes) return null;
    const state = JSON.parse(decodeConfig(bytes));
    if (state?.version !== 1 || Object.keys(state).length !== 2) throw unavailable();
    return parseChoice(state.selection);
  }

  function resolve(choice) {
    if (choice.source === 'chatgpt') {
      const profile = chatGpt?.getProfile(choice.providerId);
      if (!profile?.connected || !profile.sharing || !profile.revision) throw unavailable();
      let name = 'ChatGPT';
      const address = /^(.)([^@]*)(@[^@]+)$/u.exec(profile.email || '');
      if (address) name += ' · ' + address[1] + '***' + (address[2].length > 1 ? address[2].slice(-1) : '') + address[3];
      if (profile.registrationNumber) name += ' · ' + tr('授权记录 {0}', { 0: profile.registrationNumber });
      return { profile, destination: { name, host: 'api.openai.com', model: choice.model, protocol: 'openai-responses', source: 'chatgpt' } };
    }
    const source = getProvider(choice.providerId);
    const provider = { ...source, model: choice.model };
    let description;
    try { description = describeProvider(provider); }
    catch (error) {
      if (error.code === 'AI_TOOLS_NETWORK_URL') {
        throw fail('AI_TOOLS_APP_MODEL_DIRECT_REQUIRED', tr("应用内模型仅支持直连 HTTPS 供应商，请选择其他供应商"));
      }
      throw error;
    }
    const { name, host, model, protocol } = description;
    return { source, provider, destination: { name, host, model, protocol } };
  }

  function response(appModel) {
    return { ok: true, appModel };
  }

  function publicChoice(choice, { name, protocol, host }) {
    return { ...choice, name, protocol, host };
  }

  function get() {
    let choice;
    try {
      choice = readChoice();
      return response(choice ? publicChoice(choice, resolve(choice).destination) : null);
    } catch { return response({ ...choice, unavailable: true }); }
  }

  function writeChoice(choice, destination, hash) {
    const bytes = Buffer.from(JSON.stringify({ version: 1, selection: choice }) + '\n');
    atomicReplace(file, bytes, hash, undefined, MAX_BYTES);
    return response(publicChoice(choice, destination));
  }

  function apply(input) {
    const choice = parseChoice(input);
    if (choice.source) throw unavailable();
    return writeChoice(choice, resolve(choice).destination, read().hash);
  }

  async function applyChatGpt({ profileId, model }, { signal } = {}) {
    const choice = parseChoice({ providerId: profileId, model, source: 'chatgpt' });
    const { profile, destination } = resolve(choice);
    const { hash } = read();
    const available = await chatGpt.models({ profileId, signal });
    if (signal?.aborted) throw fail('AI_TOOLS_CANCELLED', tr('AI 工具操作已取消'));
    if (!available.some(option => option.id === choice.model)) throw unavailable();
    if (resolve(choice).profile.revision !== profile.revision) throw changed();
    return writeChoice(choice, destination, hash);
  }

  function restore() {
    atomicReplace(file, null, read().hash, undefined, MAX_BYTES);
    return response(null);
  }

  function removeChatGpt({ profileId, restoreBuiltin }, { signal } = {}) {
    const saved = read();
    const choice = readChoice(saved);
    const applied = choice?.source === 'chatgpt' && choice.providerId === profileId;
    if (applied !== restoreBuiltin) throw changed();
    return chatGpt.signOut({ profileId, signal, commitRemoval(removeProfile) {
      // A token rotation may have finished while a different model was being selected.
      if (read().hash !== saved.hash) throw changed();
      if (!applied) return removeProfile();
      atomicReplace(file, null, saved.hash, undefined, MAX_BYTES);
      try { removeProfile(); }
      catch (error) {
        atomicReplace(file, saved.bytes, null, undefined, MAX_BYTES);
        throw error;
      }
    } });
  }

  function getTarget() {
    let choice;
    let resolved;
    try {
      choice = readChoice();
      if (!choice) return null;
      resolved = resolve(choice);
    } catch { throw unavailable(); }

    if (choice.source === 'chatgpt') {
      const { profile, destination } = resolved;
      function validate() {
        try {
          if (resolve(choice).profile.revision === profile.revision) return;
        } catch { /* A disconnected account invalidates this preview. */ }
        throw changed();
      }
      return { source: 'chatgpt', providerId: choice.providerId, model: choice.model, destination, validate, revision: revisionOf(profile.revision),
        getAccessToken: ({ signal } = {}) => chatGpt.getAccessToken({ profileId: choice.providerId, revision: profile.revision, signal }) };
    }

    const { source, provider, destination } = resolved;
    return {
      source: 'api', providerId: choice.providerId, model: choice.model, provider, destination, revision: revisionOf(source),
      async validate() {
        let current;
        try { current = getProvider(choice.providerId); }
        catch { throw changed(); }
        if (!isDeepStrictEqual(current, source)) throw changed();
      },
    };
  }

  return { get, apply, applyChatGpt, removeChatGpt, restore, getTarget };
}

module.exports = { createAppModelSelection, modelSourceStatus };
