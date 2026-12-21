import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createElement, useEffect, useId, useMemo, useRef, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformSync } from 'rolldown/utils';
import * as textWindow from '../src/shared/aiContextTextWindow.js';
import { workspaceCitation, workspaceLinePage, workspaceMaterialInfo } from '../src/components/AiWorkspaceState.js';
import { bringAiContext, joinAiContextRows } from '../src/shared/aiHandoff.js';

const children = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.props?.children].flat(Infinity).flatMap(children)];
const content = tree => typeof tree === 'string' || typeof tree === 'number' ? String(tree) : !tree || typeof tree !== 'object' ? '' : [tree.props?.children].flat(Infinity).map(content).join(' ');
const button = (h, label) => children(h.tree()).find(node => node.type === 'button' && (node.props['aria-label'] === label || content(node) === label));
const theme = { input: '', textMuted: '', button: { secondary: '' } };
const tr = (value, args = {}) => value.replace(/\{(\d+)\}/g, (whole, key) => args[key] ?? whole);
function compiled(name) {
  const source = fs.readFileSync(new URL('../src/components/' + name + '.jsx', import.meta.url), 'utf8')
    .replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function').replace(/export function /g, 'function ');
  return transformSync(name + '.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx', pragmaFrag: 'Fragment' } }).code + '\n' + name;
}
function fixture(name, initial, componentName = name, electronAPI = {}) {
  const slots = [], effects = []; let cursor = 0, changed = false, tree, props = initial;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const runtime = { ...textWindow, workspaceLinePage, workspaceMaterialInfo, window: { electronAPI }, tr, useLocale() {}, formatDateTime: () => 'fixture', formatNumber: String,
    ChevronLeft: 'icon', ChevronRight: 'icon', Fragment: 'fragment', setTimeout, clearTimeout, TextEncoder,
    jsx: (type, values, ...nested) => ({ type, props: { ...values, children: nested } }),
    useId: () => 'text-input', useRef(value) { const i = cursor++; return slots[i] || (slots[i] = { current: value }); },
    useState(value) { const i = cursor++; if (!slots[i]) slots[i] = { value: typeof value === 'function' ? value() : value }; const slot = slots[i]; return [slot.value, next => { const result = typeof next === 'function' ? next(slot.value) : next; if (!Object.is(result, slot.value)) { slot.value = result; changed = true; } }]; },
    useMemo(callback, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { deps, value: callback() }; return slots[i].value; },
    useEffect(callback, deps) { const i = cursor++, previous = slots[i]; if (previous && same(previous.deps, deps)) return; slots[i] = { deps, cleanup: previous?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = callback(); }); },
  };
  const component = vm.runInNewContext(compiled(name) + '\n' + componentName, runtime);
  const draw = () => { for (let i = 0; i < 20; i++) { cursor = 0; changed = false; tree = component(props); for (const effect of effects.splice(0)) effect(); if (!changed) break; } return tree; };
  draw();
  return { tree: draw, setProps(patch) { props = { ...props, ...patch }; draw(); }, dispose() { for (const slot of slots) slot?.cleanup?.(); } };
}
const waitFor = async predicate => { const deadline = Date.now() + 8000; while (!predicate()) { if (Date.now() > deadline) throw Error('Synthetic input did not settle'); await new Promise(resolve => setTimeout(resolve, 5)); } };

test('async handoff accepts complete >old-limit source metadata and rejects actual escaped overflow without an IPC', async () => {
  const calls = [], api = { aiHandoffCreate: async value => { calls.push(value); return { ok: true, id: 'synthetic' }; } };
  const text = '中'.repeat(300000); await bringAiContext(async () => ({ view: { origin: 'fixture', text, title: 'Synthetic' } }), api);
  assert.equal(calls.length, 1); assert.equal(calls[0].view.text, text); assert.equal(joinAiContextRows([{ raw: text }]), text);
  await assert.rejects(bringAiContext({ view: { origin: 'fixture', text: '"'.repeat(textWindow.AI_CONTEXT_BYTES / 2), title: 'Metadata counted' } }, api), /20 MiB/);
  assert.equal(calls.length, 1, 'No model or handoff IPC may receive the rejected oversized payload');
});

