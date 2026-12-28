import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'rolldown/utils';
import captureHarness from './helpers/log-capture-harness.cjs';
import { logListPreview } from '../src/shared/logSessionSnapshot.js';

const line = 'at com.alpha.MainActivity.run(MainActivity.kt:19)';

test('only the active log page can prefill the active workbench with bounded text', () => {
  const h = captureHarness(), main = h.context.getMainWindow(), actions = [];
  h.context.getMainWindow = () => main;
  main.isMinimized = () => true;
  for (const name of ['restore', 'show', 'focus']) main[name] = () => actions.push(name);
  const send = h.handlers.get('log:ide');
  const mainFrame = main.webContents.mainFrame;
  mainFrame.url = new URL('../dist/index.html#main', import.meta.url).href;
  h.owner.mainFrame.url = new URL('../dist/log-analyzer.html', import.meta.url).href;
  for (const invalid of ['', '  ', { text: line, action: 'open' }, 'x'.repeat(65537)]) {
    assert.equal(send(h.event, invalid).ok, false);
  }
  assert.equal(send({ sender: main.webContents, senderFrame: mainFrame }, line).ok, false);
  assert.equal(send({ ...h.event, senderFrame: { ...h.event.senderFrame } }, line).ok, false);
  for (const frame of [mainFrame, h.owner.mainFrame]) {
    const saved = frame.url;
    frame.url = 'https://example.invalid/log-analyzer.html';
    assert.equal(send(h.event, line).ok, false);
    frame.url = saved;
  }
  assert.deepEqual(actions, []);
  assert.equal(h.mainEvents.length, 0);
  assert.equal(send(h.event, line).ok, true);
  assert.deepEqual(actions, ['restore', 'show', 'focus']);
  assert.deepEqual(structuredClone(h.mainEvents), [{ channel: 'log:ide', payload: { text: line } }]);
  assert.deepEqual(h.events, []);
  assert.deepEqual(h.calls, []);
});

test('log handoff preload bounds outgoing text, hides IPC event and supports unsubscribe', async () => {
  let api;
  const ipcRenderer = new EventEmitter(), calls = [], received = [];
  ipcRenderer.invoke = async (...args) => { calls.push(args); return { ok: true }; };
  const contextBridge = { exposeInMainWorld: (_, value) => { api = value; } };
  runInNewContext(readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8'), {
    process: { argv: [] }, require: () => ({ ipcRenderer, contextBridge }),
  });
  assert.equal((await api.logIde('x'.repeat(65537))).ok, false);
  await api.logIde(line);
  assert.deepEqual(calls, [['log:ide', line]]);
  const off = api.onLogIde((...args) => received.push(args));
  ipcRenderer.emit('log:ide', { sender: 'private' }, { text: line });
  off();
  ipcRenderer.emit('log:ide', {}, { text: 'stale' });
  assert.deepEqual(received, [[{ text: line }]]);
});

function locate(file, component, props, window) {
  const source = readFileSync(new URL('../src/components/' + file + '.jsx', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/export (?:default )?function /g, 'function ');
  const { code } = transformSync(file + '.jsx', source, { jsx: { runtime: 'classic' } });
  let click;
  const render = runInNewContext(code + '\n' + component, {
    window, CustomEvent, useLocale() {}, tr: key => key, useState: value => [value, () => {}],
    useEffect() {}, useRef() {}, isDarkTheme() {}, trapAppMessageFocus() {}, logListPreview,
    logEntryTimestamp: () => ({ value: null }), logClockLabel() {}, logTimeText() {},
    ...Object.fromEntries('ChevronRight Clock3 Copy FileCode2 FileText Filter Terminal WrapText BookmarkPlus Sparkles X CheckCircle2 TriangleAlert AiWorkspaceUsage'.split(' ').map(key => [key, key])),
    React: { createElement(type, attributes, ...children) {
      if (type === 'button' && children.includes('定位源码')) click = attributes.onClick;
    } },
  });
  render(props);
  return click;
}

test('normal and temporary crash details forward the selected line once plus only frozen neighboring text', async () => {
  const sent = [], entry = { id: 19, raw: line, extra: 'private' };
  const window = { electronAPI: { logIde: async text => { sent.push(text); return { ok: true }; } } };
  const context = [{ raw: 'FATAL EXCEPTION' }, { ...entry }, { raw: 'Main.kt:21' }];
  const actions = [false, true].map(temporary => locate('LogEntryDetail', 'LogEntryDetail', { entry, context, temporary }, window));
  assert.deepEqual(sent, []);
  for (const click of actions) await click();
  assert.deepEqual(sent, Array(2).fill('FATAL EXCEPTION\n' + line + '\nMain.kt:21'));
  const large = [...Array(11).fill({ raw: 'x'.repeat(99999) }), { raw: 'unrelated' }];
  await locate('LogEntryDetail', 'LogEntryDetail', { entry, context: large }, window)();
  assert.ok(sent[2].length <= 65536 && sent[2].includes(line) && !sent[2].includes('unrelated'));
});

test('only an explicit click hands off the current report, never an archived answer without evidence', () => {
  const events = [], window = { dispatchEvent: event => events.push(event) };
  const preview = { question: 'Crash', entries: [{ text: line }] };
  const result = { summary: 'Main', findings: [], nextSteps: [] };
  const render = options => locate('AiWorkspaceResults', 'AiWorkspaceAnalysis', { result, theme: { button: {} }, ...options }, window);
  assert.equal(render({ chat: true }), undefined);
  const actions = [false, true].map(chat => render({ preview, chat }));
  assert.deepEqual(events, []);
  for (const click of actions) click();
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.equal(event.type, 'workbench:ide');
    assert.deepEqual(structuredClone(event.detail), { title: 'Crash', report: { preview, result } });
  }
});
