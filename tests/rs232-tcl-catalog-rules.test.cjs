const assert = require('node:assert/strict');
const test = require('node:test');
const { commands } = require('../electron/lib/rs232-protocol-tcl.json');
const rules = require('../electron/lib/rs232-tcl-reply-rules.json');

test('all TCL catalog commands have one classification and only documented finals have rules', () => {
  assert.deepEqual(Object.keys(rules).sort(), commands.map(command => command.id).sort());
  const counts = new Map();
  for (const command of commands) {
    const entry = rules[command.id];
    const expected = command.needsReview ? 'review' : command.ack2 ? 'automatic' : 'ack-only';
    assert.equal(entry.status, expected, command.id);
    assert.equal(Boolean(entry.rule), expected === 'automatic', command.id);
    assert.equal(typeof entry.reason, 'string', command.id);
    counts.set(entry.status, (counts.get(entry.status) || 0) + 1);
  }
  assert.deepEqual(Object.fromEntries(counts), { 'ack-only': 34, automatic: 13, review: 1 });
});

test('automatic TCL rules match their documented final identifiers and frame widths, not acknowledgements', () => {
  for (const command of commands.filter(item => rules[item.id].status === 'automatic')) {
    const { rule } = rules[command.id];
    const tokens = command.ack2.split(' ');
    const extended = tokens[1] === 'FE';
    assert.equal(rule.header, Number.parseInt(tokens[0], 16), command.id);
    assert.equal(rule.offset, extended ? 4 : 2, command.id);
    assert.deepEqual(rule.prefix, tokens.slice(rule.offset, rule.offset + rule.prefix.length).map(token => Number.parseInt(token, 16)), command.id);
    assert.ok(![0x0a, 0x0b, 0x0e, 0x0f].includes(rule.prefix[0]), command.id);
    if (!extended && /^[\da-f]{2}$/i.test(tokens[1])) {
      const width = Number.parseInt(tokens[1], 16) - rule.offset - rule.prefix.length - 2;
      if (rule.kind === 'fields') assert.equal(rule.fields.length, width, command.id);
      else assert.deepEqual([rule.minBytes, rule.maxBytes], [width, width], command.id);
    }
  }
});

test('TCL result rules do not confuse data layouts with device state or undocumented encoding', () => {
  const rule = id => rules[`tcl-${id}`].rule;
  assert.deepEqual(rule('007').fields, [{ min: 0, max: 60 }, { min: 0, max: 99 }]);
  assert.deepEqual(rule('012').fields, [{ values: [0, 6] }]);
  assert.deepEqual(rule('019').prefix, [0x9b, 0x09]);
  assert.deepEqual(rule('019').fields, [0, { values: [0, 1] }]);
  assert.deepEqual(rule('021').fields, [{ values: [0, 1] }]);
  assert.deepEqual(rule('026').fields, [{ min: 0, max: 5 }]);
  assert.deepEqual(rule('029').fields, ['*']);
  assert.deepEqual(rule('030'), { kind: 'fields', header: 0xaa, offset: 2, prefix: [0x98, 0x43], fields: ['*'] });
  assert.deepEqual(rule('046').fields, [1]);
  assert.equal(rule('015').encoding, 'bytes');
  assert.equal(rule('017').encoding, 'bytes');
  assert.deepEqual(rule('047'), { kind: 'payload', header: 0xab, offset: 4, prefix: [0xed, 0x02], minBytes: 248, maxBytes: 16376, encoding: 'bytes' });
});