test('short text remains directly editable; a paste beyond 20 MiB is preserved without rendering the entire field', async t => {
  const changes = []; let h;
  h = fixture('AiContextTextInput', { value: 'old', label: 'Body', onChange(value) { changes.push(value); h.setProps({ value }); } }); t.after(h.dispose);
  children(h.tree()).find(node => node.type === 'textarea').props.onChange({ target: { value: 'short edit' } }); assert.equal(changes[0], 'short edit');
  const body = 'x'.repeat(textWindow.AI_CONTEXT_BYTES), input = children(h.tree()).find(node => node.type === 'textarea');
  let prevented = false; input.props.onPaste({ preventDefault() { prevented = true; }, currentTarget: { selectionStart: 0, selectionEnd: 'short edit'.length }, clipboardData: { getData: () => body } });
  assert.equal(prevented, true); await waitFor(() => changes.length === 2);
  assert.equal(changes[1], body); assert.ok(content(h.tree()).length < 25000); assert.ok(!children(h.tree()).some(node => node.type === 'textarea'));
  button(h, '替换全部材料').props.onClick(); const replacement = children(h.tree()).find(node => node.type === 'textarea');
  replacement.props.onPaste({ preventDefault() {}, currentTarget: { selectionStart: 0, selectionEnd: 0 }, clipboardData: { getData: () => body + 'x' } });
  await waitFor(() => changes.length === 3);
  assert.equal(changes[2], body + 'x');
  assert.doesNotMatch(content(h.tree()), /20 MiB/);
  assert.ok(!children(h.tree()).some(node => node.props?.role === 'alert'));
  button(h, '替换全部材料').props.onClick(); button(h, '取消替换，保留原文').props.onClick();
  assert.ok(content(h.tree()).length < 25000);
});

test('late validation cannot overwrite a changed target/value or an unmounted text input', async t => {
  const changes = [], h = fixture('AiContextTextInput', { value: 'first', label: 'Body', onChange: value => changes.push(value) }); t.after(h.dispose);
  const input = children(h.tree()).find(node => node.type === 'textarea');
  input.props.onPaste({ preventDefault() {}, currentTarget: { selectionStart: 0, selectionEnd: 5 }, clipboardData: { getData: () => 'x'.repeat(textWindow.AI_CONTEXT_BYTES) } });
  h.setProps({ value: 'new target' }); h.dispose(); await new Promise(resolve => setTimeout(resolve, 1600)); assert.deepEqual(changes, []);
});

test('outbound Perfetto preview displays the complete frozen request in bounded, Unicode-safe sections', t => {
  const source = 'x'.repeat(32767) + '🔎' + 'A1,frame,0,48,11,30,frame;'.repeat(20000) + '末条';
  const message = Object.freeze({ role: 'user', content: source });
  const h = fixture('AiOutboundPreviewHost', { message, number: 1, panel: '' }, 'OutboundMessage');
  t.after(h.dispose);
  const current = () => children(h.tree()).find(node => node.type === 'textarea').props;
  const parts = [];
  assert.ok(button(h, '上一段文本').props.disabled);
  while (true) {
    const { value, readOnly } = current();
    assert.ok(readOnly && value.length <= 32769 && value.isWellFormed());
    parts.push(value);
    const next = button(h, '下一段文本');
    if (next.props.disabled) break;
    next.props.onClick();
  }
  assert.ok(parts.length > 1 && parts.join('') === source);
  button(h, '上一段文本').props.onClick();
  assert.ok(current().value === parts.at(-2));
});

test('actual React evidence DOM is bounded for a single 20 MiB line and citation focus keeps frozen numbering', () => {
  const entry = { id: 'E1', source: 'text', label: 'Synthetic', text: '[L1] ' + 'x'.repeat(textWindow.AI_CONTEXT_BYTES - 20), numbered: true, lineCount: 1 };
  const runtime = { ...textWindow, workspaceLinePage, workspaceMaterialInfo, tr, useLocale() {}, formatDateTime: () => 'fixture', formatNumber: String,
    useEffect, useId, useMemo, useRef, useState, jsx: createElement, Fragment: 'fragment', ChevronLeft: () => null, ChevronRight: () => null };
  const Component = vm.runInNewContext(compiled('AiWorkspaceEvidenceLines'), runtime);
  const html = renderToStaticMarkup(createElement(Component, { entry, first: true, theme }));
  assert.ok(html.length < 30000); assert.match(html, /显示分页不改变/); assert.equal(entry.lineCount, 1);
  const h = fixture('AiWorkspaceEvidenceLines', { entry, first: true, theme, highlight: { evidenceId: 'E1', startLine: 1, endLine: 1, nonce: 1 } });
  const before = content(h.tree()); button(h, '下一段证据文本').props.onClick(); assert.ok(content(h.tree()).length < 30000); assert.notEqual(content(h.tree()), before);
  assert.equal(children(h.tree()).filter(node => node.props?.['data-highlight'] === 'true').length, 1); h.dispose();
});

const binding = 'a'.repeat(64);
const manifest = { scope: 'workspace-batches', parts: 12, lines: 24000, bytes: 24000000, sha256: 'b'.repeat(64) };
const batchedEntry = { id: 'E1', numbered: true, source: 'text', text: '[L1] ' + JSON.stringify(manifest) + '\n[L2] L1..L24000',
  provenance: { origin: 'workspace-batches', trust: 'server-snapshot', binding }, retainedLineCount: 2 };
const reply = (index, start, rows, extra = {}) => ({ ok: true, parts: manifest.parts, lines: manifest.lines, part: {
  index, start, end: start + rows.length - 1, originalStart: start, originalEnd: start + rows.length - 1,
  text: rows.map((row, i) => '[L' + (start + i) + '] ' + row).join('\n'), ...extra } });

