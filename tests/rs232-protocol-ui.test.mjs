import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { transformSync } from 'rolldown/utils';
import * as protocol from '../src/shared/rs232Protocol.js';
import * as persistence from '../src/shared/rs232ProtocolPreferences.js';
import * as draftHelpers from '../src/shared/rs232ProtocolDraft.js';
import { encodeMessage } from '../src/shared/serialSettings.js';
import { formatHex } from '../src/shared/serialFormat.js';
import { replyLinks } from '../src/shared/trafficRecords.js';
import { trapAppMessageFocus } from '../src/shared/appMessageDialog.js';
import * as protocolMemory from '../src/shared/rs232ProtocolMemory.js';
import * as serialTransactions from '../src/shared/serialTransactions.js';
import { formatAscii } from '../src/shared/serialFormat.js';
import { SERIAL_VIEW_LIMIT } from '../src/shared/serialWorkspace.js';
import { SUPPORTED_LOCALES } from '../src/shared/localeStore.js';
import { completeManualTclHex, previewManualTclHex } from '../src/shared/tclFactoryProtocol.js';
import * as customReplyRules from '../electron/lib/rs232-custom-reply-rule.mjs';
import xbhReplyCoverage from '../electron/lib/rs232-xbh-reply-rules.json' with { type: 'json' };
import tclReplyCoverage from '../electron/lib/rs232-tcl-reply-rules.json' with { type: 'json' };

const pause = () => new Promise(resolve => setTimeout(resolve, 0));
const theme = { card: '', text: '', textMuted: '', input: '', button: { primary: '', secondary: '' } };
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)];
const text = tree => typeof tree === 'string' || typeof tree === 'number' ? String(tree) : !tree || typeof tree !== 'object' ? '' : [tree.props?.children].flat(Infinity).map(text).join(' ');
const find = (h, label) => nodes(h.tree()).find(node => node.type === 'button' && (node.props['aria-label'] === label || text(node).trim() === label));
const region = (h, label) => nodes(h.tree()).find(node => node.props?.['aria-label'] === label);
function environment({ manualFrames = false } = {}) {
  const values = new Map(), writes = [], confirms = [], choices = [], focus = [], timers = new Set();
  const document = { activeElement: null }, previous = { isConnected: true, focus() { document.activeElement = previous; focus.push('previous'); } }; document.activeElement = previous;
  const storage = { fail: false, getItem: key => values.get(key) ?? null, setItem(key, value) { writes.push({ key, value }); if (this.fail) throw Error('quota'); values.set(key, value); } };
  const frames = new Map(); let frameSequence = 0;
  let active, locale = 'zh-CN', sequence = 0;
  const same = (a, b) => a && b && a.length === b.length && a.every((item, index) => Object.is(item, b[index]));
  const hookEffect = kind => (callback, deps) => { const owner = active, index = owner.cursor++, slot = owner.slots[index] || (owner.slots[index] = {}); if (deps && same(slot.deps, deps)) return; slot.deps = deps; owner[kind].push(() => { slot.cleanup?.(); slot.cleanup = callback(); }); };
  const runtime = { console, URL, TextEncoder, Uint8Array, crypto: { randomUUID }, document, Fragment: 'fragment', Suspense: 'Suspense', SelectMenu: 'SelectMenu', lazy: () => ({ lazy: true }),
    xbhReplyCoverage, tclReplyCoverage, localStorage: { getItem: storage.getItem, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) },
    jsx: (type, props, ...children) => ({ type, props: { ...props, children } }), tr: (value, args = {}) => value.replace(/\{(\d+)\}/g, (all, key) => args[key] ?? all), getLocale: () => locale, useLocale: () => locale,
    trapAppMessageFocus, confirmAppMessage: async options => { confirms.push(options); return choices.shift() ?? false; }, encodeMessage, formatHex, formatAscii, completeManualTclHex, previewManualTclHex,
    SERIAL_VIEW_LIMIT, SUPPORTED_LOCALES, ...serialTransactions,
    TrafficTools:'TrafficTools', useTrafficFilter:({entries,transactions})=>({rows:entries,transactions}),
    TrafficRelation:'TrafficRelation',replyLinks, useTrafficHeight:()=>308,
    isDarkTheme: value => value?.isDark === true,
    ...Object.fromEntries(Object.entries(protocol).filter(([, value]) => typeof value === 'function').map(([name, fn]) => [name, (...args) => fn(...args.map(arg => structuredClone(arg)))])),
    ...Object.fromEntries(Object.entries(draftHelpers).filter(([, value]) => typeof value === 'function')),
    ...Object.fromEntries(Object.entries(customReplyRules).filter(([, value]) => typeof value === 'function').map(([name, fn]) => [name, (...args) => fn(...args.map(arg => structuredClone(arg)))])),
    prepareProtocolCommandDraft: draft => draftHelpers.prepareProtocolCommandDraft(structuredClone(draft)),
    ...Object.fromEntries(Object.entries(protocolMemory).filter(([, value]) => typeof value === 'function').map(([name, fn]) => [name, (...args) => fn(...args.map(arg => structuredClone(arg)))])),
    useRs232ProtocolMemory() { return { value: protocolMemory.readRs232Memory(storage), error: '', update(change) { try { protocolMemory.writeRs232Memory(structuredClone(change(protocolMemory.readRs232Memory(storage))), storage); return true; } catch { return false; } } }; },
    defaultProtocolPreferences: persistence.defaultProtocolPreferences, readProtocolPreferences: () => persistence.readProtocolPreferences(storage), saveProtocolPreferences: value => persistence.saveProtocolPreferences(structuredClone(value), storage),
    upsertProtocolCommand: (value, command) => persistence.upsertProtocolCommand(structuredClone(value), structuredClone(command)), removeProtocolCommand: (value, id) => persistence.removeProtocolCommand(structuredClone(value), id), restoreProtocolCommand: (value, id) => persistence.restoreProtocolCommand(structuredClone(value), id),
    setTimeout(callback, delay) { const timer = setTimeout(callback, delay); timers.add(timer); return timer; }, clearTimeout,
    requestAnimationFrame(callback) { const id = ++frameSequence; frames.set(id, callback); if (!manualFrames) { const timer = setTimeout(() => { const value = frames.get(id); frames.delete(id); value?.(0); }, 0); timers.add(timer); } return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    useState(value) { const owner = active, index = owner.cursor++; if (!owner.slots[index]) { const slot = { value: typeof value === 'function' ? value() : value }; slot.set = update => { const next = typeof update === 'function' ? update(slot.value) : update; if (!Object.is(next, slot.value)) { slot.value = next; owner.changed = true; } }; owner.slots[index] = slot; } return [owner.slots[index].value, owner.slots[index].set]; },
    useRef(value) { const owner = active, index = owner.cursor++; return owner.slots[index] || (owner.slots[index] = { current: value }); },
    useId() { const owner = active, index = owner.cursor++; return owner.slots[index] || (owner.slots[index] = 'serial-ui-' + owner.id + '-' + index); },
    useMemo(callback, deps) { const owner = active, index = owner.cursor++, slot = owner.slots[index]; if (slot && same(slot.deps, deps)) return slot.value; const value = callback(); owner.slots[index] = { deps, value }; return value; },
    useCallback(callback, deps) { const owner = active, index = owner.cursor++, slot = owner.slots[index]; if (slot && same(slot.deps, deps)) return slot.value; owner.slots[index] = { deps, value: callback }; return callback; },
    useEffect: hookEffect('effects'), useLayoutEffect: hookEffect('layouts'),
  };
  for (const name of ['AlertTriangle', 'ArrowDownToLine', 'Calculator', 'Code2', 'Copy', 'List', 'Pause', 'Pencil', 'Play', 'Plug', 'Plus', 'RotateCcw', 'Search', 'Trash2', 'X', 'Save', 'ChevronDown', 'Clock', 'Send', 'ShieldCheck', 'Star']) runtime[name] = 'icon';
  const context = vm.createContext(runtime), components = {};
  const recordHook = fs.readFileSync(new URL('../src/shared/useSerialRecordView.js', import.meta.url), 'utf8').replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
  runtime.useSerialRecordView = vm.runInContext(recordHook + '\nuseSerialRecordView', context);
  runtime.ResultActionsMenu = 'ResultActionsMenu';
  runtime.SerialFavorites = 'SerialFavorites';
  runtime.TimedSend = 'TimedSend';
  for (const name of ['Rs232ProtocolParametersEditor', 'Rs232ReplyRuleEditor', 'Rs232ProtocolCommandEditor', 'Rs232ProtocolPanel', 'TclFrameDialog', 'SerialSendPanel', 'SerialSchemeControls', 'SerialRecordTabs', 'SerialTransactionsView', 'SerialDataView']) {
    const source = fs.readFileSync(new URL('../src/components/' + name + '.jsx', import.meta.url), 'utf8').replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
    components[name] = vm.runInContext('(function(){' + transformSync(name + '.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx', pragmaFrag: 'Fragment' } }).code + ';return ' + name + ';})()', context); runtime[name] = components[name];
  }
  const owners = [];
  function mount(name, props) {
    const owner = { id: ++sequence, cursor: 0, slots: [], effects: [], layouts: [], changed: true, tree: null, props, elements: new Map() }; owners.push(owner);
    const target = kind => {
      const node = nodes(owner.tree).find(item => kind === 'title' ? item.props?.['data-protocol-command-title'] : item.type === 'input' && item.props?.['aria-label']);
      if (!node) return null;
      if (!owner.elements.has(kind)) { const element = { kind, getClientRects: () => [1], scrollIntoView() {}, focus() { document.activeElement = element; focus.push(kind); } }; owner.elements.set(kind, element); }
      return owner.elements.get(kind);
    };
    const render = () => { active = owner; owner.cursor = 0; owner.tree = components[name](owner.props);
      for (const node of nodes(owner.tree)) if (node.props.ref && !node.props.ref.current) node.props.ref.current = node.type === 'dialog' ? { ownerDocument: document, open: false, showModal() { this.open = true; }, close() { this.open = false; }, contains(element) { return [...owner.elements.values()].includes(element); }, querySelector(selector) { return target(selector === '[data-protocol-command-title]' ? 'title' : 'search'); } } : { focus() { document.activeElement = this; focus.push(node.type); }, scrollIntoView() {}, querySelector(selector) {
        const id = Number(selector.match(/data-serial-entry-id="(\d+)"/)?.[1]);
        return nodes(owner.tree).some(row => row.props?.['data-serial-entry-id'] === id) ? { focus: () => focus.push(id) } : null;
      } };
      for (const callback of owner.layouts.splice(0)) callback(); return owner.tree; };
    const drain = async () => { for (let index = 0; index < 20; index++) { owner.changed = false; render(); for (const callback of owner.effects.splice(0)) callback(); await pause(); if (!owner.changed) { render(); return; } } throw Error('RS232 component fixture did not settle'); };
    return { render, drain, tree: () => owner.tree, setProps(value) { owner.props = { ...owner.props, ...value }; }, dispose() { for (const slot of owner.slots) slot?.cleanup?.(); } };
  }
  return { mount, storage, values, writes, confirms, choices, focus, document, setLocale(value) { locale = value; }, queuedFrames: () => [...frames.values()], flushFrames() { const callbacks = [...frames.values()]; frames.clear(); for (const callback of callbacks) callback(0); }, focusOutside() { previous.focus(); }, dispose() { for (const owner of owners) for (const slot of owner.slots) slot?.cleanup?.(); for (const timer of timers) clearTimeout(timer); frames.clear(); } };
}
const editorNode = h => nodes(h.tree()).find(node => typeof node.type === 'function' && node.type.name === 'Rs232ProtocolCommandEditor');
const command = (h, id) => nodes(h.tree()).find(node => node.type === 'button' && node.props.onClick && text(node).includes(protocol.getProtocolDisplayName(protocol.listProtocolCommands().find(item => item.id === id))));

