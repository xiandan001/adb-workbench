const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createAiWorkspaceService } = require('../electron/lib/ai-workspace-service.cjs');
const { registerHandlers, cleanup } = require('../electron/lib/ai-workspace.cjs');
const { withLocale, getLocale } = require('../electron/lib/localization.cjs');

const analysis = { summary: 'fixture', findings: [{ title: 'observed', detail: 'fixture detail', evidenceIds: ['E1'] }], hypotheses: [], nextSteps: [], limitations: ['clock unknown'] };
const task = { name: 'fixture task', description: 'review first', steps: [{ type: 'screenshot', label: 'capture' }] };
function harness(overrides = {}) {
  let now = 1000;
  const calls = [], saved = [];
  const deps = { client: async args => { calls.push(args); return { ok: true, text: JSON.stringify(analysis), usage: null }; },
    evidence: { list: () => [], collect: async () => ({ entries: [{ id: 'E1', text: 'fixture data' }], bytes: 50, truncated: false }) },
    membership: async () => ({ activated: true, scope: 'vip' }), saveTask: async draft => { saved.push(draft); return { ...draft, id: 'new-script' }; },
    confirmSave: async () => true, now: () => now, ...overrides };
  const service = createAiWorkspaceService(deps);
  return { service, calls, saved, deps, advance: ms => { now += ms; } };
}
const collect = (h, caseId) => h.service.call('collect', { caseId, mode: 'analysis', question: 'synthetic question', text: 'synthetic' });

test('collection never calls AI; consent sends the exact frozen redacted question and evidence', async () => {
  const h = harness(); const caseId = randomUUID();
  const p = await collect(h, caseId); assert.equal(p.ok, true); assert.equal(h.calls.length, 0);
  const invalid = await h.service.call('analyze', { caseId, previewId: p.preview.id }); assert.equal(invalid.ok, false);
  const answer = await h.service.call('analyze', { caseId, previewId: p.preview.id, consent: true });
  assert.equal(answer.ok, true); assert.equal(h.calls.length, 1);
  assert.deepEqual(JSON.parse(h.calls[0].userContent), { question: p.preview.question, evidence: p.preview.entries });
  assert.equal(answer.usage, null);
  assert.equal((await h.service.call('analyze', { caseId, previewId: p.preview.id, consent: true })).cached, true);
  assert.equal(h.calls.length, 1);
});

test('verification recommendations are optional, sanitized and limited to checks applicable to frozen context', async () => {
  const cards = [{ title: 'Check token=private-value', checkIds: ['device_info'], expectedObservation: 'Compare password=private-observation' },
    { title: 'Unknown application target', checkIds: ['app_process'], expectedObservation: 'Observe a process.' }];
  const h = harness({ client: async args => { h.calls.push(args); return { ok: true, text: JSON.stringify({ ...analysis, verificationChecks: cards }) }; } });
  const caseId = randomUUID(), collected = await collect(h, caseId);
  const answer = await h.service.call('analyze', { caseId, previewId: collected.preview.id, consent: true });
  assert.equal(answer.ok, true); assert.equal(answer.result.verificationChecks.length, 1);
  assert.deepEqual(answer.result.verificationChecks[0].checkIds, ['device_info']);
  assert.ok(!JSON.stringify(answer.result).includes('private-value')); assert.ok(!JSON.stringify(answer.result).includes('private-observation'));
  assert.ok(answer.result.limitations.some(item => /缺少应用目标/.test(item)));
  assert.equal(h.calls.length, 1); assert.match(h.calls[0].systemPrompt, /Allowed check identifiers/);
});