test('both preview headers show frozen bytes, not the index, including mixed UTF-8 text sources', () => {
  const runtime = { workspaceMaterialInfo, workspacePreviewFresh: () => true, tr, useLocale() {}, formatNumber: String,
    TextEncoder, useState, useMemo, useEffect, jsx: createElement, FileSearch: () => null, AiWorkspaceContext: () => null,
    AiWorkspaceEvidenceLines: () => null, AiWorkspaceEvents: () => null };
  const Component = vm.runInNewContext(compiled('AiWorkspaceEvidence'), runtime);
  for (const compact of [true, false]) {
    const preview = { bytes: 4096, entries: [batchedEntry, { id: 'E2', text: '中' }] };
    const render = () => renderToStaticMarkup(createElement(Component, { preview, readOnly: true, compact, theme }));
    assert.ok(render().includes('2 份证据 · ' + ((manifest.bytes + 3) / 1024 ** 2) + ' MiB'));
    preview.entries = [{ id: 'E2', text: '中' }];
    assert.ok(render().includes('1 份证据 · 4 KiB'));
  }
});

test('bound snapshot citations use the original evidence count without trusting lookalike text', () => {
  const citation = { evidenceId: 'E1', startLine: 22000, endLine: 24000 };
  const verify = (entry, value = citation) => workspaceCitation({ entries: [entry] }, value);
  assert.deepEqual(verify(batchedEntry), citation);
  assert.equal(verify(batchedEntry, { ...citation, endLine: 24001 }), null);
  assert.equal(verify({ ...batchedEntry, provenance: undefined }), null);
  assert.equal(verify({ ...batchedEntry, provenance: { ...batchedEntry.provenance, trust: 'invalid' } }), null);
  assert.equal(verify({ ...batchedEntry, text: '[L1] invalid json\n[L2] rows' }), null);
});

test('evidence opens on demand, follows global line 22000 across pages, ignores stale IPC and never shows the index', async t => {
  const calls = [];
  const h = fixture('AiWorkspaceEvidenceLines', { entry: batchedEntry, first: false, theme }, undefined,
    { aiWorkspaceMaterialPart: request => new Promise(resolve => calls.push({ request, resolve })) });
  t.after(h.dispose);
  assert.equal(calls.length, 0);
  h.tree().props.onToggle({ currentTarget: { open: true } });
  assert.doesNotMatch(content(h.tree()), /workspace-batches/);
  assert.deepEqual({ ...calls[0].request }, { binding, part: 0 });
  h.setProps({ highlight: { evidenceId: 'E1', startLine: 22000, endLine: 22000, nonce: 1 } });
  assert.deepEqual({ ...calls[1].request }, { binding, line: 22000 });
  const highlighted = () => children(h.tree()).find(node => node.props?.['data-highlight'] === 'true');
  calls[1].resolve(reply(10, 21851, Array.from({ length: 200 }, (_, i) => i === 149 ? 'target-row' : 'x'.repeat(300))));
  await waitFor(highlighted);
  calls[0].resolve(reply(0, 1, ['stale']));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(content(highlighted()), /22000.*target-row/);
  assert.match(content(h.tree()), /保留 24000 行/);
  assert.doesNotMatch(content(h.tree()), /workspace-batches|stale|\[L22000\]/);
  assert.ok(content(h.tree()).length < 20000 && !button(h, '上一段证据文本').props.disabled);
  button(h, '下一页证据').props.onClick();
  assert.match(content(h.tree()), /显示第 22011/);
  button(h, '下一段材料').props.onClick();
  assert.doesNotMatch(content(h.tree()), /workspace-batches/);
  assert.deepEqual({ ...calls[2].request }, { binding, part: 11 });
  calls[2].resolve(reply(11, 22051, ['last-block']));
  await waitFor(() => content(h.tree()).includes('last-block'));
  assert.ok(button(h, '下一段材料').props.disabled);
  assert.match(content(h.tree()), /显示第 22051/);
  assert.equal(highlighted(), undefined);
});

test('a missing snapshot retries locally; repeated line numbers reveal continuation across material sections', async t => {
  let attempts = 0;
  const h = fixture('AiWorkspaceEvidenceLines', { entry: batchedEntry, first: true, theme }, undefined, {
    aiWorkspaceMaterialPart: async ({ part }) => !attempts++ ? { ok: false } : part === 0
      ? reply(0, 1, ['first text'], { continuedAfter: true }) : reply(1, 1, ['second text'], { continuedBefore: true }),
  });
  t.after(h.dispose);
  await waitFor(() => button(h, '重试'));
  assert.doesNotMatch(content(h.tree()), /workspace-batches/);
  button(h, '重试').props.onClick();
  await waitFor(() => content(h.tree()).includes('first text'));
  assert.ok(button(h, '上一段材料').props.disabled);
  assert.match(content(h.tree()), /本行后续内容/);
  button(h, '下一段材料').props.onClick();
  await waitFor(() => content(h.tree()).includes('second text'));
  assert.match(content(h.tree()), /原行续段/);
  assert.match(content(h.tree()), /显示第 1–1 行/);
});
