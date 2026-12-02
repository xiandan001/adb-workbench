const assert = require('node:assert/strict');
const test = require('node:test');
const { commands } = require('../electron/lib/rs232-protocol-catalog.json');
const rules = require('../electron/lib/rs232-xbh-reply-rules.json');

test('new XBHCMD checks keep the documented request and response identities and field widths', () => {
  for (const { id, sourceResponse, template, parameters } of commands) {
    const rule = rules[id]?.rule;
    if (!rule) continue;
    const tx = template.split(' ');
    const rx = sourceResponse.trim().split(/\s+/u).flatMap(token => /^(?:[A-F0-9]{2})+$/.test(token) ? token.match(/../g) : [token]);
    for (const tokens of [tx, rx]) {
      assert.equal(parseInt(tokens[8], 16), rule.group, id);
      assert.equal(parseInt(tokens[9], 16), rule.opcode, id);
    }
    if (rule.kind !== 'fields') continue;
    assert.equal(rx.length - 11, rule.fields.length, id);
    assert.equal(parseInt(rx[1], 16), rule.fields.length + 8, id);
    for (const [index, field] of rule.fields.entries()) {
      if (field.echo) {
        assert.equal(rx[index + 10], field.echo, id);
        assert.equal(parameters.find(parameter => parameter.key === field.echo)?.type, 'byte', id);
      } else if (/^[A-F0-9]{2}$/.test(rx[index + 10])) assert.equal(field, parseInt(rx[index + 10], 16), id);
    }
  }
});

test('protocol conflicts, wire echoes and reports are kept out of binary validation', () => {
  for (const id of ['009', '031', '032', '045', '092']) assert.equal(rules[`lango-${id}`].reason, 'conflict');
  for (const id of ['068', '070', '079']) assert.equal(rules[`lango-${id}`].reason, 'length');
  assert.equal(rules['lango-108'].reason, 'echo');
  assert.equal(rules['lango-107'].status, 'reference');
  for (const entry of commands.filter(item => item.referenceOnly)) assert.equal(rules[entry.id].status, 'reference');
});