for (const reasoningPrefix of ['', '<think>Synthetic planning only; not report content.</think>\n']) {
  test(`analysis accepts empty optional fields without changing consented evidence${reasoningPrefix ? ' after a reasoning prefix' : ''}`, async t => {
    const nullable = { ...analysis, findings: analysis.findings.map(finding => ({ ...finding, citations: null })), verificationChecks: null };
    const h = harness({ client: async args => {
      h.calls.push(args);
      return { ok: true, text: reasoningPrefix + JSON.stringify(nullable), usage: null };
    } });
    t.after(() => h.service.dispose());
    const caseId = randomUUID(), collected = await collect(h, caseId);
    assert.equal(collected.ok, true);
    const frozen = structuredClone(collected.preview);
    const answer = await h.service.call('analyze', { caseId, previewId: collected.preview.id, consent: true });
    assert.equal(answer.ok, true);
    assert.equal(h.calls.length, 1);
    assert.equal(Object.hasOwn(answer.result, 'verificationChecks'), false);
    assert.equal(Object.hasOwn(answer.result.findings[0], 'citations'), false);
    assert.deepEqual(answer.result, analysis);
    assert.deepEqual(answer.turn.preview, frozen);
    assert.deepEqual(JSON.parse(h.calls[0].userContent), { question: frozen.question, evidence: frozen.entries });
    const prompt = h.calls[0].systemPrompt;
    for (const field of ['hypotheses', 'nextSteps', 'limitations']) assert.ok(prompt.includes(`"${field}"`));
    assert.match(prompt, /include all four arrays; use \[\] when empty/i);
    assert.match(prompt, /startLine/); assert.match(prompt, /endLine/);
    assert.match(prompt, /integer/i);
    assert.match(prompt, /frozen numeric startLine and endLine without renumbering/i);
  });
}

test('malformed analysis keeps materials private and retryable only after another explicit consent', async t => {
  const raw = '{"summary":"raw-output-private-marker","findings":';
  const h = harness({ client: async args => {
    h.calls.push(args);
    return { ok: true, text: h.calls.length === 1 ? raw : JSON.stringify(analysis), usage: null };
  } });
  t.after(() => h.service.dispose());
  const caseId = randomUUID(), collected = await collect(h, caseId);
  const original = structuredClone(collected.preview);
  const args = { caseId, previewId: original.id, consent: true };
  const failed = await h.service.call('analyze', args);
  assert.equal(failed.ok, false); assert.equal(failed.code, 'invalid_output');
  assert.match(failed.error, /本次材料已保留|保留本次材料/);
  assert.equal(JSON.stringify(failed).includes('raw-output-private-marker'), false);
  assert.equal(failed.result, undefined); assert.equal(failed.turn, undefined);
  assert.equal(h.calls.length, 1);
  assert.equal((await h.service.call('analyze', { ...args, consent: false })).ok, false);
  assert.equal(h.calls.length, 1);
  const retried = await h.service.call('analyze', args);
  assert.equal(retried.ok, true); assert.equal(retried.cached, false);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[0].userContent, h.calls[1].userContent);
  assert.deepEqual(retried.turn.preview, original);
  assert.deepEqual(retried.result, analysis);
});

test('foreign, expired and replaced preview tokens cannot submit old content', async () => {
  const h = harness(); const a = randomUUID(), b = randomUUID();
  const p = await collect(h, a);
  assert.equal((await h.service.call('analyze', { caseId: b, previewId: p.preview.id, consent: true })).ok, false);
  await collect(h, a);
  assert.equal((await h.service.call('analyze', { caseId: a, previewId: p.preview.id, consent: true })).ok, false);
  const p2 = await collect(h, a); h.advance(16 * 60000);
  assert.equal((await h.service.call('analyze', { caseId: a, previewId: p2.preview.id, consent: true })).ok, false);
  assert.equal(h.calls.length, 0);
});

test('a new explicit analysis follows current locale without changing frozen evidence or reusing another language cache', async () => {
  const seen = [];
  const h = harness({ client: async args => { seen.push({ locale: getLocale(), content: args.userContent }); return { ok: true, text: JSON.stringify(analysis) }; } });
  const caseId = randomUUID(); const p = await withLocale('zh-CN', () => collect(h, caseId));
  const args = { caseId, previewId: p.preview.id, consent: true };
  assert.equal((await withLocale('zh-CN', () => h.service.call('analyze', args))).ok, true);
  assert.equal((await withLocale('ja-JP', () => h.service.call('analyze', args))).cached, false);
  assert.deepEqual(seen.map(item => item.locale), ['zh-CN', 'ja-JP']);
  assert.equal(seen[0].content, seen[1].content);
  assert.equal((await withLocale('ja-JP', () => h.service.call('analyze', args))).cached, true);
});

test('main-process membership check blocks model calls and task saving without changing saved settings', async () => {
  const h = harness({ membership: async () => ({ activated: false, scope: 'free' }) });
  const caseId = randomUUID();
  assert.equal((await h.service.call('plan', { caseId, question: 'fixture' })).code, 'AI_MEMBERSHIP');
  assert.equal((await h.service.call('generateTask', { caseId, goal: 'fixture' })).code, 'AI_MEMBERSHIP');
  assert.equal((await h.service.call('saveTask', { caseId, draftId: randomUUID() })).code, 'AI_MEMBERSHIP');
  assert.equal(h.calls.length, 0); assert.equal(h.saved.length, 0);
});

