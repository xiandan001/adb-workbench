// Run against a frozen source tree and the current checkout. No network, real accounts or credentials.
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { transformSync } = require('rolldown/utils');
const { renderToStaticMarkup } = require('react-dom/server');
const React = require('react');
const root = path.resolve(process.argv[2] || '.');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const lib = name => require(path.join(root, 'electron/lib', name + '.cjs'));
const tr = (value, args) => value.replace(/\{(\d+)\}/g, (_, index) => args[index]);
const profiles = ['alpha', 'beta'].map(id => ({ id, email: id + '@example.test', connected: true, sharing: true }));
const appModel = { source: 'chatgpt', providerId: 'alpha', model: 'active-model', name: 'ChatGPT · a***a@example.test' };
const catalog = { profileId: 'beta', expanded: false, model: 'draft-model', models: [{ id: 'draft-model', displayName: 'Pending model' }] };

function renderCard() {
  const home = read('src/components/ai-tools/AiProviderHome.jsx');
  const gate = home.match(/const showChatGpt = (.+);/)[1];
  const file = read('src/components/ai-tools/AiChatGptAccountCard.jsx');
  const code = transformSync('card.jsx', file.replace(/^import .*$/gm, '').replace('export default ', ''), { jsx: { runtime: 'classic' } }).code;
  const stubs = Object.fromEntries([...new Set(file.match(/(?<=<)[A-Z]\w+/g))].map(key => [key, () => null]));
  const seeded = code.replace(/(const \[(status|profileChoice|catalog), [^\]]+\] = ).+?;/g, '$1[fixture.$2, () => {}];');
  const Card = vm.runInNewContext(seeded + '\nAiChatGptAccountCard', { ...React, React, ...stubs, tr, useLocale: () => 'zh-CN',
    fixture: { status: { profiles }, profileChoice: 'beta', catalog } });
  const render = needle => {
    if (!vm.runInNewContext(gate, { active: true, can: () => true, needle, tr })) return '';
    return renderToStaticMarkup(React.createElement(Card, { active: true, can: () => true, appModel, needle,
      theme: { button: {} }, onMatch: () => {} }));
  };
  const html = render('');
  assert.ok(html.includes('Pending model'));
  const queries = ['chatgpt', 'openai', 'alpha@example.test', 'beta@example.test', 'active-model', 'draft-model', 'pending model', 'no-match'];
  return { searchCorrect: queries.filter(query => !!render(query) === (query !== 'no-match')).length, queries: queries.length,
    bothAccountsAndModels: ['a***a@example.test', 'b***a@example.test', 'active-model', 'Pending model'].every(item => html.includes(item)),
    leaksFullEmailInCard: profiles.some(profile => html.includes(profile.email)) };
}

async function checkErrors() {
  const session = read('electron/lib/ai-chatgpt-session.cjs');
  const body = session.slice(session.indexOf('  async function models('), session.indexOf('  async function signOut('));
  let classified = 0;
  const cases = ['RATE_LIMIT', 'NETWORK', 'DENIED', 'REAUTH_REQUIRED'];
  for (const kind of cases) {
    const code = 'AI_TOOLS_CHATGPT_' + kind;
    const models = vm.runInNewContext(body + '\nmodels', {
      usableProfile: () => ({}), getAccessToken: async () => '', authError: () => new Error('authorization'),
      wire: { models: async () => { throw Object.assign(new Error('private fixture'), { code }); } },
      publicWireError: lib('ai-chatgpt-wire').publicWireError,
    });
    await assert.rejects(models({ profileId: 'test' }), error => {
      if (error.code === code) classified++;
      return !error.message.includes('private fixture');
    });
  }
  return { classified, cases: cases.length };
}

async function checkCache() {
  const { createAiWorkspaceService } = lib('ai-workspace-service');
  const caseId = '08ab873c-d08d-42ff-be01-dca99fbbdfdf';
  let current;
  const service = createAiWorkspaceService({ getExternalModelSelection: () => current, membership: async () => ({ activated: true, scope: 'vip' }),
    evidence: { list: () => [], collect: async () => ({ entries: [{ id: 'E1', text: 'fixture' }], bytes: 7, truncated: false }) },
    client: async () => ({ ok: true, text: JSON.stringify({ summary: 'fixture', findings: [{ title: 'observed', detail: 'fixture', evidenceIds: ['E1'] }], hypotheses: [], nextSteps: [], limitations: ['fixture'] }) }) });
  try {
    const first = await service.call('collect', { caseId, question: 'fixture', text: 'fixture', mode: 'analysis' });
    assert.equal(first.ok, true);
    let stale = 0, hits = 0;
    for (const source of ['api', 'chatgpt']) {
      for (const revision of ['v1', 'v2']) {
        current = { source, providerId: 'same-id', model: 'same-model', revision };
        for (let i = 0; i < 2; ++i) {
          const result = await service.call('analyze', { caseId, previewId: first.preview.id, consent: true });
          assert.equal(result.ok, true);
          if (result.cached) { if (i) hits++; else stale++; }
        }
      }
    }
    return { stale, hits, calls: 8 };
  } finally { service.dispose(); }
}
(async () => console.log(JSON.stringify({ ...renderCard(), ...await checkErrors(), ...await checkCache() })))();
