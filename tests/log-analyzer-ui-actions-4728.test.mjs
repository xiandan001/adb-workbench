import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import { advanceLogAiRevision, buildLogClipboardText, freezeLogSessionSnapshot, logDocumentKey, logListPreview } from '../src/shared/logSessionSnapshot.js';
import * as snapshots from '../src/shared/logSessionSnapshot.js';
import * as workspace from '../src/shared/logWorkspace.js';
import * as markers from '../src/shared/logMarkers.js';
import * as stream from '../src/shared/logStream.js';
import * as model from '../src/shared/logWorkbenchModel.js';
import { prepareInlineLogAnalysis } from '../src/shared/logInlineAnalysis.js';
import * as analysisHelpers from '../src/shared/logAnalysisState.js';
import { canUseMembershipFeature } from '../src/shared/membershipEntitlements.js';

test('same-length changed AI text, reasoning or evidence ref is dirty without putting the answer in uiRevision', () => {
  const turn = { header: 'same header', content: 'secret-A', reasoning: 'think-A', evidenceRefs: ['L1'] };
  let version = advanceLogAiRevision(null, [turn]);
  const document = { documentId: 'document', entries: [], markers: [], aiTurns: [turn], filter: {}, buffers: ['main'], timeRange: { kind: 'all' } };
  const first = logDocumentKey({ ...document, aiRevision: version.revision });
  version = advanceLogAiRevision(version, [{ ...turn, reasoningExpanded: true }]); assert.equal(logDocumentKey({ ...document, aiRevision: version.revision }), first);
  version = advanceLogAiRevision(version, [{ ...turn, content: 'secret-B' }]); const second = logDocumentKey({ ...document, aiRevision: version.revision }); assert.notEqual(second, first);
  version = advanceLogAiRevision(version, [{ ...turn, content: 'secret-B', reasoning: 'think-B' }]); assert.notEqual(logDocumentKey({ ...document, aiRevision: version.revision }), second);
  const before = version.revision; version = advanceLogAiRevision(version, [{ ...turn, content: 'secret-B', reasoning: 'think-B', evidenceRefs: ['L2'] }]); assert.ok(version.revision > before);
  assert.equal(first.includes('secret-A'), false); assert.equal(second.includes('secret-B'), false);
  const snapshot = freezeLogSessionSnapshot({ ...document, source: 'file', evidence: [], truncated: false, aiRevision: version.revision }); assert.equal(snapshot.aiRevision, version.revision);
});
test('bounded list previews do not rewrite raw text or split a Unicode surrogate pair', () => {
  const raw = 'x'.repeat(2047) + '😀' + 'z'.repeat(1000000), result = logListPreview(raw);
  assert.ok(result.text.length <= 2049); assert.equal(result.text.includes('\uFFFD'), false); assert.equal(result.truncated, true); assert.ok(raw.endsWith('z'.repeat(100)));
});
test('clipboard builds original raw records in yielding batches and rejects oversize rather than copying a partial log', async () => {
  let yields = 0; const rows = Array.from({ length: 1200 }, (_, id) => ({ id, raw: `raw ${id}\r\n原文` }));
  assert.equal(await buildLogClipboardText(rows, { yieldTask: async () => yields++ }), rows.map(row => row.raw).join('\n')); assert.ok(yields >= 2);
  await assert.rejects(buildLogClipboardText([{ raw: '超'.repeat(100) }], { maxBytes: 200 }), /8 MiB/); assert.equal(rows[0].raw, 'raw 0\r\n原文');
});
test('the actual advanced PID input callback accepts decimal digits and rejects malformed/out-of-range values', () => {
  const source = fs.readFileSync(new URL('../src/components/LogWorkbenchFilters.jsx', import.meta.url), 'utf8'); let handler, parseValue, updateField;
  traverseModule.default(parse(source, { sourceType: 'module', plugins: ['jsx'] }), {
    FunctionDeclaration({ node }) { if (node.id?.name === 'filterValue') parseValue = source.slice(node.start, node.end); },
    VariableDeclarator({ node }) { if (node.id.name === 'update') updateField = source.slice(node.init.start, node.init.end); },
    JSXAttribute(path) {
    if (path.node.name.name !== 'onChange' || path.node.value?.type !== 'JSXExpressionContainer') return;
    const expression = path.node.value.expression, text = source.slice(expression.start, expression.end);
    if (text.includes('update(field, event.target.value)')) handler = text;
  } });
  assert.ok(handler && parseValue && updateField); let filter = { pkg: 'com.existing' };
  const input = new Function('field', 'onFilter', `${parseValue}\nconst update = ${updateField};\nreturn (${handler});`)('pid', update => { filter = update(filter); });
  input({ target: { value: '123' } }); assert.equal(filter.pid, 123); assert.equal(filter.pkg, 'com.existing');
  for (const value of ['', '12x', '-1', '2147483648', '999999999999999999999999']) { input({ target: { value } }); assert.equal(filter.pid, undefined); }
});

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const fixtureRow = (id, raw, deviceId = 'A') => ({ id, raw, message: raw, deviceId, level: 'E', pkg: 'com.fixture', tag: 'A', ts: 1000, receivedAt: 1100, clockBasis: 'source-local' });
function uiHarness(overrides = {}, visibleWindow, { engineError = '', ask = async () => ({ response: 2 }) } = {}) {
  const slots = [], listeners = new Map(), windowListeners = new Map(), calls = [], prompts = [], clipboard = [], profiles = new Map(), effects = [], layouts = [], timers = new Set();
  let cursor = 0, changed = false, rendered, props = { theme: { primary: 'tech', button: { primary: '' } } }, closeProps;
  let state = { source: 'realtime', deviceId: 'A', captureId: 'cap-A', sourceIdentity: 'source-A', canClearBoth: true, sourceLabel: 'Device A', running: false, buffers: ['main'], entries: [fixtureRow('old', 'old raw')], truncated: false };
  let nextId = 0, profileRevision = 0, readerRevision = -1, forTarget;
  const key = (device, source) => JSON.stringify([device, source]);
  const view = (device, source) => profiles.get(key(device, source)) || { sidebarOpen: false, aiPanelHeight: 440, detailWrap: true, colWidths: { ts: 140, pkg: 100, tag: 100 }, filter: {}, buffers: ['main'], hasSavedView: false };
  const updateProfile = (device, source, field, value) => { const previous = view(device, source), next = typeof value === 'function' ? value(previous[field]) : value; if (JSON.stringify(previous[field]) === JSON.stringify(next)) return; profiles.set(key(device, source), { ...previous, [field]: next, hasSavedView: true }); profileRevision++; changed = true; };
  let preferenceDevice = '', preferenceSource = 'realtime';
  const setField = (field, value) => updateProfile(preferenceDevice, preferenceSource, field, value);
  const setTargetField = (device, source, field, value) => updateProfile(device, source, field, value);
  const archive = { enabled: false, maxBytes: 512 * 1048576 };
  const retryPreferences = () => {};
  const emit = (name, payload) => { for (const listener of listeners.get(name) || []) listener(structuredClone(payload)); };
  const handlers = {
    adbListDevices: async () => [{ id: 'A', model: 'A', status: 'device' }, { id: 'B', model: 'B', status: 'device' }],
    logGetState: async () => structuredClone(state), mcpGetInfo: async () => ({ running: false, port: 49321 }), vipGetStatus: async () => ({ activated: true, scope: 'vip' }),
    autoDiagnoseStatus: async () => ({ ok: true, enabled: true }), autoDiagnoseRulesList: async () => ({ ok: true, rules: [] }), logAnalyzerGetContext: async () => null,
    aiClearConversation: async () => ({ ok: true }), aiStopAnalyze: async () => ({ ok: true }), aiGetContextUsage: async () => ({ ok: true, percent: 0 }),
    smartSearchStop: async () => ({ ok: true }),
    logSessionSave: async args => ({ ok: true, session: { id: randomUUID(), name: args.name, entryCount: args.entries.length } }),
    adbStartLog: async args => { state = { ...state, source: 'realtime', sourceLabel: 'Device ' + args.deviceId, captureId: 'cap-' + args.deviceId, sourceIdentity: 'source-' + args.deviceId, deviceId: args.deviceId, running: true, buffers: args.buffers || args.types || [], entries: [] }; emit('onLogReset', { ...state, reason: 'capture-started' }); return { ok: true, captureId: state.captureId, sourceIdentity: state.sourceIdentity, buffers: state.buffers }; },
    adbStopLog: async () => { state = { ...state, running: false }; return { ok: true }; },
    logOpenFile: async () => ({ ok: true, requestId: 'import-1', filePath: 'PRIVATE/fixture.log' }), logCancelImport: async () => ({ ok: true, cancelled: true }),
    logClearBoth: async () => { state = { ...state, sourceIdentity: 'cleared-' + ++nextId, entries: [] }; emit('onLogReset', { ...state, reason: 'cleared' }); return { ok: true, deviceId: state.deviceId, sourceIdentity: state.sourceIdentity }; },
    ...overrides,
  };
  const api = new Proxy({}, { get(_target, name) {
    if (name.startsWith('on')) return callback => { const set = listeners.get(name) || new Set(); set.add(callback); listeners.set(name, set); return () => set.delete(callback); };
    if (!Object.hasOwn(handlers, name)) return undefined;
    return (...args) => { calls.push({ method: name, args: structuredClone(args) }); return handlers[name](...args); };
  } });
  const equal = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const effect = queue => (fn, deps) => { const index = cursor++, slot = slots[index] || (slots[index] = {}); if (deps && equal(slot.deps, deps)) return; slot.deps = deps; queue.push(() => { slot.cleanup?.(); slot.cleanup = fn(); }); };
  const text = fs.readFileSync(new URL('../src/components/LogAnalyzer.jsx', import.meta.url), 'utf8');
  const cut = text.indexOf('  return (\n    <div className='); assert.ok(cut > 0);
  const prefix = text.slice(0, cut).replace(/^import .+;\r?\n/gm, '').replace('export default function LogAnalyzer', 'function LogAnalyzer');
  const statusHook = fs.readFileSync(new URL('../src/shared/useMembershipStatus.js', import.meta.url), 'utf8')
    .replace(/^import .+;\r?\n/gm, '').replace('export default function useMembershipStatus', 'function useMembershipStatus');
  const component = vm.runInNewContext(statusHook + '\n' + prefix + '\nreturn { showVipBlock, returnFromMembership, activateMembership, membershipOrigin, canUseLogAi, onToggleMcp, aiCustomPrompt, setAiCustomPrompt, setSmartSearchQuery, onStart, onStop, stopCaptureAndImport, onOpenFile, cancelImport, onClear, onCopyAll, togglePause, onAiAnalyze, submitFollowup, onAiStop, onAiClear, onSmartSearch, onSmartSearchStop, restoreSession, getSnapshot, sessionSaved, configureDevice, toggleBuffer, applyContext, changeText, changeScene, applyFilterPreset, resetFilters, filterCount, updateTools, tools, setTimeRange, filterTextInput, setFilter, removeField, filter, buffers, scopeBuffers, captureDeviceId, deviceId, entries, filtered, aiTurns, aiHistoryReadOnly, hasUnsaved, documentId, sourceIdentity, importState, source, note, logTheme, locateEvidence, evidence, aiFullscreen, setAiFullscreen, logScrollRef, virtualLogRows, syncLogViewport, colWidths, showDetail, autoScrollRef, locatedEvidence, paused, timeRange, detailEntry, setDetailEntry }; }\nLogAnalyzer', {
    useLogIncidents: () => ({events:[]}), SelectMenu: 'select-menu',
    ...snapshots, ...workspace, ...markers, ...stream, ...model, ...analysisHelpers, prepareInlineLogAnalysis, canUseMembershipFeature,
    crypto: { randomUUID }, window: { electronAPI: api, innerHeight: 900, addEventListener(name, callback) { const set = windowListeners.get(name) || new Set(); set.add(callback); windowListeners.set(name, set); }, removeEventListener(name, callback) { windowListeners.get(name)?.delete(callback); } },
    document: { addEventListener() {}, removeEventListener() {}, body: { style: {} } }, navigator: { clipboard: { writeText: async value => clipboard.push(value) } }, performance,
    setTimeout, clearTimeout, requestAnimationFrame: callback => { const timer = setTimeout(() => callback(performance.now()), 0); timers.add(timer); return timer; }, cancelAnimationFrame: clearTimeout,
    tr: (value, values = {}) => String(value).replace(/\{(\d+)\}/g, (token, index) => values[index] ?? token), getLocale: () => 'zh-CN', useLocale: () => 'zh-CN', isDarkTheme: value => value.primary === 'tech',
    showAppMessage: async options => { prompts.push(structuredClone(options)); return ask(options); },
    confirmAppMessage: async options => { prompts.push(structuredClone(options)); return true; },
    useState(initial) { const index = cursor++; if (!slots[index]) { const slot = { value: typeof initial === 'function' ? initial() : initial }; slot.setter = value => { const next = typeof value === 'function' ? value(slot.value) : value; if (!Object.is(next, slot.value)) { slot.value = next; changed = true; } }; slots[index] = slot; } return [slots[index].value, slots[index].setter]; },
    useRef(initial) { const index = cursor++; if (!slots[index]) slots[index] = { current: initial }; return slots[index]; },
    useMemo(fn, deps) { const index = cursor++, slot = slots[index]; if (slot && equal(slot.deps, deps)) return slot.value; const value = fn(); slots[index] = { value, deps }; return value; },
    useCallback(fn, deps) { const index = cursor++, slot = slots[index]; if (slot && equal(slot.deps, deps)) return slot.value; slots[index] = { value: fn, deps }; return fn; },
    useEffect: effect(effects), useLayoutEffect: effect(layouts), useDeferredValue: value => value,
    useLogWorksetMemory: () => ({ error: '', saving: false, retry() {} }),
    useLogViewPreferences(device, source) { preferenceDevice = device; preferenceSource = source; const value = view(device, source); if (readerRevision !== profileRevision) { readerRevision = profileRevision; const current = new Map(profiles); forTarget = (selectedDevice, selectedSource) => current.get(key(selectedDevice, selectedSource)) || { ...view('', 'realtime'), hasSavedView: false }; } return { view: value, hasSavedView: value.hasSavedView, forTarget, setTargetField, setField, archive, setArchive() {}, retry: retryPreferences, error: '' }; },
    useLogViewEngine(options) { const rows = visibleWindow || options.entries, index = model.createLogViewIndex(); index.sync({ reset: true, upsertRows: rows }); const result = index.query({ filter: options.filter, timeRange: options.timeRange, rules: options.rules }); const lookup = new Map(rows.map(row => [row.id, row])); return { ...result, rows: result.ids.map(id => lookup.get(id)), windowRows: rows, issues: [], error: engineError, selectionPending: false, pending: false, pendingCount: 0, cancel() {}, retry() {} }; },
    useLogCloseProtection(value) { closeProps = value; return { request: null, approved: false, save() {}, resolve() {} }; },
  });
  function render() { cursor = 0; rendered = component(props); for (const callback of layouts.splice(0)) callback(); return rendered; }
  async function drain() { for (let index = 0; index < 20; index++) { changed = false; render(); for (const callback of effects.splice(0)) callback(); await pause(0); if (!changed && !effects.length) { render(); return rendered; } } throw new Error('UI harness did not settle'); }
  return { calls, prompts, clipboard, profiles, emit, focus() { for (const callback of windowListeners.get('focus') || []) callback(); }, render, drain, async mount() { return drain(); }, ui: () => rendered, setState(value) { state = value; }, setProps(value) { props = { ...props, ...value }; }, closeProps: () => closeProps,
    dispose() { for (const slot of slots) slot?.cleanup?.(); for (const timer of timers) clearTimeout(timer); } };
}
test('scene switches restore the original pending search; preset and manual edits replace stale scene state', async t => {
  const h = uiHarness(); t.after(h.dispose);
  await h.mount();
  h.ui().changeText('handwritten', 'typing'); await h.drain();
  h.ui().changeScene('crash', 'Crash'); await h.drain();
  h.ui().changeScene('jank', 'Jank'); await h.drain();
  assert.equal(h.ui().filter.text, 'jank');
  h.ui().removeField('text'); await h.drain();
  assert.equal(h.ui().filter.text, 'handwritten');
  h.ui().changeScene('crash', 'Crash'); await h.drain();
  h.ui().changeText('new', 'commit'); await h.drain();
  h.ui().changeScene('crash', 'Crash'); await h.drain();
  h.ui().changeScene('crash', 'Crash'); await h.drain();
  assert.equal(h.ui().filter.text, 'new');
  h.ui().applyFilterPreset({ filter: {text:'jank', level:'E'}, buffers:['main'] }); await h.drain();
  h.ui().changeScene('jank', 'Jank'); await h.drain();
  assert.equal(h.ui().filter.text, undefined);
  assert.equal(h.ui().filter.level, 'E');
});