test('the selected external model permits analysis and drafts without unlocking task saving', async t => {
  const selected = { source: 'api', providerId: 'fixture-provider', model: 'fixture-model' };
  const h = harness({ getExternalModelSelection: () => ({ ...selected, apiKey: 'not-public' }),
    membership: async () => ({ activated: false, scope: 'free' }),
    client: async args => {
      h.calls.push(args);
      const payload = JSON.parse(args.userContent);
      return { ok: true, text: JSON.stringify(payload.goal ? task : payload.availableChecks ? { checks: ['device_info'], reason: 'fixture' } : analysis) };
    } });
  t.after(() => h.service.dispose());
  const sources = await h.service.call('sources');
  assert.equal(sources.entitled, false);
  assert.deepEqual(sources.externalModel, { source: selected.source, model: selected.model });
  const caseId = randomUUID();
  assert.equal((await h.service.call('plan', { caseId, question: 'fixture' })).ok, true);
  const collected = await collect(h, caseId);
  assert.equal((await h.service.call('analyze', { caseId, previewId: collected.preview.id, consent: true })).ok, true);
  const draft = await h.service.call('generateTask', { caseId, goal: 'fixture' });
  assert.equal(draft.ok, true, draft.error);
  assert.ok(h.calls.every(call => JSON.stringify(call.externalModel) === JSON.stringify(selected)));
  assert.equal((await h.service.call('saveTask', { caseId, draftId: draft.draft.id })).code, 'AI_MEMBERSHIP');
  assert.equal(h.saved.length, 0);
});

test('the same material cache is partitioned by source, provider, and selected model', async t => {
  let selected = { source: 'api', providerId: 'fixture-one', model: 'fixture-model' };
  const h = harness({ getExternalModelSelection: async () => selected });
  t.after(() => h.service.dispose());
  const caseId = randomUUID(), collected = await collect(h, caseId);
  const action = () => h.service.call('analyze', { caseId, previewId: collected.preview.id, consent: true });
  for (const choice of [selected, { ...selected, model: 'another-model' }, { ...selected, providerId: 'second-provider' },
    { ...selected, source: 'chatgpt' }, null]) {
    selected = choice;
    assert.equal((await action()).cached, false);
    assert.equal((await action()).cached, true);
    assert.deepEqual(h.calls.at(-1).externalModel, selected);
  }
  assert.equal(h.calls.length, 5);
});

test('same-ID credentials and grants partition reports without exposing revisions to the renderer', async t => {
  let selection = { source: 'api', providerId: 'private-id', model: 'same', label: 'Local', revision: 'private-revision' };
  const h = harness({ getExternalModelSelection: () => selection });
  t.after(() => h.service.dispose());
  const caseId = randomUUID(), collected = await collect(h, caseId);
  const action = () => h.service.call('analyze', { caseId, previewId: collected.preview.id, consent: true });
  for (const source of ['api', 'chatgpt']) {
    for (const revision of ['private-revision', 'other-private-revision']) {
      selection = { ...selection, source, revision };
      const state = await h.service.call('sources');
      assert.deepEqual(state.externalModel, { source, model: 'same', label: 'Local' });
      assert.doesNotMatch(JSON.stringify(state), /private/);
      assert.equal((await action()).cached, false);
      assert.equal((await action()).cached, true);
    }
  }
  selection = { unavailable: true };
  assert.equal((await h.service.call('sources')).modelUnavailable, true);
  assert.equal((await action()).code, 'AI_TOOLS_APP_MODEL_UNAVAILABLE');
  assert.equal(h.calls.length, 4);
});

test('a changed external model cannot reuse an in-flight report as the new model result', async t => {
  let selected = { source: 'chatgpt', providerId: 'fixture-account', model: 'fixture-model' };
  const h = harness({ getExternalModelSelection: () => selected,
    membership: async () => ({ activated: false, scope: 'free' }),
    client: async args => {
      h.calls.push(args);
      selected = { ...selected, model: 'changed-model' };
      return { ok: true, text: JSON.stringify(analysis) };
    } });
  t.after(() => h.service.dispose());
  const caseId = randomUUID(), collected = await collect(h, caseId);
  const args = { caseId, previewId: collected.preview.id, consent: true };
  const switched = await h.service.call('analyze', args);
  assert.equal(switched.code, 'AI_SEND_CHANGED');
  assert.equal(switched.turn, undefined);
  const answer = await h.service.call('analyze', args);
  assert.equal(answer.cached, false);
  assert.equal(h.calls.length, 2);
});