test('custom reply editor is optional; a recent RX fills only the trial sample, which never persists', async t => {
  const e = environment(); t.after(e.dispose);
  const template = 'FE 08 58 42 48 43 4D 44 02 70 CF';
  const expected = 'FE 09 58 42 48 43 4D 44 02 70 14 CF';
  const initial = { id: 'custom-10000000-0000-4000-8000-000000000000', template, name: 'Fixture command', category: 'Fixture', note: '', reviewed: true };
  const saved = [], editor = e.mount('Rs232ProtocolCommandEditor', { initial, theme, isDark: false, replyCheckEnabled: true,
    replySamples: [{ id: 9, time: 1700000000000, hex: expected.replaceAll(' ', '') }], onSave: next => saved.push(structuredClone(next)) });
  await editor.drain();
  const cardProps = () => nodes(editor.tree()).find(node => node.type?.name === 'Rs232ReplyRuleEditor').props;
  const card = e.mount('Rs232ReplyRuleEditor', cardProps()); await card.drain();
  const sync = async () => { await editor.drain(); card.setProps(cardProps()); await card.drain(); };
  const input = label => nodes(card.tree()).find(node => node.type === 'label' && text(node).includes(label));
  const control = (label, type) => nodes(input(label)).find(node => node.type === type);
  const verdict = () => nodes(card.tree()).find(node => node.props?.['data-reply-trial-status'])?.props['data-reply-trial-status'];
  assert.equal(control('开启回包校验', 'input').props.checked, false);
  assert.equal(find(card, '试判'), undefined);
  control('开启回包校验', 'input').props.onChange({ target: { checked: true } }); await sync();
  assert.equal(find(card, '试判').props.disabled, true);
  nodes(card.tree()).find(node => node.props?.ariaLabel === '最近 RX').props.onChange('9'); await card.drain();
  assert.equal(control('样例回包', 'textarea').props.value, expected);
  assert.equal(control('预期回包', 'textarea').props.value, '');
  assert.equal(verdict(), undefined);
  control('预期回包', 'textarea').props.onChange({ target: { value: expected } }); await sync();
  find(card, '试判').props.onClick(); await card.drain(); assert.equal(verdict(), 'pass');
  control('样例回包', 'textarea').props.onChange({ target: { value: expected.replace('70 14', '70 15') } }); await card.drain();
  assert.equal(verdict(), undefined);
  find(card, '试判').props.onClick(); await card.drain(); assert.equal(verdict(), 'fail');
  control('样例回包', 'textarea').props.onChange({ target: { value: expected.replace('02 70', '02 71') } }); await card.drain();
  find(card, '试判').props.onClick(); await card.drain(); assert.equal(verdict(), 'unverified');
  await find(editor, '保存命令').props.onClick(); await editor.drain();
  assert.deepEqual(saved[0].replyCheck, { kind: 'exact', expectedHex: expected.replaceAll(' ', '') });
  assert.deepEqual(Object.keys(saved[0]).sort(), [...Object.keys(initial), 'replyCheck'].sort());
  assert.equal(saved[0].reviewed, true, 'rule editing does not change send-template review');
  find(card, '单字节范围').props.onClick(); await sync(); assert.equal(verdict(), undefined);
});

test('non-RS232 editor entry hides rule controls, unsupported templates cannot enable a rule', async t => {
  const e = environment(); t.after(e.dispose);
  const initial = { id: 'custom-20000000-0000-4000-8000-000000000000', template: 'AA FE LH LL ED 02 CRC1 CRC2', name: 'Fixture command', category: 'TCL', note: '', reviewed: true };
  const editor = e.mount('Rs232ProtocolCommandEditor', { initial, theme, onSave() {} }); await editor.drain();
  const card = () => nodes(editor.tree()).find(node => node.type?.name === 'Rs232ReplyRuleEditor');
  assert.equal(card(), undefined);
  editor.setProps({ replyCheckEnabled: true }); await editor.drain();
  const rulePanel = e.mount('Rs232ReplyRuleEditor', card().props); await rulePanel.drain();
  assert.equal(nodes(rulePanel.tree()).find(node => node.type === 'input').props.disabled, true);
  assert.match(text(rulePanel.tree()), /仅支持同组同码的 XBHCMD/);
});

function tclTestReply(opcode, ...payload) {
  const bytes = [0xab, 5 + payload.length, opcode, ...payload];
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return [...bytes, crc >>> 8, crc & 0xff].map(byte => byte.toString(16).padStart(2, '0')).join(' ');
}