test('header count and reset clear advanced conditions, visual controls, foreground and the scene backup', async t => {
  const h = uiHarness(); t.after(h.dispose);
  await h.mount();
  h.ui().changeText('old', 'commit'); await h.drain();
  h.ui().changeScene('crash','Crash'); await h.drain();
  h.ui().updateTools({ highlight: 'ab', hideRepeats: true, foreground: { pkg:'com.test', pids:[12] } });
  h.ui().setFilter(previous => ({ ...previous, pkg:'com.test', level:'W', pid:0, regex:'match', regexFlags:'i' }));
  h.ui().setTimeRange({kind:'recent',durationMs:30000});
  await h.drain();
  assert.equal(h.ui().filterCount, 8);
  h.ui().resetFilters(); await h.drain();
  assert.equal(h.ui().filterCount, 0);
  assert.equal(h.ui().timeRange.kind, 'all');
  assert.equal(h.ui().filterTextInput, '');
  assert.equal(Object.keys(h.ui().tools).length, 0);
});


test('log scroll reuses columns and overscan; matching IDs alone cannot supply detail context', async t => {
  const h = uiHarness(); t.after(h.dispose);
  const entries = Array.from({ length: 240 }, (_, index) => fixtureRow('row-' + index, 'line ' + index));
  h.setState({ source:'realtime', deviceId:'A', captureId:'cap-A', sourceIdentity:'source-A', running:true, buffers:['main'], entries });
  await h.mount();
  const columns = h.ui().colWidths;
  h.ui().syncLogViewport(0, 280, true);
  await h.drain();
  const tail = h.ui().virtualLogRows;
  assert.equal(tail.entries.at(-1).id, 'row-239');
  assert.ok(tail.entries.length >= 10 && tail.entries.length <= 40);
  assert.equal(tail.topOffset + tail.entries.length * 28, tail.totalHeight);
  const scroll = async row => {
    h.ui().syncLogViewport(row * 28, 280);
    await h.drain();
    const window = h.ui().virtualLogRows;
    assert.ok(window.entries.some(value => value.id === 'row-' + row));
    assert.ok(window.entries.some(value => value.id === 'row-' + (row + 9)));
    return window.start;
  };
  assert.equal(await scroll(120), await scroll(134));
  await scroll(230);
  await scroll(0);
  assert.equal(h.ui().colWidths, columns);
  h.ui().showDetail({ ...entries[118] });
  await h.drain();
  assert.equal(h.ui().detailEntry.context.length, 11);
  h.ui().showDetail({ ...entries[118], raw:'a different capture' });
  await h.drain();
  assert.equal(h.ui().detailEntry.context.length, 1);
});

