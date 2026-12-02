const assert = require('node:assert/strict');
const test = require('node:test');
const { commands: xbh } = require('../electron/lib/rs232-protocol-catalog.json');
const { commands: tcl } = require('../electron/lib/rs232-protocol-tcl.json');
const xbhRules = require('../electron/lib/rs232-xbh-reply-rules.json');
const tclRules = require('../electron/lib/rs232-tcl-reply-rules.json');
const { createSerialTransactions } = require('../electron/lib/serial-transactions.cjs');
const { resolveRs232ReplyCheck } = require('../electron/lib/rs232-reply-check.cjs');
const { buildProtocolCommand } = require('../src/shared/rs232Protocol.js');

function commandFrame(command, overrides = {}) {
  const values = Object.fromEntries(command.parameters.map(p => [p.key, p.type === 'ascii' ? 'A'.repeat(p.minBytes || 1)
    : p.type === 'hex' ? '01'.repeat(p.minBytes || 1) : p.options?.[0]?.value ?? p.min]));
  Object.assign(values, overrides);
  return { bytes: Buffer.from(buildProtocolCommand(command, values).bytes), values };
}

const xbhFrame = (group, opcode, payload) => Buffer.from([0xfe, 8 + payload.length, 0x58, 0x42, 0x48, 0x43, 0x4d, 0x44, group, opcode, ...payload, 0xcf]);