test('TCL rule editor separates ACK from offline final replies and saves only a validated rule', async t => {
  const e = environment(); t.after(e.dispose);
  const initial = { id: 'custom-30000000-0000-4000-8000-000000000000', template: 'AA LL 10 01 CRC1 CRC2', name: 'TCL fixture', category: 'TCL', note: '', reviewed: true };
  const ack = tclTestReply(0x0a), completion = tclTestReply(0x0b), final = tclTestReply(0x7b, 0x35);
  const saved = [], editor = e.mount('Rs232ProtocolCommandEditor', { initial, theme, replyCheckEnabled: true,
    replySamples: [ack, completion, final, 'FE 09 58 42 48 43 4D 44 02 70 14 CF'].map((hex, index) => ({ id: index + 1, hex: hex.replaceAll(' ', '') })),
    onSave: next => saved.push(structuredClone(next)) });
  await editor.drain();
  const cardProps = () => nodes(editor.tree()).find(node => node.type?.name === 'Rs232ReplyRuleEditor').props;
  const card = e.mount('Rs232ReplyRuleEditor', cardProps()); await card.drain();
  const sync = async () => { await editor.drain(); card.setProps(cardProps()); await card.drain(); };
  const control = (label, type) => nodes(nodes(card.tree()).find(node => node.type === 'label' && text(node).includes(label))).find(node => node.type === type);
  const update = (node, value) => node.props.onChange({ target: { value } });
  const verdict = () => nodes(card.tree()).find(node => node.props?.['data-reply-trial-status'])?.props['data-reply-trial-status'];

  const enable = control('开启回包校验', 'input');
  assert.equal(enable.props.disabled, false);
  assert.match(text(card.tree()), /ACK.*最终回包/);
  enable.props.onChange({ target: { checked: true } }); await sync();
  assert.equal(control('最终回包指令码', 'input'), undefined, 'exact mode derives the opcode from the expected frame');
  const recent = nodes(card.tree()).find(node => node.props?.ariaLabel === '最近 RX');
  assert.deepEqual(Array.from(recent.props.options, option => option.value), ['3'], 'only eligible TCL final RX samples are offered');
  recent.props.onChange('3'); await card.drain();
  update(control('预期回包', 'textarea'), ack); await sync();
  assert.equal(find(card, '试判').props.disabled, true, 'ACK is not a valid expected final frame');
  update(control('预期回包', 'textarea'), final); await sync();
  find(card, '试判').props.onClick(); await card.drain(); assert.equal(verdict(), 'pass');
  update(control('样例回包', 'textarea'), ack); await card.drain();
  find(card, '试判').props.onClick(); await card.drain(); assert.equal(verdict(), 'unverified');

  find(card, '数据长度').props.onClick(); await sync();
  update(control('样例回包', 'textarea'), final); await card.drain();
  assert.equal(find(card, '试判').props.disabled, true);
  update(control('最终回包指令码', 'input'), '7'); await sync();
  assert.equal(control('最终回包指令码', 'input').props.value, '7');
  assert.equal(find(card, '试判').props.disabled, true);
  update(control('最终回包指令码', 'input'), '0a'); await sync();
  assert.equal(find(card, '试判').props.disabled, true, 'reserved ACK opcode cannot be used for a width check');
  update(control('最终回包指令码', 'input'), '7b'); await sync();
  assert.equal(control('最终回包指令码', 'input').props.value, '7B');
  find(card, '试判').props.onClick(); await card.drain(); assert.equal(verdict(), 'pass');
  update(control('样例回包', 'textarea'), tclTestReply(0x7b, 0x35, 0x35)); await card.drain();
  find(card, '试判').props.onClick(); await card.drain(); assert.equal(verdict(), 'fail');
  await find(editor, '保存命令').props.onClick(); await editor.drain();
  assert.deepEqual(saved[0].replyCheck, { kind: 'payload', minBytes: 1, maxBytes: 1, encoding: 'bytes', responseOpcode: 0x7b });
  assert.deepEqual(Object.keys(saved[0]).sort(), [...Object.keys(initial), 'replyCheck'].sort());
});

test('RS232 desk starts with raw traffic; selecting a receipt opens and focuses its exact HEX row without following', async t => {
  const e = environment(); t.after(e.dispose);
  const entries = Array.from({ length: 35 }, (_, index) => {
    const id = index + 1;
    const hex = id === 3 ? 'ab050adf4e' : '02';
    return { id, sessionId: 'serial-a', direction: 'RX', kind: 'frame', protocol: 'ab', time: 1700000000000, path: 'COM_TEST_ONLY', bytes: hex.length / 2, hex, text: 'decoded' };
  });
  const [ackRow] = entries.filter(entry => entry.id === 3);
  let changes = 0;
  const raw = e.mount('SerialDataView', { theme, receiveMode: 'text', following: true,
    snapshot: { sessionId: 'serial-a', entries, rxBytes: 41, txBytes: 6, transactions: [{ id: 1, sessionId: 'serial-a', protocol: 'tcl', commandId: 'tcl-007',
      status: 'accepted', txRecordId: 1, ackRecordId: 3, requestAt: 1700000000000 }] },
    onFollowing(value) { if (!value) changes++; raw.setProps({ following: value }); },
    onSave() { assert.fail('locating a record must not save or transmit'); },
  });
  await raw.drain();
  const component = name => nodes(raw.tree()).find(node => node.type?.name === name);
  const tabs = e.mount('SerialRecordTabs', component('SerialRecordTabs').props); await tabs.drain();
  assert.equal(find(tabs, '原始收发').props['aria-pressed'], true);
  assert.ok(region(raw, '串口收发记录'));
  assert.equal(component('SerialTransactionsView'), undefined);
  assert.equal(nodes(raw.tree()).some(item => item.props?.['data-serial-entry-id'] === 3), false, 'old row is outside the initial viewport');
  nodes(tabs.tree()).find(node => node.type === 'button' && text(node).startsWith('命令响应')).props.onClick(); await raw.drain();
  assert.equal(region(raw, '串口收发记录'), undefined);
  const reply = e.mount('SerialTransactionsView', component('SerialTransactionsView').props);
  await reply.drain();
  assert.match(text(reply.tree()), /设备已接收，等待结果/);
  const locate = find(reply, '查看事务 1 的 ACK1 原文').props.onClick;
  locate();
  await raw.drain();
  assert.equal(changes, 1);
  const target = nodes(raw.tree()).find(item => item.props?.['data-serial-entry-id'] === 3);
  assert.equal(target.props['aria-current'], 'true');
  assert.match(text(target), new RegExp(formatHex(ackRow.hex), 'i'));
  assert.match(text(raw.tree()), /已定位到原始记录 3（HEX）/);
  assert.equal(e.focus.at(-1), 3);
  assert.equal(component('SerialTransactionsView'), undefined);
  raw.setProps({ snapshot: { sessionId: 'serial-b', entries: [{ ...ackRow, sessionId: 'serial-b' }], rxBytes: 5, txBytes: 0, transactions: [] } });
  await raw.drain(); locate(); await raw.drain();
  assert.equal(nodes(raw.tree()).find(item => item.props?.['data-serial-entry-id'] === 3).props['aria-current'], undefined);
});

test('raw traffic labels only the matched RX in its own session; evidence view keeps its verdict', async t => {
  const e = environment(); t.after(e.dispose);
  const entries = Array.from({ length: 9 }, (_, index) => ({ id: index + 1, sessionId: index === 4 ? 'serial-b' : 'serial-a',
    direction: index === 0 ? 'TX' : 'RX', kind: 'frame', protocol: 'xbh', time: 1700000000000,
    path: 'COM_TEST_ONLY', bytes: 1, hex: '01', text: '' }));
  const checked = (id, rxRecordId, verdict, change = {}) => ({ id, sessionId: 'serial-a', commandId: 'lango-076', status: 'matched',
    writeState: 'written', requestAt: 1700000000000, txRecordId: 1, rxRecordId, replyCheck: { kind: 'exact', status: verdict }, ...change });
  const transactions = [checked(1, 1, 'pass'), checked(2, 2, 'pass'), checked(3, 3, 'fail'), checked(4, 5, 'pass'),
    checked(5, 6, 'unverified'), checked(6, 7, 'fail', { status: 'timeout' }), checked(7, 8, 'pass', { writeState: 'failed' }), checked(8, 9, 'pending')];
  const snapshot = { sessionId: 'serial-a', entries, transactions, rxBytes: 8, txBytes: 1 };
  const raw = e.mount('SerialDataView', { theme, receiveMode: 'hex', following: false, snapshot });
  const row = id => nodes(raw.tree()).find(node => node.props?.['data-serial-entry-id'] === id);
  const badge = id => nodes(row(id)).find(node => node.props?.['data-serial-rx-check-status']);
  await raw.drain();
  assert.ok(entries.every(entry => row(entry.id)), 'fixture must display all raw rows');
  assert.equal(badge(2)?.props['data-serial-rx-check-status'], 'pass'); assert.match(text(badge(2)), /PASS/);
  assert.equal(badge(3)?.props['data-serial-rx-check-status'], 'fail'); assert.match(text(badge(3)), /FAIL/);
  for (const id of [1, 4, 5, 6, 7, 8, 9]) assert.equal(badge(id), undefined, `unexpected RX verdict on record ${id}`);

  raw.setProps({ snapshot: { ...snapshot, transactions: transactions.filter(item => item.rxRecordId !== 2) } });
  await raw.drain(); assert.equal(badge(2), undefined); assert.equal(badge(3)?.props['data-serial-rx-check-status'], 'fail');

  const tabs = e.mount('SerialRecordTabs', nodes(raw.tree()).find(node => node.type?.name === 'SerialRecordTabs').props); await tabs.drain();
  nodes(tabs.tree()).find(node => node.type === 'button' && text(node).startsWith('命令响应')).props.onClick(); await raw.drain();
  const response = e.mount('SerialTransactionsView', nodes(raw.tree()).find(node => node.type?.name === 'SerialTransactionsView').props); await response.drain();
  const fail = nodes(response.tree()).find(node => node.props?.['data-serial-transaction-id'] === 3);
  assert.equal(fail.props['data-serial-reply-check-status'], 'fail'); assert.match(text(fail), /FAIL/);
});

