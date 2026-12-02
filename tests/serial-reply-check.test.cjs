const test = require('node:test');
const assert = require('node:assert/strict');
const { commands } = require('../electron/lib/rs232-protocol-catalog.json');
const { createSerialTransactions } = require('../electron/lib/serial-transactions.cjs');
const { resolveRs232ReplyCheck } = require('../electron/lib/rs232-reply-check.cjs');

const DISPLAY = 'lango-076', MUTE = 'lango-040', POWER = 'lango-005', VOLUME = 'lango-043';
const TIMER_TIME = 'lango-099';
const request = (key = '0112') => Buffer.from('FE08584248434D44' + key + 'CF', 'hex');
const expected = 'FE09584248434D44011201CF';
const reply = (groupCommand = '0112', value = '01', more) => ({
  hex: 'FE' + (8 + value.length / 2).toString(16).padStart(2, '0').toUpperCase() + '584248434D44' + groupCommand + value + 'CF', id: 101, _order: 12,
  sessionId: 'serial-a', direction: 'RX', kind: 'frame', protocol: 'xbh', ...more
});

function fixture(allowCustomReplyChecks = false) {
  let tick = 500, writes = 0;
  const timers = new Set();
  const engine = createSerialTransactions({ allowCustomReplyChecks, now: () => tick,
    setTimer: (fire, delay) => { const timer = { fire, at: tick + delay }; timers.add(timer); return timer; },
    clearTimer: timer => timers.delete(timer) });
  return { engine,
    begin: (protocolCommandId = DISPLAY, bytes = request(), sessionId = 'serial-a', cursor = 10) => engine.begin({ protocolCommandId, bytes, sessionId, cursor, time: 1000 }),
    written: (id, failed = false) => engine.written(id, failed ? null : { id: ++writes }, failed),
    last: () => engine.snapshot().at(-1),
    advance: (ms, runTimers = true) => { tick += ms; if (runTimers) for (const timer of timers) { if (timer.at > tick) continue; timers.delete(timer); timer.fire(); } }
  };
}

test('rules are derived from fixed responses and documented query layouts in the built-in catalog', () => {
  const supported = commands.filter(c => resolveRs232ReplyCheck(c.id, Buffer.from(c.template.replaceAll(' ', ''), 'hex'))).map(c => c.id);
  assert.deepEqual(supported, ['lango-002', 'lango-005', 'lango-006', 'lango-007', 'lango-010', 'lango-011', 'lango-012', 'lango-013',
    'lango-015', 'lango-016', 'lango-017', 'lango-020', 'lango-021', 'lango-025', 'lango-027', 'lango-038', 'lango-040', 'lango-043',
    'lango-047', 'lango-049', 'lango-051', 'lango-053', 'lango-055', 'lango-057', 'lango-059', 'lango-060', 'lango-064', 'lango-067', 'lango-069', 'lango-071',
    'lango-072', 'lango-073', 'lango-074', 'lango-076', 'lango-077', 'lango-081', 'lango-082', 'lango-083', 'lango-085', 'lango-086',
    'lango-090', 'lango-094', 'lango-096', 'lango-097', 'lango-098', TIMER_TIME, 'lango-103', 'lango-106']);
  assert.equal(resolveRs232ReplyCheck(DISPLAY, request('0212')), null);
  assert.equal(resolveRs232ReplyCheck('custom-000', request()), null);
  assert.equal(resolveRs232ReplyCheck('lango-078', request('011F')), null, 'variable control notes are not inferred');
  assert.equal(resolveRs232ReplyCheck('lango-108', request('011A')), null, 'wire echo is not considered a success response');
  assert.equal(resolveRs232ReplyCheck('lango-009', request('0221')), null, 'conflicting source opcode is excluded');
  assert.equal(resolveRs232ReplyCheck('lango-045', request('0221')), null, 'conflicting source opcode is excluded');
  assert.equal(resolveRs232ReplyCheck('lango-105', request('021B')), null, 'malformed source request is excluded');
  assert.equal(resolveRs232ReplyCheck(DISPLAY, Buffer.concat([request(), request()])), null);
  assert.equal(resolveRs232ReplyCheck(DISPLAY, request()).check.expectedHex, expected);
});