test('actual start callback reads B configuration while existing A source/filter stays bound until start reset', async t => {
  const h = uiHarness(); t.after(h.dispose); h.profiles.set(JSON.stringify(['B', 'realtime']), { sidebarOpen: false, aiPanelHeight: 440, detailWrap: true, colWidths: { ts: 140, pkg: 100, tag: 100 }, filter: { pkg: 'com.B' }, buffers: ['radio'], hasSavedView: true });
  h.profiles.set(JSON.stringify(['A', 'realtime']), { sidebarOpen: false, aiPanelHeight: 440, detailWrap: true, colWidths: { ts: 140, pkg: 100, tag: 100 }, filter: { tag: 'A' }, buffers: ['main'], hasSavedView: true });
  await h.mount(); assert.equal(h.ui().filter.tag, 'A'); h.ui().configureDevice('B'); await h.drain(); assert.equal(h.ui().captureDeviceId, 'A'); assert.equal(h.ui().deviceId, 'B'); assert.equal(h.ui().filter.tag, 'A');
  assert.equal(h.calls.filter(call => call.method === 'adbStartLog').length, 0); await h.ui().onStart(); await h.drain();
  const request = h.calls.find(call => call.method === 'adbStartLog').args[0]; assert.equal(request.deviceId, 'B'); assert.deepEqual(request.buffers, ['radio']); assert.equal(request.archive.enabled, false);
  assert.equal(h.ui().captureDeviceId, 'B'); assert.equal(h.ui().filter.pkg, 'com.B');
  assert.deepEqual(h.calls.filter(call => call.method === 'logGetState').at(-1).args, [{ metadataOnly: true }]);
});
test('a new live capture paints its first packet before the regular batch timer; stale packets never seed it', async t => {
  const h = uiHarness(); t.after(h.dispose); await h.mount();
  const identity = { source: 'realtime', captureId: 'first', deviceId: 'A', sourceIdentity: 'scope-first' };
  h.emit('onLogReset', { ...identity, reason: 'capture-started', entries: [], buffers: ['main'] });
  h.emit('onLogAppendBatch', { ...identity, captureId: 'obsolete', entries: [fixtureRow('stale', 'old')] });
  h.emit('onLogAppendBatch', { ...identity, entries: [fixtureRow('one', 'first message')] });
  assert.deepEqual(Array.from(h.render().entries, row => row.id), ['one']);
  h.emit('onLogAppendBatch', { ...identity, entries: [fixtureRow('two', 'coalesced')] });
  assert.deepEqual(Array.from(h.render().entries, row => row.id), ['one']);
});
test('preference callback identity changes cannot rehydrate A or retarget the prepared B capture', async t => {
  const h = uiHarness(); t.after(h.dispose); await h.mount();
  h.ui().configureDevice('B'); await h.drain(); const initialReads = h.calls.filter(call => call.method === 'logGetState').length;
  assert.equal(h.ui().deviceId, 'B'); h.ui().toggleBuffer('radio'); await h.drain();
  assert.equal(h.ui().deviceId, 'B'); assert.equal(h.ui().captureDeviceId, 'A'); assert.equal(h.ui().entries[0].raw, 'old raw');
  assert.equal(h.calls.filter(call => call.method === 'logGetState').length, initialReads, 'Metadata writes must not restart the source subscription/hydration');
  assert.equal(h.calls.filter(call => call.method === 'logAnalyzerGetContext').length, 1, 'Metadata writes must not reapply a stale inbound context');
  await h.ui().onStart(); await h.drain(); const request = h.calls.find(call => call.method === 'adbStartLog').args[0];
  assert.equal(request.deviceId, 'B'); assert.deepEqual(request.buffers, ['main', 'radio']);
});
test('actual import callback keeps the old view until matching commit and rejects a cancelled late reset', async t => {
  const h = uiHarness(); t.after(h.dispose); await h.mount(); const old = h.ui().entries[0].raw;
  await h.ui().onOpenFile(); await h.drain(); assert.equal(h.ui().source, 'realtime'); assert.equal(h.ui().entries[0].raw, old);
  await h.ui().cancelImport(); h.emit('onLogReset', { source: 'file', reason: 'import-completed', requestId: 'import-1', sourceIdentity: 'late-file', entries: [fixtureRow('late', 'should not replace', '')] }); await h.drain();
  assert.equal(h.ui().entries[0].raw, old); assert.equal(h.ui().sourceIdentity, 'source-A');
});
test('actual inline callback sends the bounded frozen raw scope through legacy IPC only and ignores late old-source chunks', async t => {
  let finish;
  const h = uiHarness({ aiAnalyzeLog: () => new Promise(resolve => { finish = resolve; }) }); t.after(h.dispose); await h.mount();
  const pending = h.ui().onAiAnalyze('question'); await pause(0); await h.drain(); const sent = h.calls.find(call => call.method === 'aiAnalyzeLog'); assert.ok(sent); assert.equal(sent.args[0].lines[0], '[L1] old raw');
  h.emit('onAiStreamStart', { requestId: 'old-request' }); h.emit('onAiStreamChunk', { requestId: 'old-request', text: 'partial', type: 'content' }); await pause(80); await h.drain();
  h.ui().restoreSession({ name: 'saved C', source: 'file', sourceLabel: 'C.log', deviceId: '', entries: [fixtureRow('c', 'C原文', '')], filter: {}, buffers: [], evidence: [], markers: [], aiTurns: [{ header: 'saved', content: 'historic', reasoning: '', evidenceRefs: [] }], truncated: false }, { sourceIdentity: 'source-C' }); await h.drain();
  h.emit('onAiStreamChunk', { requestId: 'old-request', text: 'LATE', type: 'content' }); h.emit('onAiStreamEnd', { requestId: 'old-request' }); finish({ ok: true }); await pending; await pause(80); await h.drain();
  assert.equal(h.ui().aiTurns[0].content, 'historic'); assert.equal(h.ui().aiHistoryReadOnly, true); assert.equal(h.ui().sourceIdentity, 'source-C');
});