test('raw view annotates only written timed-out TX records in their original session', async t => {
  const e = environment(); t.after(e.dispose);
  const entries = Array.from({ length: 7 }, (_, index) => ({ id: index + 1, sessionId: index === 3 ? 'serial-b' : 'serial-a',
    direction: index === 6 ? 'RX' : 'TX', time: 1700000000000, path: 'COM_TEST_ONLY', bytes: 1, hex: '01' }));
  const entry = (txRecordId, overrides = {}) => ({ id: txRecordId, txRecordId, status: 'timeout', writeState: 'written', sessionId: 'serial-a', ...overrides });
  const transactions = [entry(1), entry(2, { protocol: 'tcl', commandId: 'tcl-007', ackRecordId: 7 }),
    entry(3, { protocol: 'tcl', commandId: 'tcl-001', ackRecordId: 7, status: 'acknowledged' }), entry(4),
    entry(5, { writeState: 'failed' }), entry(6, { protocol: 'tcl', commandId: 'tcl-007', observedRxBytes: 1 })];
  const raw = e.mount('SerialDataView', { theme, receiveMode: 'hex', following: false, snapshot: { sessionId: 'serial-a', entries, transactions, rxBytes: 1, txBytes: 6 } });
  await raw.drain();
  const row = id => nodes(raw.tree()).find(node => node.props?.['data-serial-entry-id'] === id);
  const badge = id => nodes(row(id)).find(node => node.props?.['data-serial-tx-timeout']);
  for (const [id, label] of [[1, '回包超时 · 无接收统计'], [2, '已接收（ACK），未收到最终回包'], [6, '收到数据，未匹配回包']]) {
    assert.equal(text(badge(id)), label);
    assert.ok(row(id).props['aria-label'].includes(label));
    const rowNodes = nodes(row(id));
    assert.ok(rowNodes.indexOf(badge(id)) > rowNodes.findIndex(node => node.props?.className?.includes('font-mono')));
  }
  for (const id of [3, 4, 5, 7]) assert.equal(badge(id), undefined);
  assert.match(text(row(3)), /已接收（ACK）/);
  assert.equal(nodes(raw.tree()).filter(node => node.props?.['data-serial-entry-id']).length, entries.length, 'no counterfeit RX records');
  assert.doesNotMatch(text(raw.tree()), /FAIL/);
});

test('actual protocol callbacks restore safe parameters in the same scheme only and never invoke onUse', async t => {
  const e = environment(); t.after(e.dispose); let sends = 0;
  const props = { theme, isDark: false, memoryScope: { workspace: 'rs232', schemeId: 'a' }, onClose() {}, onUse: () => sends++ };
  const h = e.mount('Rs232ProtocolPanel', props); await h.drain(); await command(h, 'lango-042').props.onClick(); await h.drain();
  const input = nodes(region(h, '协议命令详情')).find(node => node.type === 'input'); input.props.onChange({ target: { value: '50' } }); await h.drain();
  const next = e.mount('Rs232ProtocolPanel', props); await next.drain();
  assert.equal(nodes(region(next, '协议命令详情')).find(node => node.type === 'input').props.value, 50);
  const other = e.mount('Rs232ProtocolPanel', { ...props, memoryScope: { workspace: 'rs232', schemeId: 'b' } }); await other.drain();
  assert.match(text(other.tree()), /获取电源状态/); assert.equal(sends, 0);
  e.choices.push(false); await find(next, '清除操作记忆').props.onClick(); await next.drain();
  assert.equal(nodes(region(next, '协议命令详情')).find(node => node.type === 'input').props.value, 50);
  e.choices.push(true); await find(next, '清除操作记忆').props.onClick(); await next.drain(); assert.equal(sends, 0);
  assert.equal(protocolMemory.readRs232Memory(e.storage).scopes.some(item => item.schemeId === 'a'), false);
});

test('actual panel previews fixed/parameter frames and never invokes a serial send while selecting', async t => {
  const e = environment(), used = []; t.after(e.dispose); const h = e.mount('Rs232ProtocolPanel', { theme, isDark: false, onClose() {}, onUse: async frame => { used.push(structuredClone(frame)); return false; } }); await h.drain();
  assert.match(text(h.tree()), /FE 08 58 42 48 43 4D 44 02 08 CF/); assert.equal(used.length, 0);
  command(h, 'lango-042').props.onClick(); await h.drain(); assert.equal(find(h, '填入发送区').props.disabled, true);
  const parameter = nodes(region(h, '协议命令详情')).find(node => node.type === 'input'); parameter.props.onChange({ target: { value: '101' } }); await h.drain(); assert.equal(find(h, '填入发送区').props.disabled, true);
  parameter.props.onChange({ target: { value: '50' } }); await h.drain(); assert.equal(find(h, '填入发送区').props.disabled, false); assert.equal(used.length, 0);
  await find(h, '填入发送区').props.onClick(); assert.equal(used.length, 1); assert.equal(used[0].bytes.at(-1), 0xcf);
  for (const id of ['lango-045', 'lango-report-1']) { command(h, id).props.onClick(); await h.drain(); assert.equal(find(h, '填入发送区').props.disabled, true); }
  await command(h, 'lango-107').props.onClick(); await h.drain(); assert.match(text(region(h, '协议命令详情')), /模拟外设输入/); assert.equal(used.length, 1);
});

test('clear search returns focus and restores only the current category list, retaining the selected command', async t => {
  const e = environment(); t.after(e.dispose);
  const h = e.mount('Rs232ProtocolPanel', { theme, onClose() {}, onUse: () => assert.fail('Search must not use a frame') });
  const search = () => nodes(h.tree()).find(node => node.type === 'input' && node.props['aria-label'] === '搜索协议功能');
  const picker = () => nodes(h.tree()).find(node => node.type === 'SelectMenu' && node.props.ariaLabel === '协议分类');
  await h.drain();
  assert.equal(find(h, '清空搜索'), undefined);
  picker().props.onChange('TCL 厂测协议'); await h.drain();
  search().props.onChange({ target: { value: 'GAMMA文件抄写' } }); await h.drain();
  await command(h, 'tcl-044').props.onClick(); await h.drain();
  assert.equal(command(h, 'tcl-032'), undefined);
  const writes = e.writes.length;
  find(h, '清空搜索').props.onClick(); await h.drain();
  assert.equal(search().props.value, '');
  assert.equal(find(h, '清空搜索'), undefined);
  assert.equal(picker().props.value, 'TCL 厂测协议');
  assert.ok(command(h, 'tcl-032'));
  assert.equal(command(h, 'lango-005'), undefined);
  assert.match(text(region(h, '协议命令详情')), /GAMMA文件抄写/);
  assert.equal(e.focus.at(-1), 'input');
  assert.equal(e.writes.length, writes);
});

test('protocol search survives close, a different connection scheme and memory reset; manual clear survives reopening', async t => {
  const e = environment(); t.after(e.dispose);
  const mount = (workspace, schemeId) => e.mount('Rs232ProtocolPanel', { theme, replySamples: [], memoryScope: { workspace, schemeId }, onClose() {}, onUse: () => assert.fail('Search must not send or fill') });
  const search = h => nodes(h.tree()).find(node => node.type === 'input' && node.props['aria-label'] === '搜索协议功能');
  const first = mount('rs232', 'a'); await first.drain();
  search(first).props.onChange({ target: { value: '设置音量' } }); await first.drain();
  await find(first, '关闭').props.onClick(); first.dispose();
  const second = mount('rs232', 'b'); await second.drain();
  assert.equal(search(second).props.value, '设置音量');
  assert.match(text(command(second, 'lango-042')), /自动回包校验/);
  assert.equal(command(second, 'lango-005'), undefined);
  e.choices.push(true); await find(second, '清除操作记忆').props.onClick(); await second.drain();
  assert.equal(search(second).props.value, '设置音量');
  const ip = mount('ip-control', 'b'); await ip.drain(); assert.equal(search(ip).props.value, '');
  find(second, '清空搜索').props.onClick(); await second.drain(); second.dispose();
  const third = mount('rs232', 'b'); await third.drain(); assert.equal(search(third).props.value, '');
  assert.ok(command(third, 'lango-005'));
});
test('the single TCL category exposes read-only ACK references and warns on hazardous commands', async t => {
  const e = environment(); t.after(e.dispose); let fills = 0;
  const h = e.mount('Rs232ProtocolPanel', { theme, onClose() {}, onUse: async () => { fills++; return true; } }); await h.drain();
  const catalog = protocol.listProtocolCommands();
  const reference = catalog.find(item => item.id === 'tcl-021');
  e.setLocale('en-US'); await h.drain();
  const categories = nodes(h.tree()).find(node => node.type === 'SelectMenu' && node.props.ariaLabel === '协议分类');
  assert.deepEqual(structuredClone(categories.props.options.filter(item => item.value === reference.category)), [
    { value: reference.category, label: 'TCL factory test protocol' },
  ]);
  categories.props.onChange(reference.category); await h.drain();
  const choose = async id => { await nodes(h.tree()).find(node => node.type === 'button' && node.props.key === id).props.onClick(); await h.drain(); };
  await choose('tcl-021');
  const detail = text(region(h, '协议命令详情'));
  assert.ok(detail.includes(reference.ack1) && detail.includes(reference.ack2));
  assert.match(detail, /设备应答参考.*ACK1.*ACK2/s);
  assert.match(detail, /接收确认与执行完成是两种不同的应答/s);
  assert.match(detail, /执行完成参考\s+AB 05 0B CF 6F/s);
  assert.match(detail, /TCL 帧包含 CRC/);
  assert.doesNotMatch(detail, /115200 \/ 8N1|无 CRC/);
  await choose('tcl-022');
  assert.match(text(region(h, '协议命令详情')), /可能更改设备状态或数据/);
  assert.equal(fills, 0);
});

