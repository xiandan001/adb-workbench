import test from 'node:test';
import assert from 'node:assert/strict';
import * as transactions from '../src/shared/serialTransactions.js';
import fs from 'node:fs';
import vm from 'node:vm';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformSync } from 'rolldown/utils';
import { applySerialWorkspaceSnapshot, applySerialWorkspaceDelta, emptySerialWorkspaces } from '../src/shared/serialWorkspace.js';
import { formatHex } from '../src/shared/serialFormat.js';
const { mergeSerialTransactions } = transactions;

test('dirty transaction deltas retain earlier metadata, honor eviction and stay separate across workspaces', () => {
  let states = emptySerialWorkspaces();
  states = applySerialWorkspaceSnapshot(states, { workspace: 'rs232', revision: 1, entries: [], firstId: 0, lastId: 0, firstTransactionId: 1, lastTransactionId: 1, transactions: [{ id: 1, status: 'waiting' }] });
  states = applySerialWorkspaceDelta(states, { workspace: 'rs232', revision: 2, baseRevision: 1, entries: [], firstTransactionId: 1, lastTransactionId: 2, transactions: [{ id: 2, status: 'waiting' }] });
  assert.deepEqual(states.rs232.transactions.map(item => item.id), [1, 2]); assert.deepEqual(states.terminal.transactions, []);
  states = applySerialWorkspaceDelta(states, { workspace: 'rs232', revision: 3, baseRevision: 2, entries: [], firstTransactionId: 1, lastTransactionId: 2, transactions: [{ id: 1, status: 'matched' }] });
  assert.equal(states.rs232.transactions[0].status, 'matched');
  assert.equal(mergeSerialTransactions(states.rs232.transactions, { firstTransactionId: 2, lastTransactionId: 2, transactions: [] }).length, 1);
  assert.equal(mergeSerialTransactions(states.rs232.transactions, { firstTransactionId: 0, lastTransactionId: 0, transactions: [] }, true).length, 0);
});

test('a missed transaction row requests an authoritative snapshot; ordinary legacy payloads remain compatible', () => {
  let states = emptySerialWorkspaces();
  states = applySerialWorkspaceDelta(states, { workspace: 'rs232', revision: 1, baseRevision: -1, entries: [], firstId: 0, lastId: 0, firstTransactionId: 1, lastTransactionId: 3, transactions: [{ id: 3, status: 'matched' }] });
  assert.equal(states.rs232.needsSnapshot, true);
  const legacy = applySerialWorkspaceSnapshot(emptySerialWorkspaces(), { workspace: 'rs232', revision: 1, firstId: 0, lastId: 0, entries: [] });
  assert.deepEqual(legacy.rs232.transactions, []); assert.equal(legacy.rs232.needsSnapshot, false);
});