test('a display reply is passed only after unique same-group RX and successful TX', () => {
  const h = fixture(), id = h.begin();
  assert.deepEqual(h.last().replyCheck, { kind: 'exact', expectedHex: expected, status: 'pending' });
  for (const ignored of [reply('0212'), reply('0112', '01', { _order: 9 }), reply('0112', '01', { sessionId: 'old' }),
    reply('0112', '01', { kind: 'raw' }), reply('0112', '01', { id: 0 }), reply('0112', '01', { hex: expected.replace(/CF$/, 'CE') }),
    reply('0112', '01', { hex: expected.replace(/^FE09/, 'FE08') }), reply('0112', '01', { direction: 'TX' })]) h.engine.receive(ignored);
  assert.equal(h.last().status, 'writing');
  const rx = reply(); h.engine.receive(rx);
  assert.equal(h.last().status, 'reply-before-write'); assert.equal(h.last().replyCheck.status, 'pending');
  assert.equal(h.last().replyCheck.actualHex, undefined);
  h.written(id);
  assert.equal(h.last().status, 'matched'); assert.equal(h.last().txRecordId, 1); assert.equal(h.last().rxRecordId, rx.id);
  assert.deepEqual(h.last().replyCheck, { kind: 'exact', expectedHex: expected, status: 'pass', actualHex: expected });
});

test('a uniquely associated, complete display reply reports the actual mismatch', () => {
  const h = fixture(); h.written(h.begin());
  h.engine.receive(reply('0112', '00'));
  assert.deepEqual(h.last().replyCheck, { kind: 'exact', expectedHex: expected, status: 'fail', actualHex: 'FE09584248434D44011200CF' });
  assert.equal(h.last().status, 'matched', 'wire match is distinct from the verdict');
});

test('queries verify their documented range, not a literal reply exemplar', () => {
  for (const [command, key, min, max] of [[POWER, '0208', 0, 2], [MUTE, '0212', 0, 1], [VOLUME, '0203', 0, 100], ['lango-098', '0236', 1, 4], ['lango-057', '0204', 0, 100]]) {
    const h = fixture();
    for (const [value, status] of [[min, 'pass'], [max, 'pass'], [max + 1, 'fail']]) {
      const wire = value.toString(16).padStart(2, '0').toUpperCase(), observed = reply(key, wire);
      h.written(h.begin(command, request(key))); h.engine.receive(observed);
      assert.deepEqual(h.last().replyCheck, { kind: 'range', min, max, status, actualValue: value, actualHex: observed.hex });
      assert.equal(h.last().value, h.last().valueKind ? value : undefined);
    }
  }
});

test('timer checks framed data byte count, not a particular time or an undocumented encoding', () => {
  const h = fixture();
  const draft = request('0237');
  const id = h.begin(TIMER_TIME, draft);
  h.written(id);
  assert.deepEqual(h.last().replyCheck, { kind: 'payload', minBytes: 3, maxBytes: 3, encoding: 'bytes', status: 'pending' });
  for (const invalid of [reply('0237', '023134', { hex: 'FE0A584248434D440237023134CF' }), reply('0237', ''), reply('0236', '023134'),
    reply('0237', '023134', { sessionId: 'old' }), reply('0237', '023134', { _order: 9 })]) h.engine.receive(invalid);
  assert.equal(h.last().status, 'waiting', 'malformed, echoed, foreign, unsent or wrong-opcode bytes do not express a verdict');
  h.engine.receive(reply('0237', '023134'));
  assert.deepEqual(h.last().replyCheck, { kind: 'payload', minBytes: 3, maxBytes: 3, encoding: 'bytes', status: 'pass', actualHex: 'FE0B584248434D440237023134CF', actualBytes: 3 });
  h.written(h.begin(TIMER_TIME, draft)); h.engine.receive(reply('0237', '023132', { id: 102 }));
  assert.equal(h.last().replyCheck.status, 'pass'); assert.equal(h.last().rxRecordId, 102);
  h.written(h.begin(TIMER_TIME, draft)); h.engine.receive(reply('0237', '0231', { id: 103 }));
  assert.deepEqual(h.last().replyCheck, { kind: 'payload', minBytes: 3, maxBytes: 3, encoding: 'bytes', status: 'fail', actualHex: 'FE0A584248434D4402370231CF', actualBytes: 2 });
  assert.equal(h.last().rxRecordId, 103);
});