test('TCL HEX input reports exact whole-byte bounds, previews without persisting, and only fills explicitly', async t => {
  const e = environment(), used = []; t.after(e.dispose);
  const base = protocol.listProtocolCommands().find(item => item.id === 'tcl-044');
  const { id, name, category, template, note } = base;
  persistence.saveProtocolPreferences(persistence.upsertProtocolCommand(persistence.defaultProtocolPreferences(),
    { id, name, category, template, note, reviewed: true }), e.storage);
  const h = e.mount('Rs232ProtocolPanel', { theme, onClose() {}, onUse: async frame => { used.push(frame); return true; } }); await h.drain();
  await nodes(h.tree()).find(node => node.type === 'button' && node.props.key === id).props.onClick(); await h.drain();
  const input = () => nodes(region(h, '协议命令详情')).find(node => node.type === 'textarea');
  const edit = async value => { input().props.onChange({ target: { value } }); await h.drain(); };
  assert.equal(input().props.maxLength, 262108);
  const writes = e.writes.length;
  await edit('A A' + ' AB'.repeat(255));
  assert.equal(input().props['aria-invalid'], true);
  assert.equal(find(h, '填入发送区').props.disabled, true);
  await edit('AB'.repeat(255));
  assert.match(text(region(h, '协议命令详情')), /已输入 255 字节 · 允许 256–65527 字节/);
  assert.equal(find(h, '填入发送区').props.disabled, true);
  await edit('AB'.repeat(65528));
  assert.match(text(region(h, '协议命令详情')), /已输入 65528 字节 · 允许 256–65527 字节/);
  assert.equal(find(h, '填入发送区').props.disabled, true);
  await edit('AB'.repeat(256));
  assert.match(text(region(h, '协议命令详情')), /已输入 256 字节/);
  assert.equal(find(h, '填入发送区').props.disabled, false);
  assert.equal(e.writes.length, writes);
  assert.equal(used.length, 0);
  await find(h, '填入发送区').props.onClick();
  assert.equal(used.length, 1);
  assert.deepEqual([...used[0].bytes.slice(0, 2)], [0xaa, 0xfe]);
});

test('editor distinguishes TCL length and CRC guidance from Lango templates', async t => {
  const e = environment(); t.after(e.dispose);
  const initial = { id: 'custom-' + randomUUID(), name: 'Test', category: 'Custom', template: '', note: '', reviewed: false };
  const h = e.mount('Rs232ProtocolCommandEditor', { initial, theme, onSave() {}, onCancel() {} }); await h.drain();
  assert.match(text(h.tree()), /不会修正写死的长度或追加校验/);
  nodes(h.tree()).find(node => node.type === 'textarea').props.onChange({ target: { value: 'aa LL 19 01 CRC1 CRC2' } });
  await h.drain();
  assert.match(text(h.tree()), /TCL 模板以 AA 开头.*FE LH LL.*CRC1 CRC2/);
});

test('actual dirty editor cannot disappear on close, escape or command switch without a custom confirmation', async t => {
  const e = environment(); t.after(e.dispose); let closes = 0; const h = e.mount('Rs232ProtocolPanel', { theme, onClose: () => closes++, onUse: async () => true }); await h.drain(); find(h, '添加命令').props.onClick(); await h.drain();
  const child = e.mount('Rs232ProtocolCommandEditor', editorNode(h).props); await child.drain(); nodes(child.tree()).find(node => node.type === 'input').props.onChange({ target: { value: 'Unsaved user command' } }); await child.drain();
  await find(h, '关闭协议面板').props.onClick(); await h.drain(); assert.equal(closes, 0); assert.equal(e.confirms.length, 1); assert.ok(editorNode(h));
  await command(h, 'lango-001').props.onClick(); await h.drain(); assert.ok(editorNode(h)); assert.equal(e.confirms.length, 2);
  await h.tree().props.onCancel({ preventDefault() {} }); await h.drain(); assert.equal(closes, 0); assert.equal(e.confirms.length, 3);
  e.choices.push(true); await find(h, '取消编辑')?.props.onClick?.(); if (editorNode(h)) await editorNode(h).props.onCancel(); await h.drain(); assert.equal(editorNode(h), undefined);
});
test('fill success suppresses old-trigger focus restoration after the parent has focused the send textarea', async t => {
  const e = environment(); t.after(e.dispose); let panel;
  const preferences = { sendMode: 'text', lineEnding: 'crlf', favorites: [] }; let draft = 'AT';
  const sender = e.mount('SerialSendPanel', { theme, preferences, draft, connected: true, sending: false, busy: false, history: [], commandsOpen: false, onCommandsOpen() {}, onSend() { assert.fail('Fill must not send'); }, onDraft(value) { draft = value; sender.setProps({ draft }); }, onPreferences(changes) { Object.assign(preferences, changes); sender.setProps({ preferences: { ...preferences } }); return true; } }); await sender.drain();
  find(sender, 'RS232 协议面板').props.onClick(); await sender.drain(); const lazy = nodes(sender.tree()).find(node => node.type?.lazy);
  panel = e.mount('Rs232ProtocolPanel', lazy.props); await panel.drain(); await find(panel, '填入发送区').props.onClick(); await sender.drain(); panel.dispose();
  assert.equal(draft, 'FE 08 58 42 48 43 4D 44 02 08 CF'); assert.equal(e.document.activeElement, nodes(sender.tree()).find(node => node.type === 'textarea').props.ref.current); assert.equal(e.focus.at(-1), 'textarea');
});

test('only a current protocol draft can carry the builtin command ID on explicit serial send', async t => {
  const e = environment(), sends = [], frame = 'FE 08 58 42 48 43 4D 44 01 12 CF'; t.after(e.dispose);
  const previous = { mode: 'hex', content: frame, lineEnding: 'none', time: 1700000000000 };
  let preferences = { sendMode: 'hex', lineEnding: 'none', favorites: [] };
  const sender = e.mount('SerialSendPanel', { theme, preferences, draft: frame, connected: true, sending: false, busy: false,
    commandsOpen: true, onCommandsOpen() {}, history: [previous], onSend: value => sends.push(structuredClone(value)),
    onDraft: draft => sender.setProps({ draft }), onPreferences: changes => { preferences = { ...preferences, ...changes }; sender.setProps({ preferences }); return true; } });
  const area = () => nodes(sender.tree()).find(node => node.type === 'textarea');
  const send = () => area().props.onKeyDown({ key: 'Enter', ctrlKey: true, preventDefault() {} });
  const edit = async value => { area().props.onChange({ target: { value } }); await sender.drain(); };
  const fill = async () => {
    const before = sends.length;
    find(sender, 'RS232 协议面板').props.onClick(); await sender.drain();
    const modal = e.mount('Rs232ProtocolPanel', nodes(sender.tree()).find(node => node.type?.lazy).props); await modal.drain();
    await nodes(modal.tree()).find(node => node.props?.['data-protocol-command-id'] === 'lango-076').props.onClick(); await modal.drain();
    await find(modal, '填入发送区').props.onClick(); await sender.drain(); modal.dispose();
    assert.equal(sends.length, before, 'opening and filling never transmit');
  };
  await sender.drain(); send(); assert.equal(Object.hasOwn(sends.at(-1), 'protocolCommandId'), false, 'typed bytes cannot impersonate the panel');
  await fill(); send(); assert.equal(sends.at(-1).protocolCommandId, 'lango-076');
  await edit(frame.toLowerCase().replaceAll(' ', '  ')); send(); assert.equal(sends.at(-1).protocolCommandId, 'lango-076', 'byte-equivalent formatting preserves provenance');
  await edit(frame.replace('12 CF', '13 CF')); await edit(frame); send(); assert.equal(Object.hasOwn(sends.at(-1), 'protocolCommandId'), false, 'editing away and back cannot resurrect provenance');
  await fill(); nodes(sender.tree()).find(node => node.props?.['data-serial-history-index'] === 0).props.onClick(); await sender.drain();
  send(); assert.equal(Object.hasOwn(sends.at(-1), 'protocolCommandId'), false, 'history with the same bytes is an ordinary send');
  await fill(); find(sender, '清空输入').props.onClick(); await sender.drain(); await edit(frame);
  send(); assert.equal(Object.hasOwn(sends.at(-1), 'protocolCommandId'), false, 'cleared input cannot reclaim provenance');
});

test('custom and locally modified entries never send the builtin origin to the editor', async t => {
  const e = environment(), ids = []; t.after(e.dispose);
  const builtin = protocol.listProtocolCommands().find(command => command.id === 'lango-005');
  const modified = { id: builtin.id, name: builtin.name, category: builtin.category, template: builtin.template, note: 'Edited locally', reviewed: true };
  const custom = { ...modified, id: 'custom-' + randomUUID(), name: 'Local reply check test' };
  const prefs = persistence.upsertProtocolCommand(persistence.upsertProtocolCommand(persistence.defaultProtocolPreferences(), modified), custom);
  e.values.set(persistence.RS232_PROTOCOL_PREFS_KEY, JSON.stringify(prefs));
  const panel = e.mount('Rs232ProtocolPanel', { theme, onClose() {}, onUse: async (_frame, _name, id) => { ids.push(id); return true; } });
  await panel.drain(); await find(panel, '填入发送区').props.onClick(); await panel.drain();
  const customControl = nodes(panel.tree()).find(node => node.type === 'button' && text(node).includes(custom.name));
  await customControl.props.onClick(); await panel.drain(); await find(panel, '填入发送区').props.onClick();
  assert.deepEqual(ids, [undefined, undefined]);
});