test('AI evidence jumps to the unique virtual row, exits fullscreen and preserves a hidden old-source preview', async t => {
  const h = uiHarness({ aiAnalyzeLog: async () => ({ ok: true }) }); t.after(h.dispose);
  const entries = Array.from({ length: 240 }, (_, index) => fixtureRow('record-' + index, index === 201 || index === 199 ? 'same raw' : 'another record'));
  const source = { source: 'realtime', deviceId: 'A', captureId: 'cap-A', sourceIdentity: 'source-A', running: true, buffers: ['main'], entries };
  h.setState(source); await h.mount();
  let focused = 0;
  const scroll = { scrollTop: 0, scrollHeight: entries.length * 28, clientHeight: 280,
    focus(options) { assert.equal(options.preventScroll, true); focused++; } };
  h.ui().logScrollRef.current = scroll;
  h.ui().setAiFullscreen(true); await h.drain();
  await h.ui().onAiAnalyze('where exactly', [entries[201]]); await h.drain();
  const [original] = h.ui().evidence;
  assert.match(original.evidenceScopeKey, /source-A/);
  assert.equal(h.ui().locateEvidence(original), true);
  scroll.clientHeight = 140; // Viewport shrinks after leaving fullscreen.
  await h.drain();
  assert.equal(h.ui().aiFullscreen, false);
  assert.equal(h.ui().paused, true);
  assert.equal(h.ui().autoScrollRef.current, false);
  assert.equal(h.ui().locatedEvidence.id, 'record-201');
  assert.equal(scroll.scrollTop, 201 * 28 - 140 / 3);
  assert.equal(focused, 1);
  assert.ok(h.ui().virtualLogRows.entries.some(row => row.id === 'record-201'));
  assert.equal(h.calls.filter(call => call.method === 'adbStopLog').length, 0);
  assert.equal(h.ui().timeRange.kind, 'all');

  h.ui().changeText('another record'); await h.drain();
  assert.equal(h.ui().locateEvidence(original), '日志视图尚未就绪，请稍后再试。');
  await pause(350); await h.drain();
  assert.equal(h.ui().locateEvidence(original), true);
  await h.drain();
  assert.equal(h.ui().detailEntry.temporary, true);
  assert.equal(h.ui().detailEntry.entry.id, 'record-201');
  assert.equal(h.ui().detailEntry.context.length, 11);
  assert.ok(!h.ui().filtered.some(row => row.id === 'record-201'));
  h.ui().setDetailEntry(null);
  await h.drain();
  assert.equal(h.ui().filter.text, 'another record');
  const saved = h.ui().getSnapshot('loaded');
  assert.equal(saved.evidence[0].locatableInSession, true);
  assert.equal(saved.evidence[0].evidenceScopeKey, undefined);
  const filteredSnapshot = h.ui().getSnapshot('filtered');
  assert.equal(filteredSnapshot.evidence[0].locatableInSession, undefined);
  h.emit('onLogReset', { ...source, reason: 'capture-started', captureId: 'cap-new', sourceIdentity: 'source-new' }); await h.drain();
  assert.equal(h.ui().locateEvidence(original), '日志来源已变化，无法在当前列表中定位。');

  h.ui().restoreSession({ ...saved, filter: {}, evidence: [...saved.evidence, { ...saved.evidence[0], locatableInSession: undefined, ref: 'L2' }] },
    { sourceIdentity: 'source-restored' });
  await h.drain();
  const [rebased, legacy] = h.ui().evidence;
  assert.match(rebased.evidenceScopeKey, /source-restored/);
  assert.notEqual(rebased.evidenceScopeKey, original.evidenceScopeKey);
  assert.equal(h.ui().locateEvidence(rebased), true);
  assert.equal(h.ui().locateEvidence(legacy), '此证据没有可定位的原始记录。');
});
test('membership activation and cancellation preserve the actual log window, selected device and AI draft', async t => {
  const h = uiHarness({ vipGetStatus: async () => ({ activated: false }) }); t.after(h.dispose); await h.mount();
  h.ui().setAiCustomPrompt('draft on A'); await h.drain();
  const { documentId, sourceIdentity } = h.ui();
  h.calls.length = 0;
  await h.ui().onAiAnalyze(); await h.drain();
  assert.equal(h.ui().membershipOrigin.deviceId, 'A');
  h.ui().applyContext({ deviceId: 'B', packageName: 'com.other' }); await h.drain();
  h.ui().returnFromMembership(); await h.drain();
  assert.equal(h.ui().membershipOrigin, null);
  await h.ui().onAiAnalyze(); await h.drain();
  h.ui().activateMembership({ activated: false }); await h.drain();
  assert.equal(h.ui().membershipOrigin.deviceId, 'A');
  h.ui().activateMembership({ activated: true, scope: 'free' }); await h.drain();
  assert.equal(h.ui().membershipOrigin.deviceId, 'A');
  h.ui().activateMembership({ activated: true, scope: 'vip' }); await h.drain();
  assert.equal(h.ui().membershipOrigin, null);
  assert.equal(h.ui().aiCustomPrompt, 'draft on A');
  assert.equal(h.ui().deviceId, 'A');
  assert.equal(h.ui().documentId, documentId);
  assert.equal(h.ui().sourceIdentity, sourceIdentity);
  assert.equal(h.calls.filter(value => value.method === 'vipGetStatus').length, 2);
  assert.ok(h.calls.every(value => ['vipGetStatus', 'mcpGetInfo'].includes(value.method)));
});
const clearIdentity = { deviceId: 'A', captureId: 'cap-A', sourceIdentity: 'source-A', confirmed: true };
const clearCalls = h => h.calls.filter(call => call.method === 'logClearBoth');

