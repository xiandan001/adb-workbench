const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../electron/lib/task-rs232-policy.json');
const xb = require('../electron/lib/rs232-protocol-catalog.json').commands;
const tcl = require('../electron/lib/rs232-protocol-tcl.json').commands;
const xbCoverage = require('../electron/lib/rs232-xbh-reply-rules.json');
const tclCoverage = require('../electron/lib/rs232-tcl-reply-rules.json');
const oldQueries = require('../electron/lib/task-rs232-queries.json');

test('every built-in RS232 command has an explicit task policy and old queries remain read-only', () => {
  const commands = [...xb, ...tcl];
  assert.equal(commands.length, 163);
  assert.deepEqual(Object.keys(policy).sort(), commands.map(command => command.id).sort());
  assert.ok(Object.values(policy).every(value => ['read', 'write', 'manual'].includes(value)));
  for (const id of oldQueries) assert.equal(policy[id], 'read', id);
});

test('risk policy does not derive from the existence of a reply or an optional hazard flag', () => {
  const coverage = { ...xbCoverage, ...tclCoverage };
  for (const command of [...xb, ...tcl]) {
    if (command.referenceOnly || command.needsReview || command.hazardous || ['review', 'reference'].includes(coverage[command.id]?.status)) {
      assert.equal(policy[command.id], 'manual', command.id);
    }
    if (policy[command.id] === 'read') assert.equal(coverage[command.id].status, 'automatic', command.id);
  }
  for (const id of ['lango-001', 'lango-002', 'lango-003', 'lango-004', 'lango-006', 'lango-007', 'lango-008', 'tcl-001', 'tcl-031']) {
    assert.equal(policy[id], 'manual', id);
  }
  assert.equal(xbCoverage['lango-007'].status, 'automatic', 'The factory-reset reply is parseable, but execution remains manual');
  assert.equal(policy['lango-042'], 'write');
  assert.equal(policy['lango-050'], 'write');
  assert.equal(policy['tcl-033'], 'write');
  assert.equal(tclCoverage['tcl-033'].status, 'ack-only', 'Ordinary write permissions do not create a final reply');
  assert.equal(policy['tcl-047'], 'read', 'Gamma data read is not a calibration write');
});