test('the immediate fill lock also blocks stale escape, close and selection callbacks until failure settles', async t => {
  const e = environment(); t.after(e.dispose); let resolve, closes = 0, fills = 0;
  const h = e.mount('Rs232ProtocolPanel', { theme, onClose: () => closes++, onUse: () => { fills++; return new Promise(done => { resolve = done; }); } }); await h.drain();
  const fill = find(h, '填入发送区'), close = find(h, '关闭协议面板'), other = command(h, 'lango-001'), escape = h.tree().props.onCancel;
  const pending = fill.props.onClick(); await escape({ preventDefault() {} }); await close.props.onClick(); await other.props.onClick(); await fill.props.onClick(); await h.drain();
  assert.equal(fills, 1); assert.equal(closes, 0); assert.match(text(region(h, '协议命令详情')), /获取电源状态/); assert.equal(find(h, '关闭协议面板').props.disabled, true);
  resolve(false); await pending; await h.drain(); assert.equal(find(h, '关闭协议面板').props.disabled, false); await find(h, '关闭协议面板').props.onClick(); assert.equal(closes, 1); h.dispose(); assert.equal(e.focus.at(-1), 'previous');
});
test('the sender remains locked during runtime-first failure compensation and no stale control can send or replace the draft', async t => {
  const e = environment(); t.after(e.dispose); let finishRollback, sends = 0, draft = 'AT'; const changes = [], edits = [], config = { baudRate: 19200, port: 'SYNTHETIC-NO-PORT' };
  let preferences = { sendMode: 'text', lineEnding: 'crlf', favorites: [], config };
  const h = e.mount('SerialSendPanel', { theme, preferences, draft, connected: true, sending: false, busy: false, commandsOpen: false, onCommandsOpen() {}, history: [], onSend: () => sends++,
    onDraft: value => { edits.push(value); draft = value; h.setProps({ draft }); }, onPreferences: value => { changes.push(structuredClone(value)); preferences = { ...preferences, ...value }; h.setProps({ preferences }); return changes.length === 1 ? false : new Promise(resolve => { finishRollback = resolve; }); } }); await h.drain();
  find(h, 'RS232 协议面板').props.onClick(); await h.drain(); const use = nodes(h.tree()).find(node => node.type?.lazy).props.onUse;
  const send = nodes(h.tree()).find(node => node.type === 'button' && text(node).includes('Ctrl+Enter')), area = nodes(h.tree()).find(node => node.type === 'textarea'), mode = nodes(h.tree()).find(node => node.type === 'SelectMenu' && node.props.id.endsWith('-mode'));
  const pending = use({ hex: 'FE 08 58 42 48 43 4D 44 02 08 CF' }, 'Power query'); send.props.onClick(); area.props.onChange({ target: { value: 'Unwanted overwrite' } }); mode.props.onChange('ascii'); await pause(); await h.drain();
  assert.equal(sends, 0); assert.equal(draft, 'AT'); assert.equal(edits.length, 0); assert.equal(nodes(h.tree()).find(node => node.type === 'textarea').props.disabled, true);
  assert.deepEqual(changes, [{ sendMode: 'hex', lineEnding: 'none' }, { sendMode: 'text', lineEnding: 'crlf' }]); assert.equal(preferences.config, config);
  finishRollback(false); assert.equal(await pending, false); await h.drain(); assert.equal(draft, 'AT'); assert.equal(preferences.sendMode, 'text'); assert.equal(preferences.lineEnding, 'crlf'); assert.equal(sends, 0);
});
test('editing a template invalidates its previous human review; a failed save retains all edits and duplicate save clicks are locked', async t => {
  const e = environment(); t.after(e.dispose); let reject, saves = 0;
  const initial = { id: 'custom-' + randomUUID(), name: 'My command', category: 'My group', template: 'FE 08 58 42 48 43 4D 44 02 08 CF', note: '', reviewed: true };
  const h = e.mount('Rs232ProtocolCommandEditor', { initial, theme, onCancel() {}, onSave: () => { saves++; return new Promise((_resolve, fail) => { reject = fail; }); } }); await h.drain();
  const name = nodes(h.tree()).find(node => node.type === 'input'); name.props.onChange({ target: { value: 'Retain this name' } }); await h.drain(); assert.equal(nodes(h.tree()).find(node => node.props?.type === 'checkbox').props.checked, true);
  nodes(h.tree()).find(node => node.type === 'textarea').props.onChange({ target: { value: 'FE 08 58 42 48 43 4D 44 02 21 CF' } }); await h.drain(); assert.equal(nodes(h.tree()).find(node => node.props?.type === 'checkbox').props.checked, false);
  const save = find(h, '保存命令'), first = save.props.onClick(), second = save.props.onClick(); await h.drain(); assert.equal(saves, 1);
  reject(Error('Synthetic quota failure')); await Promise.all([first, second]); await h.drain(); assert.equal(nodes(h.tree()).find(node => node.type === 'input').props.value, 'Retain this name'); assert.match(text(h.tree()), /Synthetic quota failure/);
});
test('real protocol storage CRUD keeps failed edits, preserves corrupt bytes and can restore a modified or deleted builtin', async t => {
  const e = environment(); t.after(e.dispose); const h = e.mount('Rs232ProtocolPanel', { theme, onClose() {}, onUse: async () => false }); await h.drain();
  await find(h, '编辑').props.onClick(); await h.drain(); const child = e.mount('Rs232ProtocolCommandEditor', editorNode(h).props); await child.drain();
  nodes(child.tree()).find(node => node.type === 'input').props.onChange({ target: { value: 'Literal user label' } }); await child.drain(); e.storage.fail = true;
  await find(child, '保存命令').props.onClick(); await h.drain(); await child.drain(); assert.ok(editorNode(h)); assert.equal(e.values.has(persistence.RS232_PROTOCOL_PREFS_KEY), false); assert.match(text(child.tree()), /保存失败/);
  e.storage.fail = false; await find(child, '保存命令').props.onClick(); await h.drain(); assert.equal(editorNode(h), undefined); assert.equal(persistence.readProtocolPreferences(e.storage).overrides[0].name, 'Literal user label');
  e.choices.push(true); await find(h, '恢复内置原样').props.onClick(); await h.drain(); assert.equal(persistence.readProtocolPreferences(e.storage).overrides.length, 0); assert.match(text(region(h, '协议命令详情')), /获取电源状态/);
  e.choices.push(true); await find(h, '删除').props.onClick(); await h.drain(); assert.deepEqual(persistence.readProtocolPreferences(e.storage).removed, ['lango-005']);
  find(h, '已删除的内置命令（1）').props.onClick(); await h.drain(); e.choices.push(true); await find(h, '获取电源状态').props.onClick(); await h.drain(); assert.deepEqual(persistence.readProtocolPreferences(e.storage).removed, []);
  const corrupt = '{broken original bytes'; e.values.set(persistence.RS232_PROTOCOL_PREFS_KEY, corrupt); const reopened = e.mount('Rs232ProtocolPanel', { theme, onClose() {}, onUse: async () => false }); await reopened.drain();
  await command(reopened, 'lango-001').props.onClick(); await reopened.drain(); assert.match(text(reopened.tree()), /原数据已保留/); assert.equal(e.values.get(persistence.RS232_PROTOCOL_PREFS_KEY), corrupt);
});
test('post-confirmation remove/restore focus waits for commit, preserves inside focus and ignores cancelled late frames', async t => {
  const e = environment({ manualFrames: true }); t.after(e.dispose); const h = e.mount('Rs232ProtocolPanel', { theme, onClose() {}, onUse: async () => false }); await h.drain();
  e.choices.push(true); await find(h, '删除').props.onClick(); await h.drain(); e.focusOutside(); const deletionFrame = e.queuedFrames(); assert.equal(deletionFrame.length, 1); e.flushFrames(); assert.equal(e.document.activeElement.kind, 'search');
  find(h, '已删除的内置命令（1）').props.onClick(); await h.drain(); e.choices.push(true); await find(h, '获取电源状态').props.onClick(); await h.drain();
  e.focusOutside(); const restorationFrame = e.queuedFrames(); assert.equal(restorationFrame.length, 1); e.flushFrames(); assert.equal(e.document.activeElement.kind, 'title');
  e.choices.push(true); await find(h, '删除').props.onClick(); await h.drain(); const search = h.tree().props.ref.current.querySelector('input[aria-label]'); search.focus(); const alreadyInside = e.document.activeElement; e.flushFrames(); assert.equal(e.document.activeElement, alreadyInside, 'An existing user focus is not stolen');
  find(h, '已删除的内置命令（1）').props.onClick(); await h.drain(); e.choices.push(true); await find(h, '获取电源状态').props.onClick(); await h.drain(); const late = e.queuedFrames(); h.dispose(); const before = e.focus.length; for (const callback of late) callback(0); assert.equal(e.focus.length, before, 'A queued callback cannot focus after unmount');
});