test('combined clear confirms the named device and both effects once and preserves clipboard and capture', async t => {
  const h = uiHarness(); t.after(h.dispose); await h.mount();
  await h.ui().onCopyAll(); assert.deepEqual(h.clipboard, ['old raw']);
  await h.ui().onClear(); await h.drain();
  assert.equal(h.prompts.length, 1);
  const { defaultId, cancelId, buttons, message, detail } = h.prompts[0];
  assert.deepEqual([defaultId, cancelId], [0, 0]); assert.equal(buttons.length, 3);
  assert.match([message, detail].join(' '), /A/); assert.match([message, detail].join(' '), /设备/);
  assert.match([message, detail].join(' '), /本机|显示|页面/);
  assert.deepEqual(clearCalls(h).map(call => call.args), [[clearIdentity]]); assert.equal(h.ui().entries.length, 0);
  assert.ok(!h.calls.some(call => ['logSessionSave', 'adbStopLog', 'logClearDevice', 'logClear'].includes(call.method)));
});

test('cancel, rejected save, and device failure leave the local rows intact', async t => {
  for (const scenario of ['cancel', 'save-failed', 'device-failed']) {
    const h = uiHarness({ logSessionSave: async () => ({ ok: false, error: 'save failure' }),
      logClearBoth: async () => ({ ok: false, error: 'device failure' }) }, undefined,
    { ask: () => ({ response: { cancel: 0, 'save-failed': 1, 'device-failed': 2 }[scenario] }) });
    t.after(h.dispose); await h.mount(); await h.ui().onClear(); await h.drain();
    assert.equal(h.prompts.length, 1); assert.equal(clearCalls(h).length, Number(scenario === 'device-failed'));
    assert.equal(h.ui().entries[0].raw, 'old raw');
    if (scenario !== 'cancel') assert.match(h.ui().note, /failure/);
  }
});