test('explicit data layouts cover width and MAC bytes and variable printable ASCII', () => {
  for (const [command, key, minBytes, maxBytes, encoding, inputs] of [
    ['lango-072', '020C', 2, 2, 'bytes', [['64FF', 'pass'], ['64', 'fail']]],
    ['lango-097', '0209', 6, 6, 'bytes', [['0000000000FF', 'pass'], ['00000000FF', 'fail']]],
    ['lango-074', '020E', 1, 247, 'ascii', [['41', 'pass'], ['207E'.repeat(123) + '41', 'pass'], ['41FF', 'fail'], ['410A', 'fail']]],
    ['lango-106', '021C', 1, 1, 'bytes', [['FF', 'pass'], ['FFFF', 'fail']]],
  ]) {
    const h = fixture();
    for (const [data, status] of inputs) {
      const observed = reply(key, data);
      h.written(h.begin(command, request(key))); h.engine.receive(observed);
      assert.deepEqual(h.last().replyCheck, { kind: 'payload', minBytes, maxBytes, encoding, status, actualHex: observed.hex, actualBytes: data.length / 2 });
    }
  }
});

test('invalid field count fails an explicit range check but cannot complete a legacy raw query', () => {
  const h = fixture(), draft = request('0208');
  h.written(h.begin(null, draft)); h.engine.receive(reply('0208', '0100'));
  assert.equal(h.last().status, 'waiting');
  h.engine.receive(reply('0208', '01')); assert.equal(h.last().status, 'matched'); assert.equal(h.last().replyCheck, undefined);
  h.written(h.begin(POWER, draft)); h.engine.receive(reply('0208', '0100'));
  assert.deepEqual(h.last().replyCheck, { kind: 'range', min: 0, max: 2, status: 'fail', actualHex: 'FE0A584248434D4402080100CF', actualBytes: 2 });
  assert.equal(h.last().value, undefined);
});

test('manual sends never acquire a verdict just from matching bytes or a wrong command ID', () => {
  const h = fixture();
  assert.equal(h.begin(null), null);
  h.engine.receive(reply()); assert.deepEqual(h.engine.snapshot(), []);
  assert.equal(h.begin(VOLUME), null);
  h.written(h.begin(DISPLAY, request('0203'))); h.engine.receive(reply('0203', '20'));
  assert.equal(h.last().status, 'matched', 'existing raw query recognition still works');
  assert.equal(h.last().replyCheck, undefined);
});

test('RS232 direct HEX waits for a documented reply even without panel provenance', () => {
  const h = fixture(true), wire = request('0326');
  const id = h.begin(null, wire);
  assert.ok(id);
  h.written(id);
  h.engine.receive(reply('0326', '01', { sessionId: 'serial-b' }));
  h.engine.receive(reply('0327', '01'));
  h.engine.receive(reply('0326', ''));
  h.advance(4999);
  assert.equal(h.last().status, 'waiting');
  h.advance(1);
  assert.equal(h.last().status, 'timeout');
  assert.equal(h.last().txRecordId, 1);
  assert.equal(h.last().rxRecordId, 0);
  assert.equal(h.last().replyCheck, undefined);
});

test('direct HEX can observe its actual reply but cannot create a verdict or bypass uncertain matching', () => {
  const h = fixture(true), wire = request('0326');
  h.written(h.begin(null, wire));
  h.engine.receive(reply('0326', '00'));
  assert.equal(h.last().status, 'matched');
  assert.equal(h.last().rxRecordId, 101);
  assert.equal(h.last().replyCheck, undefined);
  h.written(h.begin(null, wire));
  h.written(h.begin('lango-087', wire));
  h.engine.receive(reply('0326', '01'));
  assert.ok(h.engine.snapshot().slice(-2).every(row => row.status === 'ambiguous' && !row.rxRecordId));
});

test('a nonempty request echo does not suppress the timeout for a known RS232 setter', () => {
  const h = fixture(true), wire = Buffer.from('FE09584248434D44030332CF', 'hex');
  h.written(h.begin(null, wire));
  h.engine.receive(reply('0303', '32'));
  assert.equal(h.last().status, 'waiting');
  h.advance(5000);
  assert.equal(h.last().status, 'timeout');
  assert.equal(h.last().rxRecordId, 0);
});

