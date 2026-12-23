const path = require('node:path');
const fs = require('node:fs');
const { tr } = require('./localization.cjs');
const { fail } = require('./ai-tools-file-safety.cjs');
const { UUID } = require('./ai-tools-migration-common.cjs');
const { getAiToolsCatalog } = require('./ai-tools-catalog.cjs');
const { projectConfig } = require('./ai-tools-config-adapters.cjs');

const tools = new Set(['codex', 'claude', 'gemini', 'opencode', 'agy']);
const safeModel = /^[a-zA-Z0-9][a-zA-Z0-9_.:/+-]{0,255}$/;
function projectType(root) {
  // Check only known markers in the folder the user explicitly selected.
  for (const [marker, type] of [
    ['settings.gradle.kts', 'Gradle'], ['settings.gradle', 'Gradle'], ['Android.bp', 'Android'],
    ['package.json', 'Node.js'], ['pyproject.toml', 'Python'], ['requirements.txt', 'Python'],
    ['pom.xml', 'Maven'], ['Cargo.toml', 'Rust'], ['go.mod', 'Go'], ['pubspec.yaml', 'Flutter'],
  ]) {
    if (fs.lstatSync(path.join(root,marker), {throwIfNoEntry:false})?.isFile()) {
      if (type === 'Gradle' && fs.lstatSync(path.join(root,'app'), {throwIfNoEntry:false})?.isDirectory()) return 'Android';
      return type;
    }
  }
  return '';
}

function profileFor(toolId, providerId, model, getProvider) {
  const invalid = () => fail('AI_TOOLS_PROJECT_PROVIDER', tr('请核对项目供应商、密钥和模型，再重新预览。'));
  if (!providerId) {
    if (toolId === 'agy' || (model && (!tools.has(toolId) || typeof model !== 'string' || !safeModel.test(model)))) throw invalid();
    return { provider:null, model:model || '' };
  }
  if (!tools.has(toolId) || typeof providerId !== 'string' || !UUID.test(providerId)) throw invalid();
  const provider = getProvider(providerId);
  const selected = model || provider?.model;
  if (!provider || provider.id !== providerId || !provider.apiKey || !provider.targetApps?.includes(toolId) ||
      !getAiToolsCatalog().find(tool=>tool.id===toolId)?.protocols.includes(provider.protocol) ||
      typeof selected !== 'string' || !safeModel.test(selected) ||
      ['constructor','prototype','__proto__'].includes(selected)) throw invalid();
  // The Codex endpoint goes into a fixed CLI override, never a shell expression.
  if (toolId === 'codex' && !/^https?:\/\/[a-zA-Z0-9.\-:[\]]+(?:\/[a-zA-Z0-9._~:/+-]*)?$/.test(provider.baseUrl)) throw invalid();
  return { provider, model:selected };
}

function processProfile(toolId, provider, model) {
  const env = {};
  const args = [];
  if (!provider) return {args:model ? ['--model',model] : [],env};
  if (toolId === 'claude') {
    env[provider.cliConfig?.claude?.authField === 'ANTHROPIC_API_KEY' ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN'] = provider.apiKey;
    env.ANTHROPIC_BASE_URL = provider.baseUrl;
    env.ANTHROPIC_MODEL = model;
    args.push('--model',model);
  } else if (toolId === 'codex') {
    env.AWB_PROJECT_API_KEY = provider.apiKey;
    args.push('--model',model, '-c',"model_provider='awb_project'",
      '-c',"model_providers.awb_project.name='Workbench'",
      '-c',"model_providers.awb_project.base_url='"+provider.baseUrl+"'",
      '-c',"model_providers.awb_project.wire_api='responses'",
      '-c',"model_providers.awb_project.env_key='AWB_PROJECT_API_KEY'");
  } else if (toolId === 'opencode') {
    env.OPENCODE_CONFIG_CONTENT = projectConfig(toolId,'config','{}',{...provider,model}).content;
  } else if (toolId === 'gemini' || toolId === 'agy') {
    env.GEMINI_API_KEY = provider.apiKey;
    env.GOOGLE_GEMINI_BASE_URL = provider.baseUrl;
    if (toolId === 'gemini') args.push('--model',model);
  }
  return {args,env};
}

module.exports = { projectType, profileFor, processProfile };
