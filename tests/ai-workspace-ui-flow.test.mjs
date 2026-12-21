import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import * as stateHelpers from '../src/components/AiWorkspaceState.js';
import * as flowHelpers from '../src/components/AiWorkspaceFlow.js';
import * as editingHelpers from '../src/components/AiWorkspaceTaskEditing.js';
import * as budgetHelpers from '../src/shared/aiMaterialBudget.js';

function harness(overrides = {}, { storage } = {}) {
  const slots = []; let cursor = 0;
  let handoffCallback;
  let budgetSubscriber, budgetEffectRan = false;
  let draftDependencies, draftEffect;
  const calls = []; const clipboard = []; const opened = [];
  const preview = { id: 'synthetic-preview', question: 'synthetic question', entries: [{ id: 'E1', text: '[L1] synthetic', numbered: true }], expiresAt: new Date(Date.now() + 60000).toISOString() };
  const result = { summary: 'synthetic finding', findings: [{ title: 'fixture', detail: 'fixture detail', evidenceIds: ['E1'], citations: [{ evidenceId: 'E1', startLine: 1, endLine: 1 }] }], hypotheses: [], nextSteps: [], limitations: [] };
  const turn = { id: 'synthetic-turn', kind: 'analysis', createdAt: new Date().toISOString(), preview, result, usage: null };
  const handlers = {
    aiWorkspaceSources: async () => ({ ok: true, entitled: true, sources: [], checks: [] }),
    aiWorkspaceHistoryList: async () => ({ ok: true, items: [{ id: 'saved-report', name: 'saved', createdAt: turn.createdAt }] }),
    aiWorkspaceCollect: async () => ({ ok: true, preview }),
    aiWorkspaceAnalyze: async () => ({ ok: true, turn, result, usage: null }),
    aiWorkspaceGenerateTask: async () => ({ ok: true, draft: { id: 'draft', name: 'test', expiresAt: preview.expiresAt, steps: [{ type: 'screenshot', label: 'capture' }] } }),
    aiWorkspaceSaveTask: async () => ({ ok: true, script: { id: 'saved-task' } }),
    aiWorkspaceHistoryLoad: async () => ({ ok: true, report: { ...turn, id: 'saved-report', turnId: turn.id, name: 'saved' } }),
    aiWorkspaceComparisonPreview: async () => ({ ok: true, preview: { ...preview, id: 'compare-preview', comparison: { beforeIds: ['E1'], afterIds: ['E2'], comparable: false, warnings: [] } } }),
    aiWorkspaceCancel: async () => ({ ok: true, cancelled: true }),
    aiWorkspaceReportText: async () => ({ ok: true, text: '# synthetic report' }),
    aiWorkspaceHistoryExport: async () => ({ ok: true, cancelled: true }),
    aiWorkspaceHistorySave: async () => ({ ok: true, item: { id: 'saved-report' } }),
    ...overrides,
  };
  const electronAPI = Object.fromEntries(Object.entries(handlers).map(([name, fn]) => [name, async args => { calls.push({ name, args }); return fn(args); }]));
  electronAPI.onAiWorkspaceMaterialBudget = callback => { budgetSubscriber = callback; return () => { budgetSubscriber = null; }; };
  const source = fs.readFileSync(new URL('../src/components/AiWorkspaceController.js', import.meta.url), 'utf8')
    .replace(/^import .+;\n/gm, '').replace('export default function useAiWorkspace', 'function useAiWorkspace')
    // Capture the actual private callback without altering its implementation.
    .replace('  return { mode, setMode, cases,', '  captureHandoff(acceptHandoff);\n  return { mode, setMode, cases,');
  const controller = vm.runInNewContext(`${source}\nuseAiWorkspace`, {
    ...stateHelpers, ...flowHelpers, ...editingHelpers, ...budgetHelpers, crypto: { randomUUID }, window: { electronAPI, localStorage: storage }, navigator: { clipboard: { writeText: async text => clipboard.push(text) } },
    tr: text => text, useLocale: () => 'zh-CN', useCallback: fn => fn,
    useEffect(effect, dependencies) {
      if (!budgetEffectRan && effect.toString().includes('onAiWorkspaceMaterialBudget')) { budgetEffectRan = true; effect(); }
      if (storage && effect.toString().includes('saveAiSelectionDraft') && (!draftDependencies || dependencies.some((value, i) => value !== draftDependencies[i]))) {
        draftDependencies = dependencies; draftEffect = effect;
      }
    },
    captureHandoff: callback => { handoffCallback = callback; },
    useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
    useRef(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
  });
  const render = (props = {}) => {
    cursor = 0;
    const ui = controller({ active: true, activeDeviceId: '', showToast() {}, onOpenTasks: id => opened.push(id), ...props });
    const effect = draftEffect; draftEffect = null; effect?.();
    return ui;
  };
  const complete = async () => { let ui = render(); ui.setMode('analysis'); ui = render(); ui.edit({ question: 'synthetic question', text: 'fixture' }); await render().collect(); await render().analyze(); return render(); };
  return { render, complete, calls, clipboard, opened, preview, turn, emitBudget: value => budgetSubscriber?.(value), get acceptHandoff() { return handoffCallback; } };
}

test('material-budget events are numeric-only and cannot overwrite another preview, mode or cancelled generation', async () => {
  let finish;
  const h = harness({ aiWorkspaceCollect: async () => ({ ok: true, preview: h.preview, materialBudget: { localBytes: 1000, limitBytes: 20971520, complete: true } }),
    aiWorkspaceAnalyze: () => new Promise(resolve => { finish = resolve; }) });
  let ui = h.render(); ui.setMode('analysis'); h.render().edit({ question: 'Question', text: 'Text' }); await h.render().collect();
  assert.equal(h.render().materialBudget.local.localBytes, 1000);
  const pending = h.render().analyze(); ui = h.render();
  const plan = { caseId: ui.current.caseId, previewId: ui.current.preview.id, sourceBytes: 800, requestCount: 33, initialBatchCount: 3, needsSummary: true, estimated: true };
  h.emitBudget({ ...plan, previewId: 'other' }); assert.equal(h.render().materialBudget.plan, undefined);
  h.emitBudget({ ...plan, body: 'private' }); assert.equal(h.render().materialBudget.plan, undefined);
  h.emitBudget(plan); assert.equal(h.render().materialBudget.plan.requestCount, 33);
  h.render().setMode('diagnose'); h.emitBudget({ ...plan, requestCount: 32, initialBatchCount: 2 }); h.render().setMode('analysis'); assert.equal(h.render().materialBudget.plan.requestCount, 33);
  await h.render().cancel(); h.emitBudget(plan); assert.equal(h.render().materialBudget, null);
  finish({ ok: false, cancelled: true }); await pending;
});

test('editing stays on the same report, cancel restores its inputs, and only submit can reanalyze', async () => {
  const h = harness({
    aiWorkspaceCollect: async ({ question }) => ({ ok: true, preview: { ...h.preview, question, id: question } }),
    aiWorkspaceAnalyze: async ({ previewId }) => ({ ok: true, result: h.turn.result,
      turn: { ...h.turn, id: previewId, preview: { ...h.preview, id: previewId, question: previewId } } }),
  });
  const original = await h.complete();
  const report = original.current.reportView;
  assert.equal(report.report.preview.question, 'synthetic question');
  original.editReport();
  assert.equal(h.render().current.editBase.reportView, report);
  assert.equal(h.render().current.text, 'fixture');
  h.render().edit({ question: 'discard', text: 'different' });
  assert.equal(h.render().current.reportView, report);
  h.render().cancelEdit();
  assert.equal(h.render().current.question, 'synthetic question');
  assert.equal(h.render().current.text, 'fixture');
  assert.equal(h.calls.length, 2);
  h.render().editReport();
  h.render().edit({ question: 'new question', text: 'new material' });
  await h.render({ membershipActive: true }).collectAndReview();
  assert.deepEqual(h.calls.map(c => c.name), ['aiWorkspaceCollect', 'aiWorkspaceAnalyze', 'aiWorkspaceCollect', 'aiWorkspaceAnalyze']);
  assert.equal(h.calls[2].args.text, 'new material');
  assert.equal(h.calls[3].args.previewId, 'new question');
  const final = h.render().current;
  assert.equal(final.editBase, null);
  assert.equal(final.reportView.report.conversation[0].question, 'synthetic question');
  assert.equal(final.reportView.report.preview.question, 'new question');
});

test('both AI workflows send no default line cap and accept large plan metadata only for their batched preview', async () => {
  for (const mode of ['analysis', 'diagnose']) {
    let finish;
    const batched = { bytes: 42 * 1024 ** 2, parts: 133, lines: 800000 };
    const provenance = { origin: 'workspace-batches', trust: 'server-snapshot', binding: 'a'.repeat(64) };
    const h = harness({
      aiWorkspaceCollect: async () => ({ ok: true, preview: { ...h.preview, entries: [{ ...h.preview.entries[0], provenance }] },
        materialBudget: { localBytes: 1000, limitBytes: 20971520, complete: true, batched } }),
      aiWorkspaceAnalyze: () => new Promise(resolve => { finish = resolve; }),
    });
    h.render().setMode(mode);
    h.render().edit({ question: 'Question', text: 'Text', deviceId: 'device' });
    await h.render().collect();
    assert.equal(Object.hasOwn(h.calls.at(-1).args.selection, 'maxLines'), false);
    const pending = h.render().analyze();
    const plan = { caseId: h.render().current.caseId, previewId: h.preview.id, batched: true, sourceBytes: batched.bytes,
      requestCount: 133, initialBatchCount: 17, estimated: true, needsSummary: true };
    h.emitBudget({ ...plan, previewId: 'stale' });
    assert.equal(h.render().materialBudget.plan, undefined);
    h.emitBudget(plan);
    assert.deepEqual(h.render().materialBudget.local.batched, batched);
    assert.equal(h.render().materialBudget.plan.requestCount, 133);
    await h.render().cancel();
    finish({ cancelled: true }); await pending;
    h.emitBudget(plan); assert.equal(h.render().materialBudget, null);
  }
});

test('a Perfetto handoff selects only that record, keeps other basket items, and tracks its large plan by preview', async () => {
  const provenance = { trust: 'server-snapshot', origin: 'perfetto-batches', binding: 'a'.repeat(64) };
  const perfetto = { bytes: 42 * 1024 ** 2, parts: 133, total: 800000 };
  const record = { id: 'trace', origin: 'perfetto', provenance, perfetto, title: 'Trace', question: 'Investigate' };
  let finish;
  const h = harness({
    aiHandoffList: async () => ({ ok: true, basket: { revision: 1, items: [record, { id: 'logs' }] } }),
    aiWorkspaceCollect: async () => ({ ok: true, preview: { ...h.preview, entries: [{ provenance }] },
      materialBudget: { localBytes: 1000, limitBytes: 20971520, complete: true, perfetto } }),
    aiWorkspaceAnalyze: () => new Promise(resolve => { finish = resolve; }),
  });
  h.render(); await h.acceptHandoff({ ...record, basketItem: true });
  const ui = h.render();
  assert.equal(ui.traceConflict, false);
  assert.deepEqual(ui.traceBudget, perfetto);
  ui.toggleBasketItem('logs');
  assert.equal(h.render().traceConflict, true);
  h.render().toggleBasketItem('logs');
  assert.equal(h.render().traceConflict, false);
  assert.equal(h.render().current.basketItems.length, 2);
  await h.render().collect();
  assert.deepEqual(Array.from(h.calls.at(-1).args.basketItemIds), ['trace']);
  const pending = h.render().analyze();
  const plan = { caseId: ui.current.caseId, previewId: h.preview.id, perfetto: true, sourceBytes: perfetto.bytes,
    requestCount: 133, initialBatchCount: 17, estimated: true, needsSummary: true };
  h.emitBudget(plan);
  assert.equal(h.render().materialBudget.plan.initialBatchCount, 17);
  assert.deepEqual(h.render().materialBudget.local.perfetto, perfetto);
  await h.render().cancel();
  finish({ ok: false, cancelled: true }); await pending;
  h.emitBudget(plan);
  assert.equal(h.render().materialBudget, null);
});

test('follow-up and task buttons transfer context without collecting, inferring, or executing', async () => {
  const h = harness(); let ui = await h.complete(); const count = h.calls.length;
  ui.useContext('followup'); ui = h.render();
  assert.equal(h.calls.length, count); assert.equal(ui.mode, 'analysis'); assert.equal(ui.current.preview, null);
  assert.equal(ui.current.contextRef.turnId, h.turn.id); assert.equal(ui.current.question, '');
  ui.edit({ question: 'followup question' }); await h.render().collect();
  assert.equal(h.calls.at(-1).name, 'aiWorkspaceCollect'); assert.equal(h.calls.at(-1).args.contextRef.turnId, h.turn.id);
  assert.equal(Object.hasOwn(h.calls.at(-1).args, 'selection'), false);
  assert.equal(h.calls.filter(call => call.name === 'aiWorkspaceAnalyze').length, 1);
  ui = h.render(); ui.selectTurn(h.turn.id); h.render().useContext('task', 0); ui = h.render();
  const before = h.calls.length; assert.equal(ui.mode, 'task'); assert.equal(ui.current.findingIndex, 0);
  ui.edit({ question: 'regression goal', requirements: { application: 'fixture.app', target: 'known text', preconditions: '', expectedResult: 'visible' } });
  assert.equal(h.calls.length, before); await h.render().generate();
  assert.equal(h.calls.at(-1).args.contextRef.turnId, h.turn.id); assert.equal(h.calls.at(-1).args.requirements.application, 'fixture.app');
  assert.deepEqual(h.opened, []); await h.render().save(); assert.deepEqual(h.opened, []);
  assert.equal(flowHelpers.workspacePhase(h.render().current), 'result', 'Saved-task success remains result-first without reopening the preparation form');
  assert.equal(h.render().current.savedTask.id, 'saved-task'); h.render().openSavedTask(); assert.deepEqual(h.opened, ['saved-task']);
});

test('chat follow-ups use only the last validated report, never re-read the device or carry stale material', async () => {
  let serial = 0, preview;
  const h = harness({
    aiWorkspaceCollect: async args => {
      preview = { ...h.preview, id: 'p' + ++serial, question: args.question };
      return { ok: true, preview };
    },
    aiWorkspaceAnalyze: async () => ({ ok: true, turn: { ...h.turn, id: 't' + serial, preview }, result: h.turn.result }),
  });
  await h.complete();
  const render = () => h.render({ membershipActive: true });
  const first = render().current.reportView;
  for (let i = 2; i <= 9; i++) {
    const ui = render();
    await ui.followUp(' next ' + i, ui.current.reportView);
    const request = h.calls.at(-2).args;
    assert.equal(request.contextRef.turnId, 't' + (i - 1));
    assert.equal(request.question, 'next ' + i);
    assert.equal(request.deviceId + request.text, '');
    assert.equal(request.sourceIds.length + request.checks.length, 0);
    assert.equal(h.calls.at(-1).args.previewId, 'p' + i);
  }
  const view = render().current.reportView;
  assert.equal(view.report.conversation.length, 8);
  assert.equal(view.report.conversation[0].question, 'synthetic question');
  assert.equal(view.report.conversation[0].result.findings[0].detail, 'fixture detail');
  assert.equal(view.report.conversation.at(-1).question, 'next 8');
  assert.doesNotMatch(JSON.stringify(view.report.conversation), /entries|consent|Frozen evidence/);
  const before = h.calls.length;
  await render().followUp('stale', first);
  await render().followUp('   ', view);
  assert.equal(h.calls.length, before);
});

test('a declined follow-up does not remove the last validated answer or append a turn', async () => {
  const h = harness({ aiWorkspaceAnalyze: async () => ({ cancelled: true }) });
  await h.render().loadHistory('saved-report');
  const ui = h.render({ membershipActive: true });
  await ui.followUp('check this', ui.current.reportView);
  assert.equal(h.calls.at(-1).name, 'aiWorkspaceAnalyze');
  assert.equal(h.render().current.reportView, ui.current.reportView);
  assert.equal(h.render().current.turns.length, 0);
});

test('only an explicit follow-up filter change reselects prior frozen evidence', async () => {
  const h = harness(); let ui = await h.complete(); ui.useContext('followup'); ui = h.render();
  ui.edit({ question: 'focus on errors', selection: { ...ui.current.selection, keywords: 'error,timeout', contextLines: 2 } });
  await h.render().collect();
  assert.equal(h.calls.at(-1).args.selection.keywords, 'error,timeout');
  assert.equal(h.calls.at(-1).args.selection.contextLines, 2);
});

test('history opens read-only without restoring a preview token or calling AI', async () => {
  const h = harness(); await h.render().loadHistory('saved-report'); const ui = h.render();
  assert.equal(ui.current.preview, null); assert.equal(ui.current.reportView.reportRef.historyId, 'saved-report');
  assert.deepEqual(h.calls.map(call => call.name), ['aiWorkspaceHistoryLoad']);
  await ui.exportReport(true); assert.deepEqual(h.clipboard, ['# synthetic report']);
  assert.equal(h.calls.at(-1).args.reportRef.historyId, 'saved-report');
});

test('comparison freezes a new preview without automatically analyzing it', async () => {
  const h = harness(); let ui = await h.complete(); ui.setBaseline('history:saved-report'); await h.render().compare(); ui = h.render();
  assert.equal(ui.current.preview.id, 'compare-preview'); assert.equal(ui.current.reportView, null);
  assert.equal(h.calls.at(-1).name, 'aiWorkspaceComparisonPreview'); assert.equal(h.calls.at(-1).args.beforeRef.historyId, 'saved-report');
  assert.equal(h.calls.at(-1).args.afterRef.turnId, h.turn.id);
  assert.equal(h.calls.filter(call => call.name === 'aiWorkspaceAnalyze').length, 1);
});

test('cancelled analysis cannot append a late completed turn', async () => {
  let finish;
  const h = harness({ aiWorkspaceAnalyze: () => new Promise(resolve => { finish = resolve; }) });
  let ui = h.render(); ui.setMode('analysis'); ui = h.render(); ui.edit({ question: 'fixture', text: 'fixture' });
  await h.render().collect(); const pending = h.render().analyze(); await h.render().cancel();
  finish({ ok: true, turn: h.turn, result: h.turn.result }); await pending;
  assert.equal(h.render().current.turns.length, 0); assert.equal(h.render().current.busy, '');
});

test('late history load cannot overwrite a newly edited case', async () => {
  let finish;
  const h = harness({ aiWorkspaceHistoryLoad: () => new Promise(resolve => { finish = resolve; }) });
  const pending = h.render().loadHistory('saved-report'); h.render().edit({ question: 'new input' });
  finish({ ok: true, report: h.turn }); await pending;
  assert.equal(h.render().current.question, 'new input'); assert.equal(h.render().current.reportView, null);
});

test('verification click prepares the original question and device without collecting or sending', async () => {
  const h = harness({ aiWorkspaceSources: async () => ({ ok: true, entitled: true, sources: [], checks: [{ id: 'device_info' }, { id: 'logcat_snapshot' }] }) });
  h.preview.deviceId = 'fixture-A'; h.turn.result.verificationChecks = [{ title: 'Check device', checkIds: ['device_info'], expectedObservation: 'Compare identity.' }];
  let ui = await h.complete(); await ui.refresh(); ui = h.render(); const before = h.calls.length;
  ui.prepareVerification(0); ui = h.render();
  assert.equal(h.calls.length, before); assert.equal(ui.mode, 'diagnose'); assert.equal(ui.current.deviceId, 'fixture-A');
  assert.equal(ui.current.question, h.preview.question); assert.deepEqual(Array.from(ui.current.checks), ['device_info']);
  assert.equal(ui.current.contextRef.turnId, h.turn.id); assert.equal(ui.current.preview, null);
  await ui.collect(); assert.equal(h.calls.at(-1).name, 'aiWorkspaceCollect'); assert.equal(h.calls.at(-1).args.deviceId, 'fixture-A');
  assert.equal(h.calls.at(-1).args.contextRef.turnId, h.turn.id); assert.equal(h.calls.filter(call => call.name === 'aiWorkspaceAnalyze').length, 1);
});

test('external report requests queue while collecting and require explicit opening afterwards', async () => {
  let release;
  const h = harness({ aiWorkspaceCollect: () => new Promise(resolve => { release = resolve; }) });
  h.render().setMode('diagnose');
  let ui = h.render(); ui.edit({ question: 'Preserve this draft' }); const collecting = h.render().collect();
  const request = { requestId: 'request', historyId: '11111111-1111-4111-8111-111111111111' };
  await h.render().openRequestedReport(request); assert.equal(h.calls.filter(call => call.name === 'aiWorkspaceHistoryLoad').length, 0);
  assert.equal(h.render().pendingReport.requestId, 'request');
  release({ ok: true, preview: h.preview }); await collecting;
  assert.equal(h.calls.filter(call => call.name === 'aiWorkspaceHistoryLoad').length, 0);
  await h.render().acceptPendingReport(); ui = h.render();
  assert.equal(ui.mode, 'analysis'); assert.equal(ui.current.reportView.reportRef.historyId, request.historyId);
  assert.equal(ui.current.preview, null); assert.equal(ui.cases.diagnose.question, 'Preserve this draft');
  assert.equal(h.calls.filter(call => call.name === 'aiWorkspaceAnalyze').length, 0);
});

test('a late external report load cannot replace newly edited analysis input', async () => {
  let release;
  const h = harness({ aiWorkspaceHistoryLoad: () => new Promise(resolve => { release = resolve; }) });
  h.render().setMode('analysis'); h.render().edit({ question: 'before' });
  const pending = h.render().openRequestedReport({ requestId: 'request', historyId: '11111111-1111-4111-8111-111111111111' });
  h.render().edit({ question: 'after' }); release({ ok: true, report: h.turn }); await pending;
  assert.equal(h.render().current.question, 'after'); assert.equal(h.render().current.reportView, null);
});

test('basket changes preserve unrelated previews and completed reports, but revoke previews that depend on the basket', async () => {
  const item = { id: 'basket-item', title: 'Frozen logs' };
  const h = harness({ aiHandoffList: async () => ({ ok: true, basket: { revision: 1, items: [item] } }),
    aiWorkspaceCollect: async args => ({ ok: true, preview: { ...h.preview, basketRevision: args.basketRevision } }),
    aiHandoffRemove: async () => ({ ok: true, basket: { revision: 2, items: [] } }) });
  await h.complete(); await h.render().refresh();
  let ui = h.render(); assert.equal(ui.current.question, 'synthetic question'); assert.equal(ui.current.basketItems[0].id, item.id);
  assert.equal(ui.current.preview.id, h.preview.id); assert.equal(ui.current.reportView.report.id, h.turn.id);
  ui.toggleBasketItem(item.id);
  await h.render().collect(); assert.equal(h.calls.at(-1).args.basketRevision, 1);
  await h.render().removeBasketItem(item.id); ui = h.render();
  assert.equal(ui.current.basketItems.length, 0); assert.equal(ui.current.question, 'synthetic question'); assert.equal(ui.current.preview, null);
  assert.equal(h.calls.filter(call => call.name === 'aiWorkspaceAnalyze').length, 1);
});

test('busy collection queues basket refresh and leaves the frozen operation untouched until explicit apply', async () => {
  let finish;
  const h = harness({ aiHandoffList: async () => ({ ok: true, basket: { revision: 1, items: [{ id: 'one' }] } }),
    aiWorkspaceCollect: () => new Promise(resolve => { finish = resolve; }) });
  h.render().setMode('analysis'); h.render().edit({ question: 'Keep problem', text: 'fixture' });
  const pending = h.render().collect(); await h.render().refreshBasket();
  assert.equal(h.render().pendingBasket, true); assert.equal(h.render().current.basketRevision, null);
  finish({ ok: true, preview: h.preview }); await pending;
  assert.equal(h.render().current.preview.id, h.preview.id);
  await h.render().refreshBasket(); assert.equal(h.render().current.preview.id, h.preview.id); assert.equal(h.render().current.question, 'Keep problem');
});

test('edited task parameters survive mode changes and failed saves without any new model call', async () => {
  const h = harness({ aiWorkspaceSaveTask: async () => ({ ok: false, error: 'Invalid edited parameter' }) });
  h.render().setMode('task'); h.render().edit({ question: 'Fixture goal' }); await h.render().generate();
  const edited = { name: 'Edited name', description: 'Manual values', steps: [{ type: 'delay', label: 'Manual wait', durationMs: 300 }] };
  h.render().editDraft(edited); h.render().setMode('analysis'); h.render().setMode('task');
  assert.equal(h.render().current.draftEdits.name, edited.name);
  await h.render().save(h.render().current.draftEdits);
  assert.equal(h.render().current.error, 'Invalid edited parameter'); assert.equal(h.render().current.draftEdits.name, edited.name);
  assert.equal(h.calls.at(-1).args.editedDraft.name, edited.name); assert.equal(h.calls.filter(call => call.name === 'aiWorkspaceGenerateTask').length, 1);
});

test('out-of-order basket lists cannot replace a newer revision or resurrect removed metadata', async () => {
  const pending = [];
  const h = harness({ aiHandoffList: () => new Promise(resolve => pending.push(resolve)) });
  h.render().setMode('analysis'); h.render().edit({ question: 'Keep current problem' });
  const first = h.render().refreshBasket(), second = h.render().refreshBasket();
  pending[1]({ ok: true, basket: { revision: 2, items: [{ id: 'new-item' }] } }); await second;
  pending[0]({ ok: true, basket: { revision: 1, items: [{ id: 'removed-old-item' }] } }); await first;
  const current = h.render().current;
  assert.equal(current.basketRevision, 2); assert.equal(current.basketItems[0].id, 'new-item'); assert.equal(current.question, 'Keep current problem');
});

for (const operation of ['remove', 'clear']) test(`a late list crossing ${operation} cannot restore cleared basket metadata`, async () => {
  let finishList;
  const h = harness({ aiHandoffList: () => new Promise(resolve => { finishList = resolve; }),
    aiHandoffRemove: async () => ({ ok: true, basket: { revision: 3, items: [] } }),
    aiHandoffClear: async () => ({ ok: true, basket: { revision: 3, items: [] } }) });
  h.render().setMode('analysis'); h.render().edit({ question: 'Original problem' });
  const pending = h.render().refreshBasket();
  await (operation === 'remove' ? h.render().removeBasketItem('old') : h.render().clearBasket());
  finishList({ ok: true, basket: { revision: 2, items: [{ id: 'removed' }] } }); await pending;
  assert.equal(h.render().current.basketRevision, 3); assert.equal(h.render().current.basketItems.length, 0);
  assert.equal(h.render().current.question, 'Original problem');
});

test('new analysis clears the draft and selection without removing anything from the evidence basket', async () => {
  const h = harness({ aiHandoffList: async () => ({ ok: true, basket: { revision: 3, items: [{ id: 'saved' }] } }) });
  await h.render().refreshBasket();
  h.render().toggleBasketItem('saved'); h.render().edit({ question: 'Original problem' });
  const calls = h.calls.length; h.render().reset();
  const { current } = h.render();
  assert.equal(h.calls.length, calls); assert.equal(current.question, '');
  assert.deepEqual(Array.from(current.basketItemIds), []); assert.equal(current.basketItems[0].id, 'saved');
});

test('a later lower-revision list and stale errors cannot downgrade or overwrite the current basket', async () => {
  const pending = [];
  const h = harness({ aiHandoffList: () => new Promise(resolve => pending.push(resolve)) });
  h.render().setMode('analysis');
  const old = h.render().refreshBasket(), current = h.render().refreshBasket();
  pending[1]({ ok: true, basket: { revision: 7, items: [{ id: 'current' }] } }); await current;
  pending[0]({ ok: false, error: 'Old list error' }); await old;
  assert.equal(h.render().sourceError, '');
  const stale = h.render().refreshBasket(); pending[2]({ ok: true, basket: { revision: 6, items: [{ id: 'old' }] } }); await stale;
  assert.equal(h.render().current.basketRevision, 7); assert.equal(h.render().current.basketItems[0].id, 'current');
});

test('older handoff completion cannot replace the question or mode chosen by a newer handoff', async () => {
  const pending = [];
  const h = harness({ aiHandoffList: () => new Promise(resolve => pending.push(resolve)) });
  h.render();
  const first = h.acceptHandoff({ id: 'first', basketItem: true, question: 'First problem' });
  h.render(); const second = h.acceptHandoff({ id: 'second', basketItem: true, question: 'Second problem' });
  pending[1]({ ok: true, basket: { revision: 2, items: [{ id: 'first' }, { id: 'second' }] } }); await second;
  pending[0]({ ok: true, basket: { revision: 1, items: [{ id: 'first' }] } }); await first;
  assert.equal(h.render().mode, 'analysis'); assert.equal(h.render().current.question, 'Second problem');
  assert.equal(h.render().current.basketRevision, 2); assert.equal(h.render().pendingHandoff, null);
});

test('clearing the basket while a handoff loads prevents late question or material restoration', async () => {
  let finish;
  const h = harness({ aiHandoffList: () => new Promise(resolve => { finish = resolve; }),
    aiHandoffClear: async () => ({ ok: true, basket: { revision: 3, items: [] } }) });
  h.render().setMode('analysis'); h.render();
  const handoff = h.acceptHandoff({ id: 'removed', basketItem: true, question: 'Removed material question' });
  await h.render().clearBasket(); finish({ ok: true, basket: { revision: 2, items: [{ id: 'removed' }] } }); await handoff;
  assert.equal(h.render().current.question, ''); assert.equal(h.render().current.basketRevision, 3);
  assert.equal(h.render().current.basketItems.length, 0); assert.equal(h.render().pendingHandoff, null);
});

test('handoff queues a different item over an edited draft and sends only the explicitly selected frozen material', async () => {
  const items = [{ id: 'prior-item' }, { id: 'new-item' }];
  const h = harness({ aiHandoffList: async () => ({ ok: true, basket: { revision: 2, items } }) });
  h.render().edit({ question: 'Keep draft', text: 'draft text' }); h.render();
  await h.acceptHandoff({ id: 'new-item', basketItem: true, question: 'Read new item' });
  assert.equal(h.render().current.question, 'Keep draft'); assert.equal(h.render().pendingHandoff.id, 'new-item'); assert.equal(h.calls.length, 0);
  await h.render().acceptPendingHandoff();
  assert.equal(h.render().current.question, 'Read new item'); assert.equal(h.render().current.text, '');
  assert.deepEqual(Array.from(h.render().current.basketItemIds), ['new-item']);
  assert.equal(h.render().current.basketItems.length, 2);
  await h.render().collect();
  assert.deepEqual(Array.from(h.calls.at(-1).args.basketItemIds), ['new-item']);
  assert.equal(Object.hasOwn(h.calls.at(-1).args, 'handoffId'), false);
});

for (const deviceId of ['', 'adb-fixture']) test(`legacy RS232 handoff saves selection and retains the evidence with ${deviceId || 'no selected device'}`, async () => {
  const stored = new Map();
  const storage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
  const cases = Object.fromEntries(stateHelpers.AI_WORKSPACE_MODES.map(mode => [mode, stateHelpers.createWorkspaceCase(mode,
    mode === 'diagnose' ? 'diagnose-fixture' : mode === 'analysis' ? deviceId : '', `original-${mode}`)]));
  flowHelpers.saveAiSelectionDraft(flowHelpers.aiSelectionDraft('diagnose', cases), storage);
  const item = { id: 'legacy-run', origin: 'task-run', deviceId: 'RS232 COM4', title: 'RS232 stress result' };
  const h = harness({ aiHandoffList: async () => ({ ok: true, basket: { revision: 1, items: [item] } }) }, { storage });
  assert.equal(h.render().draftNotice, true);
  const question = 'Read the recorded failure';
  await h.acceptHandoff({ ...item, basketItem: true, question });
  h.render(); const ui = h.render();
  assert.equal(ui.draftPersistenceError, '');
  assert.equal(ui.current.deviceId, deviceId);
  assert.equal(ui.current.question, question);
  assert.deepEqual(Array.from(ui.current.basketItemIds), [item.id]);
  assert.equal(ui.current.basketItems[0].title, item.title);
  const saved = flowHelpers.readAiSelectionDraft(storage);
  assert.equal(saved.mode, 'analysis');
  assert.equal(saved.cases.analysis.deviceId, deviceId);
  assert.equal(saved.cases.diagnose.deviceId, 'diagnose-fixture');
  assert.equal(JSON.stringify(saved).includes(question), false);
  assert.deepEqual(h.calls.map(call => call.name), ['aiHandoffList']);
});

test('invalid AI output can reopen final review on a new preview without reading live sources again', async () => {
  let first = true;
  const h = harness({ aiWorkspaceRefreshPreview: async () => ({ ok: true, preview: { ...h.preview, id: 'renewed' } }),
    aiWorkspaceAnalyze: async () => first ? (first = false, { ok: false, code: 'invalid_output', error: 'Invalid model reply' }) : { ok: true, cancelled: true } });
  await h.render().refresh(); h.render().edit({ question: 'Keep question', sourceIds: ['live'] });
  await h.render().collectAndReview();
  assert.equal(h.render().current.errorCode, 'invalid_output');
  const count = h.calls.length;
  await h.render().retryOriginal();
  assert.deepEqual(h.calls.slice(count).map(call => call.name), ['aiWorkspaceRefreshPreview', 'aiWorkspaceAnalyze']);
  assert.deepEqual(Object.keys(h.calls[count].args).sort(), ['caseId', 'previewId']);
  assert.equal(h.calls.at(-1).args.previewId, 'renewed');
  assert.equal(h.render().current.question, 'Keep question'); assert.equal(h.render().current.turns.length, 0);
});

test('recovery outside the preview window can reselect the same stored basket items but never recollect live evidence', async () => {
  const h = harness({ aiHandoffList: async () => ({ ok: true, basket: { revision: 2, items: [{ id: 'keep' }, { id: 'omit' }] } }),
    aiWorkspaceRefreshPreview: async () => ({ ok: false, code: 'AI_MATERIAL_UNAVAILABLE', error: 'Missing preview' }),
    aiWorkspaceAnalyze: async () => ({ ok: true, cancelled: true }) });
  await h.render().refresh(); h.render().toggleBasketItem('keep'); h.render().edit({ question: 'Original' });
  await h.render().collect(); const request = h.calls.at(-1).args;
  await h.render().retryOriginal();
  assert.deepEqual(h.calls.at(-2).args, request); assert.deepEqual(Array.from(request.basketItemIds), ['keep']);
  h.render().edit({ sourceIds: ['live'] }); await h.render().collect(); const count = h.calls.length;
  await h.render().retryOriginal();
  assert.deepEqual(h.calls.slice(count).map(call => call.name), ['aiWorkspaceRefreshPreview']);
  assert.equal(h.render().current.errorCode, 'AI_MATERIAL_UNAVAILABLE'); assert.equal(h.render().current.preview.id, h.preview.id);
});

test('superseded source or locale refresh cannot start a later stale basket request', async () => {
  const sources = [];
  const h = harness({ aiWorkspaceSources: () => new Promise(resolve => sources.push(resolve)),
    aiHandoffList: async () => ({ ok: true, basket: { revision: 2, items: [{ id: 'current' }] } }) });
  const first = h.render().refresh(), second = h.render().refresh();
  sources[1]({ ok: true, sources: [], checks: [], entitled: true }); await second;
  sources[0]({ ok: true, sources: [], checks: [], entitled: true }); await first;
  assert.equal(h.calls.filter(call => call.name === 'aiHandoffList').length, 1); assert.equal(h.render().cases.analysis.basketRevision, 2);
});

test('a validated read-only check can supplement the same conversation, without fallback to other checks or offline targets', async () => {
  const devices = [{id:'demo-unit',status:'device'}];
  const h = harness({aiWorkspaceSources:async()=>({ok:true,entitled:true,sources:[],checks:[{id:'device_info'},{id:'logcat_snapshot',available:false}]})});
  h.preview.deviceId='demo-unit';
  h.preview.targetFingerprint='qa';
  h.turn.result.verificationChecks=[
    {title:'Check device',checkIds:['device_info'],expectedObservation:'Model'},
    {title:'No collection',checkIds:['bad'],expectedObservation:'None'},
    {title:'Unavailable',checkIds:['logcat_snapshot'],expectedObservation:'None'},
  ];
  await h.render({devices}).refresh();
  await h.complete();
  const before=h.calls.length;
  assert.equal(h.render().verificationTarget(0),null);
  assert.equal(h.render({devices}).verificationTarget(1),null);
  assert.equal(h.render({devices}).verificationTarget(2),null);
  await h.render({devices}).supplement(1);
  assert.equal(h.calls.length,before);
  await h.render({devices}).supplement(0);
  const [collect,analyze]=h.calls.slice(before);
  assert.equal(collect.name,'aiWorkspaceCollect');
  assert.equal(collect.args.contextRef.turnId,h.turn.id);
  assert.equal(collect.args.deviceId,'demo-unit');
  assert.deepEqual([...collect.args.checks],['device_info']);
  assert.equal(analyze.name,'aiWorkspaceAnalyze');
});

test('reopening a checkpoint uses its original strategy, not the currently selected scope', async () => {
  const h = harness({aiWorkspaceResumeLoad:async()=>({ok:true,strategy:'focus',preview:h.preview})});
  await h.render().refresh();
  h.render().setMode('analysis');
  h.render().setStrategy('quick');
  const before=h.calls.length;
  await h.render().resumeAnalysis('saved');
  assert.deepEqual(h.calls.slice(before).map(item=>item.name),['aiWorkspaceResumeLoad','aiWorkspaceAnalyze']);
  assert.equal(h.calls.at(-1).args.strategy,'focus');
});

test('comparison from the composer prepares both inputs and opens the same final outbound review',async()=>{
  const h=harness();
  await h.render().refresh();
  await h.complete();
  h.render().setBaseline('history:saved-report');
  h.render().setStrategy('comparison');
  const before=h.calls.length;
  await h.render().compareAndReview('What changed?');
  const calls=h.calls.slice(before);
  assert.deepEqual(calls.map(item=>item.name),['aiWorkspaceComparisonPreview','aiWorkspaceAnalyze']);
  assert.equal(calls[0].args.question,'What changed?');
  assert.equal(calls[0].args.beforeRef.historyId,'saved-report');
  assert.equal(calls[0].args.afterRef.turnId,h.turn.id);
  assert.equal(calls[1].args.previewId,'compare-preview');
  assert.equal(calls[1].args.strategy,'full');
});

test('collect-and-review opens the existing final outbound gate only after local collection succeeds', async () => {
  let finishCollection;
  const h = harness({ aiWorkspaceCollect: () => new Promise(resolve => { finishCollection = resolve; }),
    // Production analyze uses the built-in outbound transport; this fixture represents cancelling its final review.
    aiWorkspaceAnalyze: async () => ({ ok: true, cancelled: true }) });
  await h.render().refresh(); h.render().setMode('analysis'); h.render().edit({ question: 'Explicit analysis', text: 'local evidence' });
  const before = h.calls.length, pending = h.render().collectAndReview();
  assert.deepEqual(h.calls.slice(before).map(call => call.name), ['aiWorkspaceCollect']);
  finishCollection({ ok: true, preview: h.preview }); await pending;
  assert.deepEqual(h.calls.slice(before).map(call => call.name), ['aiWorkspaceCollect', 'aiWorkspaceAnalyze']);
  assert.equal(h.calls.at(-1).args.previewId, h.preview.id); assert.equal(h.render().current.turns.length, 0);
  assert.equal(h.render().current.preview.id, h.preview.id); assert.deepEqual(h.opened, []);
});

test('an external app model opens analysis review for a nonmember and refresh removes that permission after restoring built-in AI', async () => {
  let externalModel = { source: 'chatgpt', providerId: 'fixture-account', model: 'fixture-model' };
  const h = harness({ aiWorkspaceSources: async () => ({ ok: true, entitled: false, externalModel, sources: [], checks: [] }),
    aiWorkspaceAnalyze: async () => ({ ok: true, cancelled: true }) });
  const render = () => h.render({ membershipActive: false });
  await render().refresh();
  assert.equal(render().entitled, true);
  assert.equal(render().memberEntitled, false);
  render().setMode('analysis');
  render().edit({ question: 'Explicit analysis', text: 'local evidence' });
  await render().collectAndReview();
  assert.equal(h.calls.filter(call => call.name === 'aiWorkspaceAnalyze').length, 1);
  externalModel = null;
  await render().refresh();
  assert.equal(render().entitled, false);
});

test('changing a task device clears an inherited app before generating, without discarding a separately edited requirement', async () => {
  const h = harness(); await h.render().refresh(); h.render().setMode('task');
  h.render().edit({ deviceId: 'A' });
  h.render().edit({ question: 'Check current app', diagnostic: { packageName: 'com.fixtureA', symptom: '' }, requirements: { ...stateHelpers.workspaceRequirements(), application: 'com.fixtureA' } });
  h.render().edit({ deviceId: 'B' });
  assert.equal(h.render().current.requirements.application, '');
  await h.render().generate();
  const request = h.calls.find(call => call.name === 'aiWorkspaceGenerateTask').args;
  assert.equal(request.deviceId, 'B'); assert.equal(request.requirements.application, '');
  h.render().edit({ diagnostic: { packageName: 'com.fixtureB', symptom: '' }, requirements: { ...stateHelpers.workspaceRequirements(), application: 'User supplied app description' } });
  h.render().edit({ deviceId: 'C' });
  assert.equal(h.render().current.requirements.application, 'User supplied app description');
});

for (const change of ['switch-mode', 'cancel', 'no-entitlement', 'expired']) test(`collect-and-review never starts a final review after ${change}`, async () => {
  let finish;
  const h = harness({ aiWorkspaceCollect: () => new Promise(resolve => { finish = resolve; }),
    aiWorkspaceSources: async () => ({ ok: true, entitled: change !== 'no-entitlement', sources: [], checks: [] }) });
  await h.render().refresh(); h.render().setMode('analysis'); h.render().edit({ question: 'Current problem', text: 'local evidence' });
  const pending = h.render().collectAndReview();
  if (change === 'switch-mode') h.render().setMode('task');
  if (change === 'cancel') {
    await h.render().cancel();
    assert.equal(h.render().current.busy,'cancelling','cannot start another preview until the worker returns');
  }
  finish({ ok: true, preview: { ...h.preview, ...(change === 'expired' ? { expiresAt: new Date(0).toISOString() } : {}) } }); await pending;
  if (change === 'cancel') assert.equal(h.render().current.busy,'');
  assert.equal(h.calls.filter(call => call.name === 'aiWorkspaceAnalyze').length, 0); assert.deepEqual(h.opened, []);
});
