const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSerialService } = require('../electron/lib/serial-service.cjs');
const { createSerialTransactions } = require('../electron/lib/serial-transactions.cjs');
const { compileTaskCommand, normalizeTaskRs232Snapshot, validateSerialPlan, runSerialQuery } = require('../electron/lib/task-rs232.cjs');
const policy = require('../electron/lib/task-rs232-policy.json');
const singleCommands = require('../electron/lib/task-rs232-single.json');

const id = 'custom-20000000-0000-4000-8000-000000000000';
const setter = (value = '2A', stepId = 'volume') => step({ id: 'lango-042', hex: `FE09584248434D440303${value}CF` }, stepId);
const step = (rs232Command, stepId = 'command') => ({ type: 'rs232Query', id: stepId, rs232CommandId: rs232Command.id, rs232Command });
const custom = (hex, replyCheck) => ({ id, hex, name: 'QA custom command', replyCheck });
const stress = (steps, count = 2) => ({ mode: 'stress', loop: { count, intervalMs: 1000 }, steps });

function tcl(body) {
  let crc = 0xffff;
  for (const byte of Buffer.from(body, 'hex')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return body + crc.toString(16).toUpperCase().padStart(4, '0');
}

class MockPort extends EventEmitter {
  writes = [];
  response = null;
  isOpen = false;
  open(done) { this.isOpen = true; done(); }
  close(done) { this.isOpen = false; this.emit('close'); done(); }
  write(bytes, done) {
    this.writes.push(bytes.toString('hex').toUpperCase());
    if (this.response) this.emit('data', Buffer.from(this.response, 'hex'));
    done();
  }
  drain(done) { done(); }
}

async function portFixture(t) {
  const port = new MockPort();
  const service = createSerialService({ listPorts: async () => [], createPort: () => port });
  t.after(() => service.dispose());
  const { sessionId } = await service.connect({ path: 'COM7' });
  return { service, sessionId, port };
}

test('the full task policy indexes all catalog rows, and every enabled row compiles a validated sample frame', async () => {
  const { listProtocolCommands, buildProtocolCommand } = await import('../src/shared/rs232Protocol.js');
  const catalog = listProtocolCommands();
  assert.equal(catalog.length, 163);
  assert.equal(Object.keys(policy).length, catalog.length);
  let runnable = 0;
  for (const item of catalog) {
    const kind = policy[item.id];
    assert.ok(['read', 'write', 'manual'].includes(kind), item.id);
    const single = singleCommands[item.id];
    assert.equal(Boolean(single), kind === 'manual', item.id);
    if (single?.kind === 'review') continue; // Fixed reviewed-frame variants tested separately.
    if (single?.kind === 'receive') {
      const compiled = compileTaskCommand(step({ id: item.id, hex: '' }));
      assert.ok(compiled?.receiveOnly && !compiled.requiresConfirmation, item.id);
      assert.equal(compiled.singleOnly, single.repeatable !== true, item.id);
      continue;
    }
    const values = Object.fromEntries(item.parameters.map(parameter => [parameter.key,
      parameter.type === 'ascii' ? 'A'.repeat(parameter.minBytes) : parameter.options?.[0]?.value ?? parameter.min]));
    const { hex } = buildProtocolCommand(item, values);
    const compiled = compileTaskCommand(step({ id: item.id, hex }));
    assert.ok(compiled, item.id);
    assert.equal(compiled.requiresConfirmation, kind !== 'read', item.id);
    assert.equal(Boolean(compiled.singleOnly), Boolean(single && single.repeatable !== true), item.id);
    runnable++;
  }
  assert.ok(runnable > 100);
});

test('built-in snapshots require their real bytes and custom rules cannot wrap protocol control or known hazardous writes', () => {
  assert.equal(compileTaskCommand(setter()).hex, 'FE09584248434D4403032ACF');
  assert.equal(compileTaskCommand(setter('FF')), null, 'illegal parameter byte');
  assert.equal(compileTaskCommand({ ...setter(), rs232CommandId: 'lango-043' }), null, 'step identity cannot differ from snapshot');
  assert.equal(compileTaskCommand(step({ id: 'lango-043', hex: setter().rs232Command.hex })), null, 'arbitrary known bytes under a read ID');
  const restore = step({ id: 'lango-007', hex: 'FE08584248434D440144CF' });
  assert.ok(compileTaskCommand(restore)?.singleOnly, 'the native entry, not a custom alias, is used with single-run review');
  assert.throws(() => validateSerialPlan(stress([restore])), { code: 'TASK_RS232_SINGLE_ONLY' });
  for (const hex of ['FE08584248434D440144CF', 'FE09584248434D44014401CF']) {
    assert.equal(normalizeTaskRs232Snapshot(custom(hex, { kind: 'range', min: 0, max: 1 })), null);
  }
  for (const hex of [tcl('AA061901'), tcl('AA079F1801'), tcl('AA079F0901'), tcl('AB06A101')]) {
    assert.equal(normalizeTaskRs232Snapshot(custom(hex, { kind: 'range', min: 0, max: 1, responseOpcode: 0xa2 })), null);
  }
  assert.equal(normalizeTaskRs232Snapshot(custom(`FE0E584248434D44027E${tcl('AA061901')}CF`,
    { kind: 'range', min: 0, max: 1 })), null, 'cross-family restricted request hidden inside a custom payload');
  assert.equal(compileTaskCommand(step(custom('FE08584248434D44027ECF', { kind: 'exact', expectedHex: 'FE08584248434D44027ECF' }))), null);
  assert.equal(compileTaskCommand(step(custom(tcl('AA06A101'), { kind: 'exact', expectedHex: tcl('AB050A') }))), null);
});

test('a reviewed byte snapshot is explicit, exact, and not an approval', async t => {
  const { service, sessionId, port } = await portFixture(t);
  const reviewed = { id: 'lango-105', hex: 'FE09584248434D44021B01CF', reviewed: true };
  const query = step(reviewed);
  assert.equal(compileTaskCommand(step({ ...reviewed, reviewed: false })), null);
  assert.equal(compileTaskCommand(step({ ...reviewed, hex: 'FE08584248434D44021B01CF' })), null, 'bad TX length must not be guessed');
  assert.equal(compileTaskCommand(step({ ...reviewed, hex: 'FE08584248434D440144CF' })), null, 'unrelated opcode');
  assert.equal(compileTaskCommand(step({ ...setter().rs232Command, reviewed: true })), null, 'review flag invalid on an ordinary step');
  const plan = validateSerialPlan({ mode: 'replay', steps: [query] });
  const withoutPlan = service.reserveProtocolTask(sessionId);
  assert.equal((await runSerialQuery(withoutPlan, query)).ok, false);
  withoutPlan.release();
  const lease = service.reserveProtocolTask(sessionId, plan.commands);
  port.response = 'FE09584248434D44021B01CF'; // Observed reply bytes, not a verified protocol result.
  const result = await runSerialQuery(lease, query);
  assert.equal(result.status, 'unverified');
  assert.equal(result.ok, false);
  assert.match(result.output, /TX: FE09584248434D44021B01CF/);
  assert.match(result.output, /RX: FE09584248434D44021B01CF/);
  assert.doesNotMatch(result.output, /PASS/);
  await runSerialQuery(lease, query);
  assert.deepEqual(port.writes, [reviewed.hex]);
});

test('verified power and sleep commands run only their confirmed number of rounds on the same port', async t => {
  const { service, sessionId, port } = await portFixture(t);
  const codes = [['lango-001', 'F0'], ['lango-002', 'F1'], ['lango-003', 'F2'], ['lango-004', 'F3'], ['lango-006', '43']];
  const commands = codes.map(([id, opcode]) => step({ id, hex: `FE08584248434D4401${opcode}CF` }, id));
  const plan = validateSerialPlan(stress(commands));
  assert.ok(plan.commands.every(command => command.attempts === 2 && command.requiresConfirmation && command.transition && !command.singleOnly));
  const lease = service.reserveProtocolTask(sessionId, plan.commands);
  for (let round = 0; round < 2; round++) {
    for (const [index, command] of commands.entries()) {
      port.response = `FE09584248434D4401${codes[index][1]}01CF`;
      const result = await runSerialQuery(lease, command);
      assert.equal(result.status, 'pass');
      assert.match(result.output, new RegExp(`RX: ${port.response}`));
    }
  }
  assert.equal((await runSerialQuery(lease, commands[0])).ok, false);
  const roundWrites = commands.map(command => command.rs232Command.hex);
  assert.deepEqual(port.writes, [...roundWrites, ...roundWrites]);
});

test('a power transition may disconnect the pinned port but cannot verify device state or resend', async t => {
  const { service, sessionId, port } = await portFixture(t);
  const query = step({ id: 'lango-002', hex: 'FE08584248434D4401F1CF' });
  const lease = service.reserveProtocolTask(sessionId, validateSerialPlan(stress([query])).commands);
  const pending = runSerialQuery(lease, query);
  await service.disconnect();
  const result = await pending;
  assert.equal(result.status, 'unverified');
  assert.equal(result.stopRun, true);
  assert.match(result.output, /TX: FE08584248434D4401F1CF/);
  assert.doesNotMatch(result.output, /PASS|FAIL/);
  await runSerialQuery(lease, query);
  assert.deepEqual(port.writes, [query.rs232Command.hex]);
});

test('an explicit device-report wait has a post-start RX cutoff and never transmits a frame', async t => {
  const { service, sessionId, port } = await portFixture(t);
  const query = { ...step({ id: 'lango-report-1', hex: '' }), timeoutMs: 1000 };
  const signal = 'FE09584248434D44050103CF';
  assert.equal(compileTaskCommand(step({ id: 'lango-report-1', hex: signal })), null);
  const lease = service.reserveProtocolTask(sessionId, validateSerialPlan({ mode: 'replay', steps: [query] }).commands);
  port.emit('data', Buffer.from(signal, 'hex')); // Already received before the waiting step.
  port.emit('data', Buffer.from(signal.slice(0, 14), 'hex')); // Stale partial report crossing the cutoff.
  let finished = false;
  const result = runSerialQuery(lease, query).then(value => { finished = true; return value; });
  port.emit('data', Buffer.from(signal.slice(14), 'hex'));
  port.emit('data', Buffer.from('FE09584248434D44050105CF', 'hex')); // Invalid status, no match.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  port.emit('data', Buffer.from(signal, 'hex'));
  assert.equal((await result).status, 'pass');
  assert.doesNotMatch((await result).output, /TX:/);
  assert.match((await result).output, new RegExp(`RX: ${signal}`));
  assert.deepEqual(port.writes, []);
});

test('late overlapping host replies cannot qualify as timer reports, and cancellation ends a zero-write wait', async t => {
  const { service, sessionId, port } = await portFixture(t);
  const query = step({ id: 'lango-report-1', hex: '' });
  const candidate = 'FE08584248434D440501CF';
  await service.send({ sessionId, mode: 'hex', lineEnding: 'none', content: `00${candidate}` });
  assert.deepEqual(service.protocolTaskConnection([query]).blockedCommandIds, [query.rs232CommandId]);
  const old = service.reserveProtocolTask(sessionId, validateSerialPlan({ mode: 'replay', steps: [query] }).commands);
  assert.equal((await runSerialQuery(old, query)).status, 'ambiguous');
  old.release();
  await service.disconnect();
  const clean = (await service.connect({ path: 'COM7' })).sessionId;
  const lease = service.reserveProtocolTask(clean, validateSerialPlan({ mode: 'replay', steps: [query] }).commands);
  const controller = new AbortController();
  const pending = runSerialQuery(lease, query, controller.signal);
  controller.abort();
  assert.equal((await pending).status, 'cancelled');
  assert.equal(port.writes.length, 1, 'only the prior manual send wrote bytes');
});

test('a confirmed stress lease binds each write to its exact step, bytes and planned number of attempts', async t => {
  const { service, sessionId, port } = await portFixture(t);
  const volume = setter();
  const plan = validateSerialPlan(stress([volume]));
  assert.deepEqual(plan.commands.map(({ stepId, requiresConfirmation, attempts }) => [stepId, requiresConfirmation, attempts]), [['volume', true, 2]]);
  const withoutPlan = service.reserveProtocolTask(sessionId);
  assert.equal((await runSerialQuery(withoutPlan, volume)).ok, false);
  withoutPlan.release();
  assert.deepEqual(port.writes, []);

  const lease = service.reserveProtocolTask(sessionId, plan.commands);
  port.response = 'FE0A584248434D4403032A01CF';
  for (const wrong of [setter('29'), setter('2A', 'wrong-step')]) assert.equal((await runSerialQuery(lease, wrong)).ok, false);
  assert.deepEqual(port.writes, []);
  assert.equal((await runSerialQuery(lease, volume)).status, 'pass');
  assert.equal((await runSerialQuery(lease, volume)).status, 'pass');
  assert.equal((await runSerialQuery(lease, volume)).ok, false);
  assert.deepEqual(port.writes, [volume.rs232Command.hex, volume.rs232Command.hex]);
  lease.release();
});

test('a confirmed fixed-round lease can send more than 100 frames without exceeding its exact count', async t => {
  const { service, sessionId, port } = await portFixture(t);
  const query = step({ id: 'lango-005', hex: 'FE08584248434D440208CF' });
  const command = { ...compileTaskCommand(query), stepId: query.id, attempts: 101 };
  const lease = service.reserveProtocolTask(sessionId, [command]);
  port.response = 'FE09584248434D44020801CF';
  for (let attempt = 0; attempt < 101; attempt++) assert.equal((await runSerialQuery(lease, query)).status, 'pass');
  assert.equal((await runSerialQuery(lease, query)).ok, false);
  assert.equal(port.writes.length, 101);
  lease.release();
});

test('a duration-only lease repeats only approved bytes until cancellation or release; single-only stays fixed', async t => {
  const { service, sessionId, port } = await portFixture(t);
  const volume = setter();
  const single = step({ id: 'lango-007', hex: 'FE08584248434D440144CF' });
  const report = { ...step({ id: 'lango-report-1', hex: '' }, 'timer-report'), timeoutMs: 1000 };
  const command = { ...compileTaskCommand(volume), stepId: volume.id };
  for (const attempts of [undefined, 0, -1, 1.5, Infinity]) assert.throws(() => service.reserveProtocolTask(sessionId, [{ ...command, attempts }]));
  assert.throws(() => service.reserveProtocolTask(sessionId, [{ ...compileTaskCommand(single), stepId: single.id, attempts: null }]));
  const lease = service.reserveProtocolTask(sessionId, [{ ...command, attempts: null },
    { ...compileTaskCommand(report), stepId: report.id, attempts: null }]);
  assert.throws(() => service.reserveProtocolTask(sessionId));
  port.response = 'FE0A584248434D4403032A01CF';
  assert.equal((await runSerialQuery(lease, setter('29'))).ok, false);
  assert.equal((await runSerialQuery(lease, setter('2A', 'wrong-step'))).ok, false);
  for (let attempt = 0; attempt < 3; attempt++) assert.equal((await runSerialQuery(lease, volume)).status, 'pass');
  for (let attempt = 0; attempt < 2; attempt++) {
    const received = runSerialQuery(lease, report);
    port.emit('data', Buffer.from('FE09584248434D44050103CF', 'hex'));
    assert.equal((await received).status, 'pass');
  }
  const controller = new AbortController();
  controller.abort();
  assert.equal((await runSerialQuery(lease, volume, controller.signal)).status, 'cancelled');
  lease.release();
  assert.equal((await runSerialQuery(lease, volume)).ok, false);
  assert.equal(service.protocolTaskConnection().busy, false);
  assert.deepEqual(port.writes, Array(3).fill(volume.rs232Command.hex));
});

test('custom snapshots use the same lease, correlation and final-reply validation', async t => {
  const { service, sessionId, port } = await portFixture(t);
  const request = tcl('AA06A101'), final = tcl('AB06A216'), ack = tcl('AB050A');
  const query = step(custom(request, { kind: 'exact', expectedHex: final }));
  const plan = validateSerialPlan(stress([query], 1));
  const lease = service.reserveProtocolTask(sessionId, plan.commands);
  const drift = step(custom(request, { kind: 'exact', expectedHex: tcl('AB06A217') }));
  assert.equal((await runSerialQuery(lease, drift)).ok, false, 'a rule edit is not covered by the approval');
  assert.deepEqual(port.writes, []);
  port.response = ack + final;
  const result = await runSerialQuery(lease, query);
  assert.equal(result.status, 'pass');
  assert.match(result.output, new RegExp(`ACK: ${ack}`));
  assert.match(result.output, new RegExp(`RX: ${final}`));
  assert.deepEqual(port.writes, [request]);
});

test('ordinary ACK-only commands can be observed in multiple rounds but never count as PASS', async t => {
  const { service, sessionId, port } = await portFixture(t);
  const request = tcl('AA06DA01');
  const query = step({ id: 'tcl-024', hex: request });
  const plan = validateSerialPlan(stress([query]));
  assert.equal(plan.commands[0].finalCheck, false);
  const lease = service.reserveProtocolTask(sessionId, plan.commands);
  // Some firmware emits only ACK; that is enough to observe receipt, without passing the step.
  for (const wire of [tcl('AB050A'), tcl('AB050A') + tcl('AB050B')]) {
    port.response = wire;
    const result = await runSerialQuery(lease, query);
    assert.equal(result.status, 'acknowledged');
    assert.equal(result.ok, false);
    assert.equal(result.stopRun, false, 'let configured continue-on-error control observation steps');
    assert.match(result.output, /ACK: AB050A/);
    assert.doesNotMatch(result.output, /PASS/);
  }
  assert.deepEqual(port.writes, [request, request]);
});

test('missing ACK and overlapping ACK frames still quarantine the pinned transaction key', () => {
  let now = 0, deadline;
  const engine = createSerialTransactions({ allowCustomReplyChecks: true, now: () => now, setTimer: callback => { deadline = callback; return callback; } });
  const command = { sessionId: 's', bytes: Buffer.from(tcl('AA06DA01'), 'hex'), taskReceiptOnly: true, protocolCommandId: 'tcl-024', cursor: 0, time: 0 };
  const id = engine.begin(command);
  engine.written(id, { id: 1 });
  now = 5000; deadline();
  assert.equal(engine.evidence(id).transaction.status, 'timeout');
  assert.equal(engine.canBeginChecked(command), false);
  const other = { ...command, sessionId: 'another' };
  const claimed = engine.begin(other);
  engine.written(claimed, { id: 2 });
  const ack = { direction: 'RX', kind: 'frame', protocol: 'ab', sessionId: 'another', hex: tcl('AB050A') };
  engine.receive({ ...ack, id: 3, _order: 1 });
  engine.receive({ ...ack, id: 4, _order: 2 });
  assert.equal(engine.evidence(claimed).transaction.status, 'ambiguous');
  assert.equal(engine.canBeginChecked(other), false);
  engine.dispose();
});