test('category picker reuses canonical values and keeps new categories inside the unsaved command draft', async t => {
  const e = environment(); t.after(e.dispose); const saved = [], dirty = [];
  const initial = { id: 'custom-' + randomUUID(), name: 'New command', category: '常用功能', template: 'FE 08 58 42 48 43 4D 44 02 08 CF', note: '', reviewed: false };
  const h = e.mount('Rs232ProtocolCommandEditor', { initial, theme, isDark: false, categoryOptions: [{ value: '常用功能', label: 'Common functions' }, { value: '已有分类', label: 'Existing category' }], onCancel() {}, onDirtyChange: value => dirty.push(value), onSave: value => saved.push(structuredClone(value)) }); await h.drain();
  const category = () => nodes(h.tree()).find(node => node.type === 'SelectMenu' && node.props.ariaLabel === '命令分类');
  assert.ok(category(), 'The category is an accessible picker, not an unstructured text field');
  assert.equal(category().props.options.find(item => item.value === '常用功能').label, 'Common functions');
  category().props.onChange('已有分类'); await h.drain(); assert.equal(category().props.value, '已有分类'); assert.equal(e.writes.length, 0);
  find(h, '新增分类').props.onClick(); await h.drain(); const input = () => nodes(h.tree()).find(node => node.type === 'input' && node.props['aria-label'] === '新分类名称');
  input().props.onChange({ target: { value: '我的现场分类' } }); await h.drain(); assert.equal(find(h, '保存命令').props.disabled, true);
  find(h, '确认分类').props.onClick(); await h.drain(); assert.equal(category().props.value, '我的现场分类'); assert.equal(category().props.options.find(item => item.value === '我的现场分类').label, '我的现场分类'); assert.equal(e.writes.length, 0);
  find(h, '新增分类').props.onClick(); await h.drain(); input().props.onChange({ target: { value: '已有分类' } }); await h.drain(); find(h, '确认分类').props.onClick(); await h.drain();
  assert.equal(category().props.options.filter(item => item.value === '已有分类').length, 1);
  find(h, '新增分类').props.onClick(); await h.drain(); input().props.onChange({ target: { value: 'X'.repeat(41) } }); await h.drain(); find(h, '确认分类').props.onClick(); await h.drain(); assert.match(text(h.tree()), /分类名称/); assert.ok(input());
  input().props.onChange({ target: { value: 'Bad\nCategory' } }); await h.drain(); find(h, '确认分类').props.onClick(); await h.drain(); assert.ok(input());
  find(h, '取消新增分类').props.onClick(); await h.drain(); await find(h, '保存命令').props.onClick(); await h.drain(); assert.equal(saved.length, 1); assert.equal(saved[0].category, '已有分类'); assert.equal(e.writes.length, 0); assert.ok(dirty.includes(true));
});

test('favorite bar fills original COM bytes and line endings with the command fold closed; no automatic send', async t => {
  const e = environment(); t.after(e.dispose);
  const item = { id:'lamp', name:'Lamp', content:'LAMP?', mode:'ascii', lineEnding:'crlf' };
  const drafts = [], preferences = [], sends = [];
  const h = e.mount('SerialSendPanel', { theme, preferences:{sendMode:'hex',lineEnding:'none',favorites:[item]},
    draft:'', connected:true, commandsOpen:false, onDraft:v=>drafts.push(v), onPreferences:v=>preferences.push({...v}),
    history:[], onSend:v=>sends.push(v) });
  await h.drain();
  const bar = nodes(h.tree()).find(node => node.type === 'SerialFavorites');
  assert.equal(bar.props.items[0],item);
  bar.props.onFill(item);
  await h.drain();
  assert.deepEqual(drafts,['LAMP?']);
  assert.deepEqual(preferences,[{sendMode:'ascii',lineEnding:'crlf'}]);
  assert.deepEqual(sends,[]);
  assert.equal(find(h,'命令工具').props['aria-expanded'],false);
  assert.match(text(region(h,'命令回填反馈')), /Lamp/);
});

test('both protocol shortcuts stay visible outside the history fold with no implicit send', async t => {
  const e = environment(); t.after(e.dispose); let sends = 0;
  const previous = { content: '10 20', mode: 'hex', lineEnding: 'none', time: 1700000000000 };
  const h = e.mount('SerialSendPanel', { theme, preferences: { sendMode: 'hex', lineEnding: 'none', favorites: [] }, draft: 'FE 08', onDraft() {}, onPreferences() {}, connected: true, sending: false, busy: false, commandsOpen: false, onCommandsOpen: commandsOpen => h.setProps({ commandsOpen }), history: [previous], onSend: () => sends++ }); await h.drain();
  const toolLabels = ['RS232 协议面板', 'TCL 报文生成器'];
  const assertOneOfEach = () => toolLabels.forEach(label => assert.equal(nodes(h.tree()).filter(node => node.type === 'button' && text(node).trim() === label).length, 1, label));
  assertOneOfEach();
  assert.equal(find(h, '命令工具').props['aria-expanded'], false);
  assert.equal(nodes(h.tree()).some(node => Object.hasOwn(node.props, 'data-serial-history-index')), false);
  const preview = region(h, '实际发送字节预览'); assert.equal(preview.type, 'details'); assert.equal(preview.props.open, undefined);
  find(h, '命令工具').props.onClick(); await h.drain();
  assertOneOfEach();
  const fold = nodes(h.tree()).find(node => node.props.id === find(h, '命令工具').props['aria-controls']);
  assert.ok(nodes(fold).some(node => node.props['data-serial-history-index'] === 0));
  assert.ok(toolLabels.every(label => !nodes(fold).includes(find(h, label))));
  const send = nodes(h.tree()).find(node => node.type === 'button' && text(node).includes('Ctrl+Enter'));
  const row = nodes(h.tree()).find(node => Object.hasOwn(node.props, 'data-serial-send-actions')); assert.ok(row); assert.equal(nodes(row).filter(node => node.type === 'button')[0], find(h, '命令工具')); assert.equal(nodes(row).filter(node => node.type === 'button').at(-1), send);
  find(h, '命令工具').props.onClick(); await h.drain();
  find(h, 'RS232 协议面板').props.onClick(); await h.drain(); assert.equal(sends, 0); assert.ok(nodes(h.tree()).find(node => node.type?.lazy));
  h.setProps({ active: false }); await h.drain();
  assert.equal(nodes(h.tree()).some(node => node.type?.lazy), false);
  assert.equal(nodes(h.tree()).find(node => node.type === 'textarea').props.value, 'FE 08');
  h.setProps({ active: true }); await h.drain();
  assert.equal(nodes(h.tree()).some(node => node.type?.lazy), false, 'returning to this mode must not resurrect the modal');
  assert.equal(sends, 0);
});

test('manual TCL HEX CRC uses one effective message for preview, explicit send, and favorites without changing the input', async t => {
  const e = environment(), sends = [], edits = [], changes = []; t.after(e.dispose);
  const original = 'aa 06 10 01';
  const completed = 'AA 06 10 01 A7 EF';
  const preferences = { sendMode: 'hex', lineEnding: 'none', favorites: [] };
  const h = e.mount('SerialSendPanel', {
    theme, preferences, draft: '', connected: true, sending: false, busy: false, history: [], commandsOpen: true, onCommandsOpen() {},
    onDraft: draft => { edits.push(draft); h.setProps({ draft }); },
    onPreferences: value => { changes.push(structuredClone(value)); return true; },
    onSend: message => sends.push(structuredClone(message)),
  });
  const area = () => nodes(h.tree()).find(node => node.type === 'textarea');
  const crc = () => nodes(h.tree()).find(node => node.type === 'input' && node.props.type === 'checkbox');
  const bytes = () => nodes(region(h, '实际发送字节预览')).find(node => node.type === 'code');
  await h.drain();
  area().props.onChange({ target: { value: original } }); await h.drain();
  assert.deepEqual(edits, [original]);
  assert.deepEqual(sends, []);
  assert.equal(crc().props.checked, true);
  assert.equal(area().props.value, original);
  assert.match(text(h.tree()), /已自动补齐 TCL CRC：A7 EF/);
  assert.equal(region(h, '实际发送字节预览').type, 'div', 'changed outgoing bytes are visibly expanded');
  assert.match(text(h.tree()), /待发送 6 B/);
  assert.equal(text(bytes()).trim(), completed);
  const name = nodes(h.tree()).find(node => node.props['aria-label'] === '常用命令名称');
  name.props.onChange({ target: { value: 'TCL test example' } }); await h.drain();
  await find(h, '保存常用命令').props.onClick();
  assert.equal(changes[0].favorites[0].content, completed);
  assert.deepEqual(sends, []);
  area().props.onKeyDown({ ctrlKey: true, key: 'Enter', preventDefault() {} });
  assert.equal(sends[0].content, completed);
  assert.deepEqual(edits, [original]);

  crc().props.onChange({ currentTarget: { checked: false } }); await h.drain();
  assert.equal(text(bytes()).trim(), original.toUpperCase());
  area().props.onKeyDown({ ctrlKey: true, key: 'Enter', preventDefault() {} });
  assert.equal(sends[1].content, original);
  assert.doesNotMatch(text(h.tree()), /已自动补齐 TCL CRC/);
  crc().props.onChange({ currentTarget: { checked: true } }); await h.drain();
  find(h, '整理 HEX').props.onClick(); await h.drain();
  assert.deepEqual(edits, [original, completed]);
  assert.equal(sends.length, 2);
  assert.doesNotMatch(text(h.tree()), /已自动补齐 TCL CRC/);
  h.setProps({ draft: 'fe 08 58 42 48 43 4d 44 02 08 cf' }); await h.drain();
  area().props.onKeyDown({ ctrlKey: true, key: 'Enter', preventDefault() {} });
  assert.equal(sends[2].content, 'fe 08 58 42 48 43 4d 44 02 08 cf');
  h.setProps({ draft: original, memoryScope: { workspace: 'terminal', schemeId: '' } }); await h.drain();
  assert.equal(crc(), undefined);
  assert.equal(text(bytes()).trim(), original.toUpperCase());
});