test('direct HEX fallback does not track malformed, unknown, conflicting or out-of-scope requests', () => {
  for (const wire of [request('03EF'), request('0221'), request('0501'), Buffer.from('FE09584248434D44030365CF', 'hex'),
    Buffer.from('FE09584248434D440326CF', 'hex'), Buffer.concat([request('0326'), request('0327')])]) {
    assert.equal(fixture(true).begin(null, wire), null, wire.toString('hex'));
  }
  assert.equal(fixture(true).begin('lango-042', request('0326')), null);
  assert.equal(fixture(false).begin(null, request('0326')), null);
});

test('different groups with opcode 12 can have independent transactions without cross-matching', () => {
  const h = fixture();
  const display = h.begin(), mute = h.begin(MUTE, request('0212'));
  h.written(display); h.written(mute);
  h.engine.receive(reply('0212', '00'));
  assert.deepEqual(h.engine.snapshot().map(row => row.replyCheck.status), ['pending', 'pass']);
  h.engine.receive(reply('0112', '01', { id: 102 }));
  assert.deepEqual(h.engine.snapshot().map(row => row.replyCheck.status), ['pass', 'pass']);
  assert.deepEqual(h.engine.snapshot().map(row => row.rxRecordId), [102, 101]);
});

test('a timeout, delayed reply and repeated same-code send produce no definitive result', () => {
  const h = fixture(); h.written(h.begin()); h.advance(5001, false);
  h.engine.receive(reply()); assert.equal(h.last().replyCheck.status, 'pending');
  h.advance(0); assert.equal(h.last().status, 'timeout'); assert.equal(h.last().replyCheck.status, 'unverified');
  h.engine.clear();
  h.written(h.begin()); h.engine.receive(reply());
  assert.equal(h.last().status, 'ambiguous'); assert.equal(h.last().replyCheck.status, 'unverified');
  assert.equal(h.last().rxRecordId, 0);
  h.engine.endSession('serial-a'); h.written(h.begin(DISPLAY, request(), 'new'));
  h.engine.receive(reply('0112', '01', { sessionId: 'new' })); assert.equal(h.last().replyCheck.status, 'pass');
});

test('same-code overlap is inconclusive even when it consists of unchecked concatenated HEX', () => {
  const h = fixture();
  const approved = h.begin(); h.written(approved);
  assert.equal(h.begin(null, Buffer.concat([request('011E'), request()])), null);
  assert.equal(h.last().status, 'ambiguous'); assert.equal(h.last().replyCheck.status, 'unverified');
  h.engine.receive(reply()); assert.equal(h.last().rxRecordId, 0);
  const another = fixture(); h.engine.dispose();
  const first = another.begin(), second = another.begin(); another.written(first); another.written(second);
  another.engine.receive(reply());
  assert.deepEqual(another.engine.snapshot().map(row => [row.status, row.replyCheck.status]), [['ambiguous', 'unverified'], ['ambiguous', 'unverified']]);
});

test('complete CRC-validated TCL payload bytes are not standalone XBHCMD requests', () => {
  const h = fixture(); h.written(h.begin());
  const opaqueTcl = Buffer.from('AA10DDFE08584248434D440112CF4E95', 'hex');
  assert.equal(h.begin(null, opaqueTcl), null);
  assert.equal(h.last().status, 'waiting'); h.engine.receive(reply());
  assert.equal(h.last().replyCheck.status, 'pass');
});

test('write failure and session end never publish a verdict after an early complete RX', () => {
  const h = fixture(), id = h.begin(); h.engine.receive(reply()); h.written(id, true);
  assert.equal(h.last().status, 'write-failed'); assert.equal(h.last().replyCheck.status, 'unverified');
  assert.equal(h.last().replyCheck.actualHex, undefined);
  const other = fixture(), pending = other.begin(); other.engine.receive(reply()); other.engine.endSession('serial-a');
  other.written(pending); assert.equal(other.last().status, 'session-ended');
  assert.equal(other.last().replyCheck.status, 'unverified'); assert.equal(other.last().replyCheck.actualHex, undefined);
});