test('actual transaction view renders a bounded recent viewport, preserves original lookup and invokes no actions', () => {
  const source = fs.readFileSync(new URL('../src/components/SerialTransactionsView.jsx', import.meta.url), 'utf8').replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
  const code = transformSync('SerialTransactionsView.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } }).code;
  let actions = 0;
  const Component = vm.runInNewContext(code + '\nSerialTransactionsView', { ...transactions,useTrafficHeight:()=>308, jsx: createElement, useLocale: () => 'zh-CN', getLocale: () => 'zh-CN', useRef: () => ({ current: null }), useState: value => [value, () => {}], useLayoutEffect() {}, tr: (value, args = {}) => value.replace(/\{(\d+)\}/g, (all, key) => args[key] ?? all) });
  const entries = [{ id: 200 }, { id: 202 }]; assert.equal(transactions.serialTransactionRecord(entries, 202), entries[1]); assert.equal(transactions.serialTransactionRecord(entries, 201), undefined);
  const rows = Array.from({ length: 200 }, (_, index) => ({ id: index + 1, commandId: 'lango-005', status: 'matched', valueKind: 'power', value: 1, requestAt: 1700000000000, txRecordId: 200, rxRecordId: 202 }));
  const html = renderToStaticMarkup(createElement(Component, { transactions: rows, entries, following: true, theme: { input: '', textMuted: '' }, onRecord: () => actions++, onFollowing: () => actions++ }));
  assert.ok((html.match(/data-serial-transaction-id=/g) || []).length <= 10); assert.match(html, /开机/); assert.match(html, /不代表设备执行成功/); assert.equal(actions, 0);
});

const checkedRow = (id, status, replyCheck) => ({ id, sessionId: 'session-a', commandId: 'lango-076', status,
  writeState: 'written', requestAt: 1700000000000, txRecordId: 1, rxRecordId: 2, replyCheck });
const exact = { kind: 'exact', expectedHex: 'FE09584248434D44011201CF', actualHex: 'FE09584248434D44011200CF', status: 'fail' };
const testTheme = { card: '', input: '', text: '', textMuted: '' };
const testTr = (value, args = {}) => value.replace(/\{(\d+)\}/g, (all, key) => args[key] ?? all);
function compileComponents(files, name, runtime = {}) {
  const source = files.map(file => fs.readFileSync(new URL(`../src/components/${file}.jsx`, import.meta.url), 'utf8')
    .replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function')).join('\n');
  const code = transformSync(`${name}.jsx`, source, { jsx: { runtime: 'classic', pragma: 'jsx' } }).code;
  return vm.runInNewContext(`${code}\n${name}`, { ...transactions,useTrafficHeight:()=>308, formatHex, jsx: createElement, useLocale: () => 'zh-CN', getLocale: () => 'zh-CN',
    useRef: () => ({ current: null }), useState: value => [value, () => {}], useId: () => 'check-details', useLayoutEffect() {}, tr: testTr, ...runtime });
}

test('only checked rows show explicit PASS/FAIL; timeout and ambiguity remain independent states', () => {
  const Component = compileComponents(['SerialTransactionsView'], 'SerialTransactionsView');
  const rows = [checkedRow(1, 'matched'), checkedRow(2, 'matched', { ...exact, status: 'pass', actualHex: exact.expectedHex }),
    checkedRow(3, 'matched', exact), checkedRow(4, 'timeout', { ...exact, actualHex: undefined, status: 'unverified' }),
    checkedRow(5, 'ambiguous', { ...exact, actualHex: undefined, status: 'unverified' }), checkedRow(6, 'waiting', { ...exact, actualHex: undefined, status: 'pending' })];
  const html = renderToStaticMarkup(createElement(Component, { transactions: rows, entries: [{ id: 1 }, { id: 2 }], following: true, theme: testTheme }));
  assert.equal((html.match(/>PASS</g) || []).length, 1);
  assert.equal((html.match(/>FAIL</g) || []).length, 1);
  assert.match(html, /5 秒内未收到唯一关联回复/); assert.match(html, /同码请求无法唯一关联/);
  assert.match(html, />无法判定</); assert.match(html, />等待校验</);
  assert.doesNotMatch(html, /<dialog/);
});

test('TCL acceptance does not render a verdict badge before the custom final reply', () => {
  const Component = compileComponents(['SerialTransactionsView'], 'SerialTransactionsView');
  const rule = { kind: 'payload', minBytes: 3, maxBytes: 3, encoding: 'bytes', responseOpcode: 0x7b, status: 'pending' };
  const row = { ...checkedRow(3, 'accepted', rule), commandId: 'custom-example', commandName: 'TCL custom', protocol: 'tcl', rxRecordId: 0, ackRecordId: 2 };
  const html = renderToStaticMarkup(createElement(Component, { transactions: [row], entries: [{ id: 1 }, { id: 2 }], following: true, theme: testTheme }));
  assert.match(html, /设备已接收，等待结果/);
  assert.doesNotMatch(html, />PASS<|>FAIL<|>等待校验</);
  assert.match(html, />ACK1</);
});

test('RS232 diagnostics distinguish zero RX, unrelated RX, ACK-only, and older records without statistics', () => {
  const Component = compileComponents(['SerialTransactionsView'], 'SerialTransactionsView');
  const row = offset => ({ ...checkedRow(offset, 'timeout'), rxRecordId: 0 });
  const rows = [{ ...row(1), observedRxBytes: 0 }, { ...row(2), observedRxBytes: 12 },
    { ...row(3), observedRxBytes: 6, protocol: 'tcl', ackRecordId: 5 }, row(4)];
  const html = renderToStaticMarkup(createElement(Component, { diagnostics: true, transactions: rows,
    entries: [{ id: 1 }, { id: 5 }], following: true, theme: testTheme }));
  assert.match(html, /未收到数据（0 B）/);
  assert.match(html, /收到数据，未匹配回包/);
  assert.match(html, /已接收（ACK），未收到最终回包/);
  assert.match(html, /回包超时 · 无接收统计/);
  assert.match(html, /等待窗口内接收 12 B/);
  assert.doesNotMatch(html, />PASS<|>FAIL</);
});

test('exact check detail compares frame bytes while range detail compares a field value', () => {
  const Detail = compileComponents(['SerialReplyCheckDetails'], 'SerialReplyCheckDetails');
  const visible = item => renderToStaticMarkup(createElement(Detail, { item, theme: testTheme, locale: 'zh-CN',
    record: id => id === 1, onClose() {}, onRecord() {} }));
  const html = visible(checkedRow(3, 'matched', exact));
  assert.match(html, /预期回包/); assert.match(html, /实际回包/);
  assert.match(html, /FE 09 58 42 48 43 4D 44 01 12 01 CF/);
  assert.match(html, /FE 09 58 42 48 43 4D 44 01 12 00 CF/);
  assert.match(html, /首处差异：第 11 字节，预期 01，实际 00/);
  assert.match(html, /disabled=""[^>]*aria-label="查看事务 3 的 RX 原文"/);
  const range = visible(checkedRow(4, 'matched', { kind: 'range', min: 0, max: 100, actualValue: 101, status: 'fail' }));
  assert.match(range, /预期值范围/); assert.match(range, /0–100/);
  assert.match(range, /实际值/); assert.match(range, />101</);
  assert.doesNotMatch(range, /首处差异/);
});

test('payload details show fixed or variable expected shape and the actual bytes without assuming a value', () => {
  const Detail = compileComponents(['SerialReplyCheckDetails'], 'SerialReplyCheckDetails');
  const visible = check => renderToStaticMarkup(createElement(Detail, { item: checkedRow(6, 'matched', check),
    theme: testTheme, locale: 'zh-CN', record: id => id === 2, onClose() {}, onRecord() {} }));
  const timer = { kind: 'payload', minBytes: 3, maxBytes: 3, encoding: 'bytes' };
  const pass = visible({ ...timer, status: 'pass', actualBytes: 3, actualHex: 'FE0B584248434D440237023134CF' });
  assert.match(pass, /预期数据格式/); assert.match(pass, />3 字节</);
  assert.match(pass, /实际回包/); assert.match(pass, /实际数据长度：3 字节/);
  assert.match(pass, /FE 0B 58 42 48 43 4D 44 02 37 02 31 34 CF/);
  assert.match(pass, /此规则只校验数据格式，不判定业务值/);
  assert.match(pass, /aria-label="查看事务 6 的 RX 原文"/);
  const fail = visible({ ...timer, status: 'fail', actualBytes: 2, actualHex: 'FE0A584248434D4402370231CF' });
  assert.match(fail, /实际数据长度：2 字节/); assert.match(fail, /FE 0A 58 42 48 43 4D 44 02 37 02 31 CF/);
  assert.doesNotMatch(fail, /首处差异/);
  const ascii = visible({ kind: 'payload', minBytes: 1, maxBytes: 247, encoding: 'ascii', status: 'pass', actualBytes: 2,
    actualHex: 'FE0A584248434D4402214142CF' });
  assert.match(ascii, /1–247 字节 · 可打印 ASCII/);
  const unverified = visible({ ...timer, status: 'unverified', actualBytes: 3, actualHex: 'FE0B584248434D440237023134CF' });
  assert.match(unverified, /预期数据格式/);
  assert.doesNotMatch(unverified, /实际数据长度|FE 0B/);
});

test('range detail falls back to original reply when the frame fails its width rule', () => {
  const Detail = compileComponents(['SerialReplyCheckDetails'], 'SerialReplyCheckDetails');
  const html = renderToStaticMarkup(createElement(Detail, { item: checkedRow(7, 'matched', {
    kind: 'range', min: 0, max: 100, status: 'fail', actualHex: 'FE0A584248434D4402030102CF',
  }), theme: testTheme, locale: 'zh-CN', record: () => false, onClose() {}, onRecord() {} }));
  assert.match(html, /预期值范围/); assert.match(html, /0–100/);
  assert.match(html, /实际回包/); assert.match(html, /FE 0A 58 42 48 43 4D 44 02 03 01 02 CF/);
  assert.doesNotMatch(html, /实际值/);
});

const mockJsx = (type, props, ...children) => ({ type, props: { ...props, children } });
const findNode = (node, predicate) => {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  for (const child of (node.props.children || []).flat(Infinity)) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
  return null;
};

test('open reply check details never carry over to a different session or re-open when the view becomes active', () => {
  const slots = []; let cursor = 0;
  const Component = compileComponents(['SerialTransactionsView'], 'SerialTransactionsView', {
    jsx: mockJsx, SerialReplyCheckDetails: 'detail',
    useState(value) { const i = cursor++; if (!(i in slots)) slots[i] = value; return [slots[i], next => { slots[i] = next; }]; },
  });
  const item = checkedRow(1, 'matched', exact);
  const render = (row = item, active = true) => { cursor = 0; return Component({ transactions: [row], entries: [], following: true, theme: testTheme, active }); };
  const hasDetail = tree => Boolean(findNode(tree, n => n.type === 'detail'));
  const open = tree => findNode(tree, n => n.type === 'button' && n.props['aria-haspopup'] === 'dialog').props.onClick();
  open(render()); assert.equal(hasDetail(render()), true);
  assert.equal(hasDetail(render({ ...item, sessionId: 'session-b' })), false);
  open(render()); assert.equal(hasDetail(render()), true);
  assert.equal(hasDetail(render(item, false)), false);
  assert.equal(hasDetail(render()), false);
});

test('detail evidence rechecks the original session and closes the modal before moving focus to the original row', () => {
  const calls = []; let available = true;
  const dialog = { open: true, close() { calls.push('close'); this.open = false; } };
  const Detail = compileComponents(['SerialReplyCheckDetails'], 'SerialReplyCheckDetails', { jsx: mockJsx, useRef: () => ({ current: dialog }) });
  const tree = Detail({ item: checkedRow(3, 'matched', exact), locale: 'zh-CN', theme: testTheme,
    record: (id, sessionId) => available && id === 2 && sessionId === 'session-a',
    onClose() { calls.push('hide'); }, onRecord(id, sessionId) { calls.push([id, sessionId]); } });
  const go = findNode(tree, n => n.props['aria-label'] === '查看事务 3 的 RX 原文').props.onClick;
  available = false; go(); assert.deepEqual(calls, []);
  available = true; go(); assert.deepEqual(calls, ['close', 'hide', [2, 'session-a']]);
});
