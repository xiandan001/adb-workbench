import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rs232ReplyTemplateIdentity, parseCustomRs232Frame, parseCustomTclShortFrame, normalizeCustomReplyRule, evaluateCustomReply } from '../electron/lib/rs232-custom-reply-rule.mjs';
import { defaultProtocolPreferences, normalizeProtocolPreferences, readProtocolPreferences, saveProtocolPreferences } from '../src/shared/rs232ProtocolPreferences.js';
import { createProtocolCommandDraft, prepareProtocolCommandDraft, protocolCommandDraftChanged } from '../src/shared/rs232ProtocolDraft.js';
import { collectMigrationPreferences, applyMigrationPreferences } from '../src/shared/dataMigrationStorage.js';

const require = createRequire(import.meta.url);
const server = require('../electron/lib/rs232-protocol-preferences.cjs');
const migration = require('../electron/lib/data-migration-policy.cjs');
const request = 'FE 09 58 42 48 43 4D 44 03 70 AA CF';
const pattern = 'FE LL 58 42 48 43 4D 44 03 70 {VALUE} CF';
const reply = 'FE 09 58 42 48 43 4D 44 03 70 01 CF';
const pick = hex => hex.replaceAll(' ', '');
const exact = { kind: 'exact', expectedHex: pick(reply) };
const range = { kind: 'range', min: 0, max: 2 };
const ascii = { kind: 'payload', minBytes: 2, maxBytes: 3, encoding: 'ascii' };
const command = { id: 'custom-10000000-0000-4000-8000-000000000001', name: '现场检查', category: '调试', template: request, note: '', reviewed: false };
const tclFrame = (header, opcode, data = []) => {
  const body = [header, 5 + data.length, opcode, ...data];
  let crc = 0xffff;
  for (const value of body) {
    crc ^= value << 8;
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return Buffer.from([...body, crc >>> 8, crc & 0xff]).toString('hex').toUpperCase();
};
const splitHex = hex => hex.match(/.{2}/g).join(' ');

test('TCL short frame and template identity enforce the AA request, declared length, opcode and CRC', () => {
  const hex = tclFrame(0xaa, 0x70, [1]);
  assert.deepEqual(parseCustomTclShortFrame(splitHex(hex).toLowerCase()), { protocol: 'tcl', header: 0xaa, opcode: 0x70, hex, payload: Uint8Array.of(1) });
  assert.deepEqual(rs232ReplyTemplateIdentity(splitHex(hex)), { protocol: 'tcl', opcode: 0x70, hex });
  assert.deepEqual(rs232ReplyTemplateIdentity('AA LL 70 01 CRC1 CRC2'), { protocol: 'tcl', opcode: 0x70, hex });
  assert.deepEqual(rs232ReplyTemplateIdentity('AA 06 70 {XX} CRC1 CRC2'), { protocol: 'tcl', opcode: 0x70 });
  for (const template of ['AA 05 70 01 CRC1 CRC2', 'AA LL {OP} 01 CRC1 CRC2', 'AA FE LH LL 70 01 CRC1 CRC2', 'AB LL 70 01 CRC1 CRC2', 'AA LL 70 {XX} 00 00', 'AA 06 70 01 00 00', `AA 06 70 01 ${splitHex(tclFrame(0xab, 0x70, [1])).slice(-5)}`]) {
    assert.equal(rs232ReplyTemplateIdentity(template), null, template);
  }
  assert.equal(parseCustomTclShortFrame(tclFrame(0xfe, 0x70, [1])), null);
  assert.equal(parseCustomTclShortFrame(tclFrame(0xab, 0x70, new Array(249).fill(1))), null);
  assert.equal(parseCustomTclShortFrame(hex.replace('AA06', 'AA05')), null);
});

test('TCL exact rules derive a distinct AB final opcode and never judge control frames, echo or bad CRC', () => {
  const identity = rs232ReplyTemplateIdentity('AA LL 70 01 CRC1 CRC2');
  const final = tclFrame(0xab, 0x7b, [1]), rule = { kind: 'exact', expectedHex: final };
  assert.deepEqual(normalizeCustomReplyRule({ ...rule, expectedHex: splitHex(final).toLowerCase() }, identity), rule);
  assert.deepEqual(evaluateCustomReply(rule, identity, final), { status: 'pass', actualHex: final, actualBytes: 1 });
  assert.equal(evaluateCustomReply(rule, identity, tclFrame(0xab, 0x7b, [2])).status, 'fail');
  const emptyFinal = tclFrame(0xab, 0x7b);
  assert.equal(evaluateCustomReply({ ...rule, expectedHex: emptyFinal }, identity, emptyFinal).status, 'pass');
  assert.deepEqual(evaluateCustomReply(rule, identity, tclFrame(0xab, 0x71, [1])), { status: 'unverified' });
  for (const hex of [identity.hex, final.replace('7B01', '7B02'), ...[0x0a, 0x0b, 0x0e, 0x0f].flatMap(op => [tclFrame(0xab, op), tclFrame(0xab, op, [1])])]) {
    assert.deepEqual(evaluateCustomReply(rule, identity, hex), { status: 'unverified' }, hex);
    assert.equal(normalizeCustomReplyRule({ ...rule, expectedHex: hex }, identity), null, hex);
  }
});

test('TCL range and length rules require a final opcode and fail only associated bytes that do not meet the rule', () => {
  const identity = rs232ReplyTemplateIdentity('AA LL 70 CRC1 CRC2');
  const bounds = { ...range, responseOpcode: 0x7b }, asciiRule = { ...ascii, responseOpcode: 0x7b };
  for (const invalid of [range, ascii, { ...bounds, responseOpcode: '7B' }, { ...bounds, responseOpcode: 256 }, { ...bounds, responseOpcode: 0x0a }, { ...asciiRule, responseOpcode: 0x0b }]) {
    assert.equal(normalizeCustomReplyRule(invalid, identity), null);
  }
  assert.deepEqual(normalizeCustomReplyRule(bounds, identity), bounds);
  assert.deepEqual(normalizeCustomReplyRule(asciiRule, identity), asciiRule);
  for (const invalid of [bounds, asciiRule]) assert.equal(normalizeCustomReplyRule(invalid, rs232ReplyTemplateIdentity(request)), null);
  const one = tclFrame(0xab, 0x7b, [1]);
  assert.deepEqual(evaluateCustomReply(bounds, identity, one), { status: 'pass', actualHex: one, actualBytes: 1, actualValue: 1 });
  assert.equal(evaluateCustomReply(bounds, identity, tclFrame(0xab, 0x7b, [3])).status, 'fail');
  assert.equal(evaluateCustomReply(bounds, identity, tclFrame(0xab, 0x7b)).status, 'fail');
  assert.equal(evaluateCustomReply(asciiRule, identity, tclFrame(0xab, 0x7b, [0x31, 0x32])).status, 'pass');
  assert.equal(evaluateCustomReply(asciiRule, identity, tclFrame(0xab, 0x7b, [0xff, 0x32])).status, 'fail');
  assert.equal(evaluateCustomReply(asciiRule, identity, one).status, 'fail');
  assert.equal(evaluateCustomReply({ ...asciiRule, maxBytes: 248 }, identity, tclFrame(0xab, 0x7b, Array(248).fill(0x31))).status, 'pass');
  assert.equal(normalizeCustomReplyRule({ ...asciiRule, maxBytes: 249 }, identity), null);
  for (const op of [0x0a, 0x0b, 0x0e, 0x0f, 0x71]) assert.equal(evaluateCustomReply(bounds, identity, tclFrame(0xab, op, [1])).status, 'unverified');
});

test('TCL response opcode persists in both preference implementations and the command draft', () => {
  const replyCheck = { ...range, responseOpcode: 0x7b };
  const tcl = { ...command, template: 'AA LL 70 {XX} CRC1 CRC2', replyCheck };
  const prefs = { ...defaultProtocolPreferences(), overrides: [tcl] };
  assert.deepEqual(normalizeProtocolPreferences(prefs), prefs);
  assert.deepEqual(server.normalizeProtocolPreferences(prefs), prefs);
  assert.deepEqual(prepareProtocolCommandDraft(createProtocolCommandDraft(tcl)).replyCheck, replyCheck);
  assert.throws(() => normalizeProtocolPreferences({ ...prefs, overrides: [{ ...tcl, replyCheck: range }] }));
  assert.throws(() => server.normalizeProtocolPreferences({ ...prefs, overrides: [{ ...tcl, replyCheck: range }] }));
});

test('FE template pins group/opcode and only a well-formed fixed request supplies its echo bytes', () => {
  assert.deepEqual(rs232ReplyTemplateIdentity(request), { group: 3, opcode: 0x70, hex: pick(request) });
  assert.deepEqual(rs232ReplyTemplateIdentity(request.replace('09', 'LL')), { group: 3, opcode: 0x70, hex: pick(request) });
  assert.deepEqual(rs232ReplyTemplateIdentity(pattern), { group: 3, opcode: 0x70 });
  for (const input of [pattern.replace('03', '{GROUP}'), pattern.replace('70', '{OP}'), pattern.replace('03', '00'), pattern.replace('LL', '08'), pattern.replace('CF', '00'), 'AA 05 0A DF 4E']) {
    assert.equal(rs232ReplyTemplateIdentity(input), null, input);
  }
  const parsed = parseCustomRs232Frame(reply.toLowerCase());
  assert.equal(parsed.hex, pick(reply));
  assert.deepEqual([...parsed.payload], [1]);
  assert.equal(parseCustomRs232Frame(reply.replace('09', '08')), null);
  assert.equal(parseCustomRs232Frame(reply.replace('FE', 'F E')), null);
  assert.equal(parseCustomRs232Frame('FE 08 58 42 48 43 4D 44 03 70 CF').payload.length, 0);
});

test('rules are closed, bounded and cannot set another command or the known TX echo as expected', () => {
  const identity = rs232ReplyTemplateIdentity(request);
  assert.deepEqual(normalizeCustomReplyRule({ kind: 'exact', expectedHex: reply.toLowerCase() }, identity), exact);
  assert.deepEqual(normalizeCustomReplyRule(range, identity), range);
  assert.deepEqual(normalizeCustomReplyRule(ascii, identity), ascii);
  const getter = { kind: 'range', max: 2 }; Object.defineProperty(getter, 'min', { enumerable: true, get() { assert.fail('rule getter ran'); } });
  for (const rule of [getter, { ...range, max: 256 }, { ...range, min: '0' }, { ...range, min: 3 }, { ...ascii, minBytes: 0 }, { ...ascii, maxBytes: 248 }, { ...ascii, encoding: 'utf8' },
    { ...exact, expectedHex: request }, { ...exact, expectedHex: reply.replace('03 70', '02 70') }, { ...exact, expectedHex: 'FE 08 58 42 48 43 4D 44 03 70 CF' }, { ...exact, raw: 'sample' }]) {
    assert.equal(normalizeCustomReplyRule(rule, identity), null);
  }
});

test('trial and live evaluator share exact, range, payload outcomes; echo, unrelated and malformed samples are unverified', () => {
  const identity = rs232ReplyTemplateIdentity(request);
  assert.deepEqual(evaluateCustomReply(exact, identity, reply), { status: 'pass', actualHex: pick(reply), actualBytes: 1 });
  assert.equal(evaluateCustomReply(exact, identity, reply.replace('01 CF', '02 CF')).status, 'fail');
  assert.deepEqual(evaluateCustomReply(range, identity, reply), { status: 'pass', actualHex: pick(reply), actualBytes: 1, actualValue: 1 });
  assert.equal(evaluateCustomReply(range, identity, reply.replace('01 CF', '03 CF')).status, 'fail');
  assert.equal(evaluateCustomReply(ascii, identity, 'FE 0A 58 42 48 43 4D 44 03 70 31 32 CF').status, 'pass');
  assert.equal(evaluateCustomReply(ascii, identity, 'FE 0A 58 42 48 43 4D 44 03 70 FF 32 CF').status, 'fail');
  assert.equal(evaluateCustomReply(ascii, identity, reply).status, 'fail');
  for (const frame of [request, reply.replace('03 70', '02 70'), reply.replace('09', '08'), 'FE 08 58 42 48 43 4D 44 03 70 CF']) {
    assert.deepEqual(evaluateCustomReply(range, identity, frame), { status: 'unverified' });
  }
});

test('the optional rule round-trips browser and main preferences and has its own draft lifecycle', () => {
  const baseline = defaultProtocolPreferences();
  assert.deepEqual(server.normalizeProtocolPreferences(baseline), baseline);
  const pref = { ...baseline, overrides: [{ ...command, replyCheck: { kind: 'exact', expectedHex: reply } }] };
  const storage = { getItem: () => storage.raw ?? null, setItem: (_, data) => { storage.raw = data; } };
  const value = saveProtocolPreferences(pref, storage);
  assert.deepEqual(value, server.normalizeProtocolPreferences(pref));
  assert.deepEqual(readProtocolPreferences(storage).overrides[0].replyCheck, exact);
  for (const invalid of [{ ...command, replyCheck: null }, { ...command, replyCheck: { ...range, extra: true } }, { ...command, id: 'lango-001', replyCheck: exact }]) {
    assert.throws(() => normalizeProtocolPreferences({ ...baseline, overrides: [invalid] }));
    assert.throws(() => server.normalizeProtocolPreferences({ ...baseline, overrides: [invalid] }));
  }
  const draft = createProtocolCommandDraft(value.overrides[0]);
  assert.deepEqual(prepareProtocolCommandDraft(draft).replyCheck, exact);
  assert.equal(draft.reviewed, false, 'setting a rule does not certify the TX template');
  const cleared = { ...draft, replyCheck: undefined };
  assert.equal(protocolCommandDraftChanged(draft, cleared), true);
  assert.equal(Object.hasOwn(prepareProtocolCommandDraft(cleared), 'replyCheck'), false);
  assert.throws(() => prepareProtocolCommandDraft({ ...draft, replyCheck: { ...range, min: '' } }));
});

test('portable settings restore the configured rule and do not store RX trial inputs or results', () => {
  const key = server.RS232_PROTOCOL_PREFS_KEY;
  const prefs = { version: 1, overrides: [{ ...command, replyCheck: ascii }], removed: [] };
  const make = (data = {}) => { const saved = new Map(Object.entries(data)); return {
    getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key),
  }; };
  const original = make({ [key]: JSON.stringify(prefs), 'serial-trial-RX': reply }), target = make();
  const exported = collectMigrationPreferences(original);
  assert.deepEqual(Object.keys(exported), [key]);
  applyMigrationPreferences(migration.normalizePreferences(exported), target);
  assert.deepEqual(readProtocolPreferences(target), prefs);
  assert.equal(target.getItem('serial-trial-RX'), null);
});