function tclFrame(header, prefix, payload = [], extended = false) {
  const length = prefix.length + payload.length + (extended ? 6 : 4);
  const bytes = Buffer.from([header, ...(extended ? [0xfe, length >>> 8, length & 255] : [length]), ...prefix, ...payload, 0, 0]);
  let crc = 0xffff;
  for (const byte of bytes.subarray(0, -2)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  bytes.writeUInt16BE(crc, length - 2);
  return bytes;
}

function fixture(commandId, bytes) {
  const engine = createSerialTransactions({ allowCustomReplyChecks: true });
  let next = 20;
  const begin = (id, sent) => engine.begin({ sessionId: 'serial-test', bytes: sent, cursor: 20, time: 0, protocolCommandId: id });
  const id = begin(commandId, bytes);
  const feed = (protocol, wire, extra) => {
    const id = next++;
    engine.receive({ id, _order: id, sessionId: 'serial-test', direction: 'RX', kind: 'frame', protocol,
      hex: Buffer.from(wire).toString('hex'), ...extra });
    return id;
  };
  return { engine, id, begin, feed, written: () => engine.written(id, { id: 1 }), row: () => engine.snapshot().at(-1) };
}

const fieldValue = (field, values) => typeof field === 'number' ? field : field === '*' ? 33 : field.echo ? values[field.echo] : field.values?.at(-1) ?? field.min;
function samples(rule, values) {
  if (rule.kind === 'exact') return [[...Buffer.from(rule.expectedHex, 'hex').subarray(10, -1)], [0]];
  if (rule.kind === 'range') return [[rule.max], [rule.max + 1]];
  if (rule.kind === 'payload') {
    const validCount = Math.min(rule.maxBytes, rule.offset === 4 ? 300 : rule.minBytes);
    const invalidCount = rule.minBytes === 1 && rule.maxBytes === 1 ? 2 : rule.minBytes - 1;
    return [Array(validCount).fill(0x31), rule.encoding === 'ascii' ? [0] : Array(invalidCount).fill(0x31)];
  }
  const data = rule.fields.map(field => fieldValue(field, values));
  for (const [index, field] of rule.fields.entries()) {
    if (field === '*') continue;
    const wrong = field.values ? [...Array(256).keys()].find(byte => !field.values.includes(byte))
      : Number.isInteger(field.max) ? field.max < 255 ? field.max + 1 : field.min - 1 : data[index] ^ 1;
    if (wrong >= 0) return [data, data.map((byte, i) => i === index ? wrong : byte)];
  }
  return [data, [...data, 0]];
}

test('both manifests cover every built-in row exactly once', () => {
  for (const [commands, rules] of [[xbh, xbhRules], [tcl, tclRules]]) {
    assert.deepEqual(Object.keys(rules).sort(), commands.map(item => item.id).sort());
    for (const item of commands) assert.ok(['automatic', 'ack-only', 'review', 'reference'].includes(rules[item.id].status), item.id);
  }
});

for (const command of xbh.filter(c => xbhRules[c.id].status === 'automatic')) {
  test(`${command.id} ${command.name}: XBHCMD identifies only its own RX and checks the documented response`, () => {
    const { bytes, values } = commandFrame(command);
    const old = resolveRs232ReplyCheck(command.id, bytes);
    const definition = xbhRules[command.id].rule ?? old?.check;
    assert.ok(definition, 'automatic entry must have an active rule');
    const [valid, invalid] = samples(definition, values);
    const [group, opcode] = bytes.slice(8, 10);
    for (const [data, verdict] of [[valid, 'pass'], [invalid, 'fail']]) {
      const f = fixture(command.id, bytes);
      try {
        f.feed('xbh', bytes); // Exact request echo is not the result.
        f.feed('xbh', xbhFrame(group, opcode ^ 1, valid));
        f.feed('xbh', xbhFrame(group, opcode, valid), { sessionId: 'other' });
        assert.equal(f.row()?.replyCheck.status, 'pending');
        const rx = f.feed('xbh', xbhFrame(group, opcode, data));
        assert.equal(f.row()?.replyCheck.status, 'pending'); // A fast RX still waits for TX success.
        f.written();
        assert.equal(f.row()?.replyCheck.status, verdict);
        assert.equal(f.row()?.rxRecordId, rx);
      } finally { f.engine.dispose(); }
    }
  });
}

for (const command of tcl.filter(c => tclRules[c.id].status === 'automatic')) {
  test(`${command.id} ${command.name}: TCL ACK/completion are not a verdict; check only the relevant final`, () => {
    const { bytes, values } = commandFrame(command);
    const rule = tclRules[command.id].rule;
    const [valid, invalidShape] = samples(rule, values);
    const extended = rule.offset === 4;
    const protocol = extended ? 'tcl-extended' : rule.header === 0xaa ? 'tcl-nfc' : 'ab';
    for (const [data, verdict] of [[valid, 'pass'], [invalidShape, 'fail']]) {
      const f = fixture(command.id, bytes), frame = tclFrame(rule.header, rule.prefix, valid, extended);
      try {
        assert.equal(f.row()?.replyCheck.status, 'pending');
        f.written();
        f.feed(protocol, frame); // Data without a preceding ACK is not attributable.
        f.feed('ab', tclFrame(0xab, [0x0a]));
        f.feed('ab', tclFrame(0xab, [0x0b]));
        f.feed(protocol, tclFrame(rule.header, [rule.prefix[0] ^ 1, ...rule.prefix.slice(1)], valid, extended));
        const invalidCrc = Buffer.from(frame); invalidCrc[invalidCrc.length - 1] ^= 1;
        f.feed(protocol, invalidCrc);
        assert.equal(f.row()?.status, 'accepted');
        assert.equal(f.row()?.replyCheck.status, 'pending');
        // The bounded ED02 and NFC framers reject malformed lengths before a transaction can judge them.
        if (verdict === 'fail' && (extended || protocol === 'tcl-nfc')) continue;
        const rx = f.feed(protocol, tclFrame(rule.header, rule.prefix, data, extended));
        assert.equal(f.row()?.rxRecordId, rx);
        assert.equal(f.row()?.replyCheck.status, verdict);
        if (extended) { assert.equal(f.row().replyCheck.actualHexTruncated, true); assert.ok(f.row().replyCheck.actualHex.length <= 512); }
      } finally { f.engine.dispose(); }
    }
  });
}

test('volume must echo the sent value and return 01; TCL explicit 00 is a failed final, not an ACK', () => {
  const volume = xbh.find(c => c.id === 'lango-042');
  const { bytes } = commandFrame(volume, { XX: 50 });
  for (const [data, expected] of [[[50, 1], 'pass'], [[51, 1], 'fail'], [[50, 0], 'fail']]) {
    const f = fixture(volume.id, bytes);
    f.written(); f.feed('xbh', xbhFrame(3, 3, data));
    assert.equal(f.row().replyCheck.status, expected);
    assert.equal(f.row().replyCheck.expectedPattern, '32 01');
    f.engine.dispose();
  }
  const verify = tcl.find(c => c.id === 'tcl-046');
  const f = fixture(verify.id, commandFrame(verify).bytes);
  f.written(); f.feed('ab', tclFrame(0xab, [0x0a]));
  assert.equal(f.row().replyCheck.status, 'pending');
  f.feed('ab', tclFrame(0xab, [0xeb, 2], [0]));
  assert.equal(f.row().replyCheck.status, 'fail');
  f.engine.dispose();
});

test('forged catalog IDs, conflicting entries and ACK-only entries do not gain a binary verdict', () => {
  const testCommands = [...xbh.filter(c => xbhRules[c.id].status !== 'automatic' && !c.needsReview && !c.referenceOnly),
    ...tcl.filter(c => tclRules[c.id].status === 'ack-only')];
  for (const command of testCommands) {
    const f = fixture(command.id, commandFrame(command).bytes);
    f.written(); f.feed('ab', tclFrame(0xab, [0x0a])); f.feed('ab', tclFrame(0xab, [0x0b]));
    assert.equal(f.row()?.replyCheck, undefined, command.id);
    f.engine.dispose();
  }
  const wrongId = fixture('tcl-026', commandFrame(tcl.find(c => c.id === 'tcl-029')).bytes);
  assert.equal(wrongId.row()?.replyCheck, undefined);
  wrongId.engine.dispose();
  const outOfRange = fixture('lango-042', xbhFrame(3, 3, [101]));
  assert.equal(outOfRange.row()?.replyCheck, undefined);
  outOfRange.engine.dispose();
});