test('save and clear uses one confirmation and saves the visible snapshot before clearing', async t => {
  const h = uiHarness({}, undefined, { ask: async () => ({ response: 1 }) }); t.after(h.dispose); await h.mount();
  await h.ui().onClear(); await h.drain();
  const actions = h.calls.filter(call => ['logSessionSave', 'logClearBoth'].includes(call.method));
  assert.deepEqual(actions.map(call => call.method), ['logSessionSave', 'logClearBoth']);
  assert.equal(actions[0].args[0].entries[0].raw, 'old raw'); assert.equal(h.prompts.length, 1);
});

test('a clean live window with no displayed rows still requires explicit device confirmation', async t => {
  const h = uiHarness({}, undefined, { ask: async () => ({ response: 1 }) }); t.after(h.dispose);
  h.setState({ ...clearIdentity, source: 'realtime', canClearBoth: true, entries: [], buffers: ['main'], running: true });
  await h.mount(); await h.ui().onClear(); await h.drain();
  assert.equal(h.prompts[0].buttons.length, 2); assert.deepEqual(clearCalls(h).map(call => call.args), [[clearIdentity]]);
  assert.ok(!h.calls.some(call => call.method === 'logSessionSave'));
});

test('a second click, a target switch during confirmation, or a source change during save cannot double-clear or retarget', async t => {
  for (const stage of ['prompt', 'save']) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const h = uiHarness({ logSessionSave: async () => { await gate; return { ok: true, session: {} }; } }, undefined,
      { ask: async () => stage === 'prompt' ? gate : { response: 1 } });
    t.after(h.dispose); await h.mount();
    const pending = h.ui().onClear(); await pause(0);
    await h.ui().onClear(); assert.equal(h.prompts.length, 1);
    if (stage === 'prompt') h.ui().configureDevice('B');
    else h.emit('onLogReset', { source: 'realtime', deviceId: 'A', captureId: 'next', sourceIdentity: 'source-next',
      buffers: ['main'], reason: 'capture-started', entries: [fixtureRow('new', 'new document')] });
    await h.drain(); release({ response: 2 }); await pending; await h.drain();
    assert.equal(clearCalls(h).length, 0); assert.equal(h.ui().entries[0].raw, stage === 'prompt' ? 'old raw' : 'new document');
  }
});