test('case concurrency is bounded and cancelling one case never cancels another', async () => {
  const pending = [];
  const h = harness({ client: args => new Promise(resolve => {
    pending.push({ args, resolve }); args.signal.addEventListener('abort', () => resolve({ ok: false, code: 'cancelled', error: 'cancelled' }));
  }) });
  const a = randomUUID(), b = randomUUID(), c = randomUUID();
  const first = h.service.call('plan', { caseId: a, question: 'one' });
  const second = h.service.call('plan', { caseId: b, question: 'two' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await h.service.call('plan', { caseId: a, question: 'duplicate' })).code, 'AI_BUSY');
  assert.equal((await h.service.call('plan', { caseId: c, question: 'third' })).code, 'AI_CONCURRENCY');
  await h.service.call('cancel', { caseId: a }); assert.equal((await first).cancelled, true);
  assert.equal(pending[1].args.signal.aborted, false);
  pending[1].resolve({ ok: true, text: JSON.stringify({ checks: ['device_info'], reason: 'fixture' }) });
  assert.equal((await second).ok, true);
});

test('generated task is strictly validated, confirmed and saved once without any execution API', async () => {
  const h = harness({ client: async () => ({ ok: true, text: JSON.stringify(task), usage: null }) });
  const caseId = randomUUID(); const generated = await h.service.call('generateTask', { caseId, goal: 'synthetic goal' });
  assert.equal(generated.ok, true); assert.equal(h.saved.length, 0);
  const saved = await h.service.call('saveTask', { caseId, draftId: generated.draft.id });
  assert.equal(saved.ok, true); assert.equal(h.saved.length, 1); assert.deepEqual(h.saved[0], task);
  assert.equal((await h.service.call('saveTask', { caseId, draftId: generated.draft.id })).ok, false);
});

test('manual task edits are validated locally, confirmed exactly and saved without a second model call', async () => {
  const confirmed = [];
  const h = harness({ client: async args => { h.calls.push(args); return { ok: true, text: JSON.stringify(task) }; }, confirmSave: async draft => { confirmed.push(draft); return true; } });
  const caseId = randomUUID(), generated = await h.service.call('generateTask', { caseId, goal: 'fixture' });
  const editedDraft = { name: 'Edited task', description: 'Manual parameters', steps: [{ type: 'tap', label: 'Manual tap', x: 24, y: 86 }, { type: 'delay', label: 'Wait', durationMs: 300 }] };
  const result = await h.service.call('saveTask', { caseId, draftId: generated.draft.id, editedDraft });
  assert.equal(result.ok, true); assert.equal(h.calls.length, 1);
  assert.deepEqual(h.saved, [editedDraft]); assert.deepEqual(confirmed[0].steps, editedDraft.steps);
  assert.equal(confirmed[0].name, editedDraft.name);
});

test('forged task edits cannot promote authority or save and leave the original draft retryable', async () => {
  let confirmations = 0;
  const h = harness({ client: async () => ({ ok: true, text: JSON.stringify(task) }), confirmSave: async () => { confirmations++; return true; } });
  const caseId = randomUUID(), generated = await h.service.call('generateTask', { caseId, goal: 'fixture' });
  for (const editedDraft of [{ ...task, id: 'overwrite' }, { ...task, targetPlatform: 'harmony' },
    { ...task, steps: [{ type: 'shell', label: 'No', command: 'never' }] },
    { ...task, steps: [{ type: 'tap', label: 'Forged', targetId: 'T1' }] },
    { ...task, steps: [{ type: 'tap', label: 'Invalid', x: '2', y: 1 }] }]) {
    const answer = await h.service.call('saveTask', { caseId, draftId: generated.draft.id, editedDraft });
    assert.equal(answer.ok, false); assert.equal(h.saved.length, 0); assert.equal(confirmations, 0);
  }
  assert.equal((await h.service.call('saveTask', { caseId, draftId: generated.draft.id, editedDraft: task })).ok, true);
});