test('text and ASCII previews disclose appended endings without sending; HEX hides the inapplicable selector', async t => {
  const e = environment(), sent = []; t.after(e.dispose);
  const h = e.mount('SerialSendPanel', { theme, preferences: { sendMode: 'ascii', lineEnding: 'crlf', favorites: [] }, draft: 'AT',
    onDraft() {}, onPreferences() {}, connected: true, sending: false, busy: false, history: [], onSend: value => sent.push(value) });
  await h.drain();
  assert.match(text(region(h, '实际发送字节预览')), /已追加换行符：CRLF \(0D 0A\).*41 54 0D 0A/);
  const area = () => nodes(h.tree()).find(node => node.type === 'textarea');
  area().props.onKeyDown({ key: 'Enter', ctrlKey: true, nativeEvent: { isComposing: true } });
  assert.deepEqual(sent, []);
  area().props.onKeyDown({ key: 'Enter', ctrlKey: true, preventDefault() {} });
  assert.deepEqual([...encodeMessage(sent[0])], [0x41, 0x54, 0x0D, 0x0A]);
  h.setProps({ preferences: { sendMode: 'hex', lineEnding: 'crlf', favorites: [] }, draft: '41 54' }); await h.drain();
  assert.equal(region(h, '实际发送字节预览').type, 'details');
  assert.equal(nodes(h.tree()).some(node => node.type === 'SelectMenu' && node.props.id.endsWith('-ending')), false);
  assert.equal(sent.length, 1);
});

test('the dedicated TCL generator previews complete HEX and fills explicit CRC bytes without sending', async t => {
  const e = environment(), sends = [], edits = [], changes = []; t.after(e.dispose);
  const original = 'AA 06 10 01';
  const preferences = { sendMode: 'hex', lineEnding: 'none', favorites: [] };
  const h = e.mount('SerialSendPanel', { theme, preferences, draft: original, connected: true, busy: false,
    history: [], commandsOpen: false, onCommandsOpen() {}, onSend: message => sends.push(message),
    onDraft: draft => { edits.push(draft); h.setProps({ draft }); }, onPreferences: value => { changes.push(value); return true; } });
  const child = () => nodes(h.tree()).find(node => node.type?.name === 'TclFrameDialog');
  await h.drain();
  const launch = find(h, 'TCL 报文生成器');
  assert.ok(launch);
  assert.equal(find(h, '命令工具').props['aria-expanded'], false);
  launch.props.onClick(); await h.drain();
  const first = e.mount('TclFrameDialog', child().props); await first.drain();
  assert.equal(first.tree().props.onKeyDown, trapAppMessageFocus);
  assert.match(text(first.tree()), /完整报文.*AA 06 10 01 A7 EF.*CRC1 \/ CRC2/s);
  let prevented = false;
  first.tree().props.onCancel({ preventDefault() { prevented = true; } }); first.dispose(); await h.drain();
  assert.equal(prevented, true);
  assert.equal(child(), undefined);
  assert.deepEqual(edits, []);

  find(h, 'TCL 报文生成器').props.onClick(); await h.drain();
  const modal = e.mount('TclFrameDialog', child().props); await modal.drain();
  const input = () => nodes(modal.tree()).find(node => node.type === 'textarea');
  const edit = async value => { input().props.onChange({ target: { value } }); await modal.drain(); };
  await edit('AA 08 10 01');
  assert.equal(find(modal, '填入发送区').props.disabled, true);
  await edit('AA 06 10 01 A7 EF');
  assert.match(text(modal.tree()), /已输入 CRC，保留原字节/);
  const incorrectCrc = 'AA 06 10 01 00 00';
  await edit(incorrectCrc);
  assert.match(text(modal.tree()), /已输入的 CRC 校验不匹配，原字节未改动/);
  assert.deepEqual([sends.length, changes.length, edits.length], [0, 0, 0]);
  await find(modal, '填入发送区').props.onClick(); modal.dispose(); await h.drain();
  assert.deepEqual(edits, [incorrectCrc]);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].sendMode, 'hex');
  assert.deepEqual(sends, []);
  assert.equal(child(), undefined);
});

test('new category persistence follows command save/reload while cancelling a dirty category leaves no independent data', async t => {
  const e = environment(); t.after(e.dispose); let sends = 0;
  const props = { theme, isDark: false, onClose() {}, onUse: () => sends++ }, panel = e.mount('Rs232ProtocolPanel', props); await panel.drain(); await find(panel, '添加命令').props.onClick(); await panel.drain();
  const child = e.mount('Rs232ProtocolCommandEditor', editorNode(panel).props); await child.drain();
  nodes(child.tree()).find(node => node.type === 'input').props.onChange({ target: { value: 'Stored category command' } }); await child.drain();
  nodes(child.tree()).find(node => node.type === 'textarea').props.onChange({ target: { value: 'FE 08 58 42 48 43 4D 44 02 08 CF' } }); await child.drain();
  find(child, '新增分类').props.onClick(); await child.drain(); nodes(child.tree()).find(node => node.props?.['aria-label'] === '新分类名称').props.onChange({ target: { value: 'Custom 原样分类' } }); await child.drain(); find(child, '确认分类').props.onClick(); await child.drain();
  assert.equal(e.writes.length, 0); await find(child, '保存命令').props.onClick(); await child.drain(); await panel.drain(); assert.equal(e.writes.filter(item => item.key === persistence.RS232_PROTOCOL_PREFS_KEY).length, 1); const stored = e.values.get(persistence.RS232_PROTOCOL_PREFS_KEY); assert.equal(JSON.parse(stored).overrides[0].category, 'Custom 原样分类');
  const restored = e.mount('Rs232ProtocolPanel', props); await restored.drain(); const picker = nodes(restored.tree()).find(node => node.type === 'SelectMenu' && node.props.ariaLabel === '协议分类'); assert.equal(picker.props.options.find(item => item.value === 'Custom 原样分类').label, 'Custom 原样分类');
  await find(restored, '添加命令').props.onClick(); await restored.drain(); const cancelled = e.mount('Rs232ProtocolCommandEditor', editorNode(restored).props); await cancelled.drain(); find(cancelled, '新增分类').props.onClick(); await cancelled.drain(); nodes(cancelled.tree()).find(node => node.props?.['aria-label'] === '新分类名称').props.onChange({ target: { value: 'Never persist this category' } }); await cancelled.drain();
  await editorNode(restored).props.onCancel(); await restored.drain(); assert.ok(editorNode(restored)); assert.equal(e.confirms.at(-1).title, '放弃未保存的命令修改？'); e.choices.push(true); await editorNode(restored).props.onCancel(); await restored.drain(); assert.equal(editorNode(restored), undefined); assert.equal(e.values.get(persistence.RS232_PROTOCOL_PREFS_KEY), stored); assert.equal(e.writes.filter(item => item.key === persistence.RS232_PROTOCOL_PREFS_KEY).length, 1); assert.equal(sends, 0);
});

test('the whole scheme disclosure is controlled, summarized and never applies or connects when toggled', async t => {
  const e = environment(); t.after(e.dispose); const expanded = [], mutations = [];
  const h = e.mount('SerialSchemeControls', { preferences: { schemes: [{ id: 'one', name: 'Existing scheme', workspace: 'rs232', config: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' } }] }, workspace: 'rs232', config: {}, selected: 'one', status: 'disconnected', theme, isDark: false, expanded: false, onExpandedChange: value => expanded.push(value), onSelect: value => mutations.push(value), onCommit: value => mutations.push(value), onApplyAndConnect: value => mutations.push(value) }); await h.drain();
  const toggle = () => nodes(h.tree()).find(node => node.type === 'button' && node.props['aria-expanded'] !== undefined);
  assert.ok(toggle()); assert.equal(toggle().props['aria-expanded'], false); assert.match(text(toggle()), /Existing scheme/); assert.match(text(toggle()), /1/); assert.equal(nodes(h.tree()).filter(node => node.type === 'SelectMenu').length, 0);
  toggle().props.onClick(); assert.deepEqual(expanded, [true]); assert.deepEqual(mutations, []);
  h.setProps({ expanded: true }); await h.drain(); assert.equal(toggle().props['aria-expanded'], true); assert.equal(nodes(h.tree()).filter(node => node.type === 'SelectMenu').length, 1);
  toggle().props.onClick(); assert.deepEqual(expanded, [true, false]); assert.deepEqual(mutations, []);
});