test('no clear is offered for an offline, mismatched, restored, file, unauthorized, or actively analyzed source', async t => {
  for (const scenario of ['offline', 'mismatch', 'restored', 'file', 'unbound', 'missing-permission', 'analyzing']) {
    const h = uiHarness(scenario === 'offline' ? { adbListDevices: async () => [] } :
      scenario === 'analyzing' ? { aiAnalyzeLog: async () => ({ ok: true }) } : {}); t.after(h.dispose);
    if (['file', 'unbound', 'missing-permission'].includes(scenario)) h.setState({ ...clearIdentity, source: scenario === 'file' ? 'file' : 'realtime',
      ...(scenario !== 'missing-permission' && { canClearBoth: scenario === 'file' }),
      entries: [fixtureRow('old', 'old raw')], buffers: [], running: false });
    await h.mount();
    if (scenario === 'mismatch') h.ui().configureDevice('B');
    if (scenario === 'restored') h.ui().restoreSession({ ...h.ui().getSnapshot(), name: 'historic session' }, { sourceIdentity: 'source-restored' });
    if (scenario === 'analyzing') {
      await h.ui().onAiAnalyze('offline fixture'); assert.ok(h.calls.some(call => call.method === 'aiAnalyzeLog'));
    }
    await h.drain(); await h.ui().onClear();
    assert.equal(h.prompts.length, 0, scenario); assert.equal(clearCalls(h).length, 0, scenario);
  }
});
test('actual snapshot uses the displayed full window, not newer ingress, and cannot incorrectly mark it all saved', async t => {
  const shown = fixtureRow('shown', 'frozen shown'), newer = fixtureRow('newer', 'new ingress');
  const h = uiHarness({ logGetState: async () => ({ source: 'realtime', deviceId: 'A', captureId: 'cap-A', sourceIdentity: 'source-A', running: true, buffers: ['main'], entries: [shown, newer], truncated: false }) }, [shown]); t.after(h.dispose);
  await h.mount(); const snapshot = h.ui().getSnapshot('loaded'); assert.deepEqual(snapshot.entries.map(row => row.id), ['shown']); assert.equal(snapshot.sourceIdentity, 'source-A');
  h.ui().sessionSaved(snapshot); await h.drain(); assert.equal(h.ui().hasUnsaved, true); assert.equal(h.calls.some(call => call.method === 'adbStopLog'), false);
});
test('a fresh capture with a giant packet saves only the displayed query window, not its waiting backlog', async t => {
  const entries = Array.from({ length: 4000 }, (_, i) => fixtureRow('burst-' + i, 'received ' + i));
  const displayed = entries.slice(0, 2), h = uiHarness({}, displayed); t.after(h.dispose); await h.mount();
  const identity = { source: 'realtime', deviceId: 'A', captureId: 'fresh', sourceIdentity: 'source-fresh' };
  h.emit('onLogReset', { ...identity, entries: [], reason: 'capture-started' });
  h.emit('onLogAppendBatch', { ...identity, entries });
  await h.drain();
  assert.ok(h.ui().entries.length < entries.length, 'there is an unpainted catch-up backlog');
  const saved = h.ui().getSnapshot('loaded');
  assert.deepEqual(Array.from(saved.entries, e => e.id), displayed.map(e => e.id));
  h.ui().sessionSaved(saved); await h.drain();
  assert.equal(h.ui().hasUnsaved, true);
});
test('actual copy callback rejects an oversized whole-record selection before writing the clipboard', async t => {
  const h = uiHarness(); t.after(h.dispose); await h.mount();
  const entry = fixtureRow('large', 'x'.repeat(8 * 1024 * 1024 + 1), '');
  h.ui().restoreSession({ name: 'large', source: 'file', sourceLabel: 'large.log', deviceId: '', entries: [entry], filter: {}, buffers: [], evidence: [], markers: [], aiTurns: [], truncated: false }, { sourceIdentity: 'large-source' }); await h.drain();
  await h.ui().onCopyAll(); await h.drain(); assert.equal(h.clipboard.length, 0); assert.match(h.ui().note, /8 MiB/);
});
test('the actual loaded-snapshot callback protects the first failed query without changing paused or last-good windows', async t => {
  const h = uiHarness({}, [], { engineError: 'isolated regex timed out' }); t.after(h.dispose); await h.mount();
  assert.equal(h.ui().entries.length, 1); assert.equal(h.ui().getSnapshot('loaded').entries[0].raw, 'old raw', 'An unpaused first-query failure cannot save an empty loaded session');
  assert.equal(h.ui().getSnapshot('filtered').entries.length, 0, 'The failed filter must not pretend to match all rows');
  h.ui().togglePause(); await h.drain(); assert.equal(h.ui().getSnapshot('loaded').entries.length, 0, 'An explicit paused empty window must never borrow live ingress');
  const shown = fixtureRow('shown', 'frozen good'), newer = fixtureRow('newer', 'new ingress');
  const good = uiHarness({ logGetState: async () => ({ source: 'realtime', deviceId: 'A', captureId: 'cap-A', sourceIdentity: 'source-A', running: false, buffers: ['main'], entries: [shown, newer], truncated: false }) }, [shown], { engineError: 'new regex timed out' }); t.after(good.dispose); await good.mount();
  assert.deepEqual(good.ui().getSnapshot('loaded').entries.map(row => row.id), ['shown'], 'A nonempty last-good window remains authoritative');
});
test('actual advanced/detail card themes explicitly provide readable foregrounds in both palettes', async t => {
  const h = uiHarness(); t.after(h.dispose); await h.mount(); assert.match(h.ui().logTheme.card, /text-slate-100/);
  h.setProps({ theme: { primary: 'default', button: { primary: '' } } }); await h.drain(); assert.match(h.ui().logTheme.card, /text-slate-800/);
});
test('actual hydrate, ingress and reset callbacks keep the loaded snapshot within the shared byte budget', async t => {
  const raw = 'x'.repeat(1024 * 1024), largeRow = id => ({ ...fixtureRow(id, raw), level: 'I' }), initial = Array.from({ length: 96 }, (_, index) => largeRow('initial-' + index));
  const h = uiHarness({ logGetState: async () => ({ source: 'realtime', deviceId: 'A', captureId: 'cap-A', sourceIdentity: 'source-A', running: false, buffers: ['main'], entries: initial, truncated: false }) }); t.after(h.dispose);
  await h.mount(); assert.equal(h.ui().entries.length, 96);
  h.emit('onLogAppendBatch', { source: 'realtime', deviceId: 'A', captureId: 'cap-A', sourceIdentity: 'source-A', entries: Array.from({ length: 32 }, (_, index) => largeRow('burst-' + index)) });
  await pause(120); await h.drain(); assert.equal(h.ui().entries.length, 100); assert.equal(h.ui().entries.at(-1).id, 'burst-31');
  const snapshot = h.ui().getSnapshot('loaded'); assert.equal(snapshot.entries.length, 100); assert.equal(snapshot.truncated, true);
  h.emit('onLogReset', { source: 'realtime', deviceId: 'A', captureId: 'cap-A', sourceIdentity: 'reset-A', entries: initial.concat(Array.from({ length: 32 }, (_, index) => largeRow('reset-' + index))), reason: 'cleared', truncated: false });
  await h.drain(); assert.equal(h.ui().entries.length, 100); assert.equal(h.ui().entries.at(-1).id, 'reset-31'); assert.equal(h.ui().getSnapshot('loaded').truncated, true);
});