test('basket collection reuses frozen sources only and changed revisions revoke old analysis previews', async () => {
  let revision = 4, sourceReads = 0;
  const h = harness({ evidence: { list: () => [], collect: async () => { sourceReads++; throw new Error('must not recollect'); } },
    resolveBasket: async requested => {
      if (requested !== revision) throw Object.assign(new Error('changed'), { code: 'AI_BASKET_CHANGED', safe: true });
      return { revision, entries: [{ id: 'E1', text: 'Frozen fixture', targetKey: null }] };
    } });
  const caseId = randomUUID();
  const collected = await h.service.call('collect', { caseId, mode: 'analysis', question: 'fixture', basketRevision: revision });
  assert.equal(collected.ok, true); assert.equal(sourceReads, 0); assert.equal(h.calls.length, 0);
  revision++;
  const stale = await h.service.call('analyze', { caseId, previewId: collected.preview.id, consent: true });
  assert.equal(stale.code, 'AI_BASKET_CHANGED'); assert.equal(h.calls.length, 0);
});

test('follow-up includes each frozen basket snapshot once rather than duplicating report evidence', async () => {
  const entries = [{ id: 'E1', text: 'Frozen fixture', targetKey: null }];
  const h = harness({ resolveBasket: async revision => ({ revision, entries }) });
  const caseId = randomUUID(), first = await h.service.call('collect', { caseId, mode: 'analysis', question: 'fixture', basketRevision: 1 });
  const analyzed = await h.service.call('analyze', { caseId, previewId: first.preview.id, consent: true });
  assert.equal(analyzed.ok, true);
  const followup = await h.service.call('collect', { caseId, mode: 'analysis', question: 'follow-up', basketRevision: 1, contextRef: { caseId, turnId: analyzed.turn.id } });
  assert.equal(followup.ok, true); assert.equal(followup.preview.entries.length, 1); assert.equal(h.calls.length, 1);
});

test('closing a case while save confirmation is open prevents a late write', async () => {
  let confirm;
  const h = harness({ client: async () => ({ ok: true, text: JSON.stringify(task) }), confirmSave: () => new Promise(resolve => { confirm = resolve; }) });
  const caseId = randomUUID(); const generated = await h.service.call('generateTask', { caseId, goal: 'fixture' });
  const pending = h.service.call('saveTask', { caseId, draftId: generated.draft.id });
  await new Promise(resolve => setImmediate(resolve));
  await h.service.call('close', { caseId }); confirm(true);
  assert.equal((await pending).cancelled, true); assert.equal(h.saved.length, 0);
});

test('unsafe model output and invented references are rejected without auto retry', async () => {
  let calls = 0;
  const h = harness({ client: async () => { calls++; return { ok: true, text: JSON.stringify({ ...analysis, findings: [{ ...analysis.findings[0], evidenceIds: ['E99'] }] }) }; } });
  const caseId = randomUUID(); const p = await collect(h, caseId);
  assert.equal((await h.service.call('analyze', { caseId, previewId: p.preview.id, consent: true })).code, 'invalid_evidence');
  assert.equal(calls, 1);
});

test('only the current main frame can access typed operations; navigation disposes in-flight cases', async () => {
  const handlers = new Map(); const sender = new EventEmitter(); sender.mainFrame = {};
  let disposed = 0, invoked = 0;
  registerHandlers({ handle: (name, fn) => handlers.set(name, fn) }, {
    getOwner: () => ({ isDestroyed: () => false, webContents: sender }),
    factory: () => ({ call: async () => { invoked++; return { ok: true }; }, dispose: () => { disposed++; } }),
  });
  const call = handlers.get('ai-workspace:sources');
  assert.equal((await call({ sender, senderFrame: {} })).code, 'AI_OWNER');
  assert.equal(invoked, 0);
  assert.equal((await call({ sender, senderFrame: sender.mainFrame })).ok, true);
  sender.emit('did-start-navigation', {}, 'fixture', false, true);
  assert.equal(disposed, 1);
  for (let i = 0; i < 15; i++) {
    await call({ sender, senderFrame: sender.mainFrame });
    sender.emit('did-start-navigation', {}, 'fixture', false, true);
  }
  assert.equal(sender.listenerCount('did-start-navigation'), 1);
  assert.equal(sender.listenerCount('destroyed'), 1);
  cleanup();
});
