import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { transformSync } from 'rolldown/utils';
import { filterLogSessions, logEntryIdentity } from '../src/shared/logMarkers.js';
import { freezeLogSnapshot, saveBeforeRestore } from '../src/shared/logSessionWorkflow.js';

const childNodes = node => [node?.props?.children].flat(Infinity);
const walk = node => !node || typeof node !== 'object' ? [] : [node, ...childNodes(node).flatMap(walk)];
const label = node => typeof node === 'string' || typeof node === 'number' ? String(node) : childNodes(node).filter(Boolean).map(label).join('');
const button = (node, name) => walk(node).find(item => item.type === 'button' && (label(item) === name || item.props['aria-label'] === name));

function simulate(component, electronAPI = {}) {
  const body = {}, slots = [], effects = [];
  let cursor = 0;
  const fakeDialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  const effect = (fn, deps) => {
    const index = cursor++, previous = slots[index];
    if (!previous || deps.some((value, i) => !Object.is(value, previous[i]))) { slots[index] = deps; effects.push(fn); }
  };
  const source = fs.readFileSync(new URL(`../src/components/${component}.jsx`, import.meta.url), 'utf8');
  const { code } = transformSync(`${component}.jsx`, source.replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function'),
    { jsx: { runtime: 'classic', pragma: 'jsx', pragmaFrag: 'fragment' } });
  const renderComponent = vm.runInNewContext(`${code}\n${component}`, {
    document: { body }, window: { electronAPI }, crypto: { randomUUID }, filterLogSessions, logEntryIdentity, freezeLogSnapshot, saveBeforeRestore,
    fragment: 'fragment', jsx: (type, props, ...children) => ({ type, props: { ...props, children } }),
    createPortal: (children, target) => ({ type: 'portal', props: { children, target } }),
    useMemo: fn => { cursor++; return fn(); }, useEffect: effect, useLayoutEffect: effect,
    useRef: current => { const index = cursor++; return slots[index] ??= { current }; },
    useState: initial => {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    },
    useLocale: () => 'zh-CN', getLocale: () => 'en-US', tr: key => key,
    BookmarkPlus: 'i', MapPin: 'i', Trash2: 'i', X: 'i', History: 'i', Save: 'i', Search: 'i', Pencil: 'i',
    AiContextButton: 'context', SelectMenu: 'select', LogSessionComparison: 'comparison',
  });
  return { body, fakeDialog, render(props) {
    cursor = 0;
    const tree = renderComponent(props);
    walk(tree).filter(node => node.type === 'dialog').forEach(node => { node.props.ref.current = fakeDialog; });
    effects.splice(0).forEach(fn => fn());
    return tree;
  } };
}

test('session trigger remains in the menu while save and history dialogs live on the document body', async () => {
  let finishSave, saved = 0, returned = 0;
  const { render, fakeDialog, body } = simulate('LogSessionManager', {
    logSessionSave: () => new Promise(resolve => { finishSave = resolve; }), logSessionList: async () => ({ ok: true, sessions: [] }),
  });
  const props = { entryCount: 1, hasUnsaved: true, getSnapshot: () => ({ entries: [{ id: 'one', raw: 'line' }] }), onSaved: () => saved++,
    onMessage() {}, portalDialog: true, returnFocus: () => returned++ };
  let tree = render(props);
  assert.equal(walk(tree).find(node => node.type === 'portal').props.target, body);
  assert.equal(tree.props.children.find(node => node?.type === 'button'), button(tree, '保存会话'));
  assert.ok(!label(tree).includes('有未保存更改'));
  button(tree, '保存会话').props.onClick();
  tree = render(props); assert.ok(fakeDialog.open);
  const pending = button(tree, '确认保存').props.onClick();
  assert.ok(button(render(props), '保存中…').props.disabled, 'Re-rendering a closed menu leaves the save running');
  finishSave({ ok: true, session: { name: 'Saved', entryCount: 1 } }); await pending;
  tree = render(props); assert.equal(saved, 1); assert.equal(returned, 1); assert.ok(!fakeDialog.open);
  await button(tree, '历史会话').props.onClick();
  tree = render(props); assert.ok(fakeDialog.open);
  walk(tree).find(node => node.type === 'dialog').props.onCancel({ preventDefault() {} });
  render(props); assert.equal(returned, 2); assert.ok(!fakeDialog.open);
});

test('marker dialog returns focus after dismissal, but never steals focus from the original log row', () => {
  const { render, body, fakeDialog } = simulate('LogMarkers');
  let returned = 0;
  const marker = { id: 'mark-1', note: 'marker', entry: { id: 'log-1', raw: 'line', deviceId: '' }, context: [] };
  const props = { markers: [marker], portalDialog: true, returnFocus: () => returned++, onDismissDraft() {}, onLocate: () => true };
  let tree = render(props);
  assert.equal(walk(tree).find(node => node.type === 'portal').props.target, body);
  button(tree, '问题标记 1').props.onClick();
  tree = render(props); assert.ok(fakeDialog.open);
  button(tree, '关闭问题标记').props.onClick();
  tree = render(props); assert.equal(returned, 1); assert.ok(!fakeDialog.open);
  button(tree, '问题标记 1').props.onClick();
  tree = render(props); button(tree, 'marker原日志未记录时间 · 文件日志').props.onClick();
  tree = render(props); button(tree, '定位原日志').props.onClick();
  render(props); assert.equal(returned, 1); assert.ok(!fakeDialog.open);
  tree = render({ ...props, draft: marker }); assert.ok(fakeDialog.open);
  button(tree, '关闭问题标记').props.onClick();
  render(props); assert.equal(returned, 1, 'Row-triggered marker editor leaves native focus restoration alone');
});