test('a failed or empty smart search can be edited and run against the original selection', async t => {
  let n = 0;
  const h = uiHarness({smartSearch: async () => ({ok: ++n > 1})});
  t.after(h.dispose); await h.mount();
  for (const q of ['one','two','three']) {
    h.ui().setSmartSearchQuery(q); await h.drain();
    await h.ui().onSmartSearch(); await h.drain();
    if (q === 'two') {
      h.emit('onSmartSearchStart',{requestId:'s2'});
      h.emit('onSmartSearchComplete',{requestId:'s2',ok:true,matchedEntries:[]}); await h.drain();
    }
  }
  assert.deepEqual(h.calls.filter(c=>c.method==='smartSearch').map(c=>c.args[0].entryIds),[['old'],['old'],['old']]);
});

test('a follow-up keeps evidence even when the live filter is empty', async t => {
  const h = uiHarness({aiAnalyzeLog:async()=>({ok:true})}); t.after(h.dispose); await h.mount();
  await h.ui().onAiAnalyze('first',[h.ui().entries[0]]); await h.drain();
  h.emit('onAiStreamStart',{requestId:'r1'});
  h.emit('onAiStreamChunk',{requestId:'r1',text:'answer',type:'content'});
  h.emit('onAiStreamEnd',{requestId:'r1'}); await h.drain();
  h.ui().changeText('not present','commit'); await h.drain();
  assert.equal(h.ui().filtered.length,0);
  await h.ui().submitFollowup(); await h.drain();
  const sent=h.calls.filter(c=>c.method==='aiAnalyzeLog');
  assert.deepEqual(sent.map(c=>c.args[0].lines),[['[L1] old raw'],['[L1] old raw']]);
});

test('nonmembers with a selected external model enter the normal guarded analysis and search routes', async t => {
  const free = async () => ({ activated: false, scope: 'free' });
  const available = async () => ({ ok: true, external: true });
  const h = uiHarness({ vipGetStatus: free, aiOutboundSource: available,
    aiAnalyzeLog: async () => ({ ok: true }), smartSearch: async () => ({ ok: true }) });
  t.after(h.dispose);
  await h.mount();
  assert.equal(h.ui().canUseLogAi, true);
  await h.ui().onAiAnalyze('review this');
  await h.drain();
  h.ui().setSmartSearchQuery('disk full');
  await h.drain();
  await h.ui().onSmartSearch();
  await h.drain();
  assert.equal(h.ui().membershipOrigin, null);
  assert.equal(h.calls.find(call => call.method === 'aiAnalyzeLog').args[0].customPrompt, 'review this');
  assert.deepEqual(h.calls.find(call => call.method === 'smartSearch').args, [
    { query: 'disk full', source: 'realtime', entryIds: ['old'] },
  ]);
  assert.equal(h.calls.some(call => call.method === 'aiOutboundDecide'), false);

  await h.ui().onToggleMcp();
  await h.drain();
  assert.equal(h.ui().membershipOrigin.capability, 'mcp');
  assert.equal(h.calls.some(call => call.method === 'mcpStart'), false);
});

test('a stale source response cannot undo a trusted change and focus detects a restored built-in model', async t => {
  let initial;
  let reads = 0;
  const h = uiHarness({ vipGetStatus: async () => ({ activated: false, scope: 'free' }),
    aiOutboundSource: () => ++reads === 1 ? new Promise(resolve => { initial = resolve; })
      : Promise.resolve({ ok: true, external: false }),
    aiAnalyzeLog: async () => ({ ok: true }),
    smartSearch: async () => ({ ok: true }),
  });
  t.after(h.dispose);
  await h.mount();
  assert.equal(h.ui().canUseLogAi, false);
  h.emit('onAiOutboundSourceChanged', { ok: true, external: true });
  await h.drain();
  assert.equal(h.ui().canUseLogAi, true);
  initial({ ok: true, external: false });
  await h.drain();
  assert.equal(h.ui().canUseLogAi, true);
  h.focus();
  await h.drain();
  assert.equal(reads, 2);
  assert.equal(h.ui().canUseLogAi, false);
  await h.ui().onAiAnalyze();
  await h.drain();
  assert.equal(h.ui().membershipOrigin.capability, 'ai-analysis');
  assert.equal(h.calls.some(call => call.method === 'aiAnalyzeLog' || call.method === 'smartSearch'), false);
});

test('the shared log preload allowlists eligibility and safe model labels on read and update channels', async () => {
  const source = fs.readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8');
  let api;
  const calls = [];
  const listeners = new Map();
  vm.runInNewContext(source, {
    process: { argv: [] },
    require: () => ({
      contextBridge: { exposeInMainWorld: (_name, exposed) => { api = exposed; } },
      ipcRenderer: {
        async invoke(...args) { calls.push(args); return { ok: true, external: true, id: 'irrelevant-fixture' }; },
        on: (name, listener) => listeners.set(name, listener),
        off: (name, listener) => { if (listeners.get(name) === listener) listeners.delete(name); },
      },
    }),
  });
  assert.deepEqual(structuredClone(await api.aiOutboundSource({ id: 'ignored-fixture' })), { ok: true, external: true });
  assert.deepEqual(calls, [['ai-outbound:source']]);
  const events = [];
  const unsubscribe = api.onAiOutboundSourceChanged(value => events.push(structuredClone(value)));
  listeners.get('ai-outbound:sourceChanged')({}, { ok: false, external: true, id: 'irrelevant-fixture' });
  assert.deepEqual(events, [{ ok: false, external: false }]);
  const label = { source: 'chatgpt', label: 'ChatGPT · a***a@example.test', model: 'example' };
  listeners.get('ai-outbound:sourceChanged')({}, { ok: true, external: true,
    modelSource: { ...label, revision: 'private', credential: 'private', providerId: 'private' } });
  assert.deepEqual(events.at(-1), { ok: true, external: true, modelSource: label });
  unsubscribe();
  assert.equal(listeners.has('ai-outbound:sourceChanged'), false);
});
