const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../electron/lib/task-rs232-policy.json');
const single = require('../electron/lib/task-rs232-single.json');
const { validateSingleFrame, matchesSingleReport, singleReportConflictsTx } = require('../electron/lib/task-rs232-single.cjs');
const xbh = require('../electron/lib/rs232-protocol-catalog.json').commands;
const tcl = require('../electron/lib/rs232-protocol-tcl.json').commands;
const { buildProtocolCommand } = require('../src/shared/rs232Protocol.js');

const xbhFrame = (key, payload = []) => Buffer.from([0xfe, 8 + payload.length, 0x58, 0x42, 0x48, 0x43, 0x4d, 0x44,
  parseInt(key.slice(0, 2), 16), parseInt(key.slice(2), 16), ...payload, 0xcf]).toString('hex').toUpperCase();

function gammaFrame(payloadLength, { selector = 2, declared = payloadLength + 8 } = {}) {
  const bytes = Buffer.alloc(payloadLength + 8);
  [bytes[0], bytes[1], bytes[4], bytes[5]] = [0xaa, 0xfe, 0xe9, selector];
  bytes.writeUInt16BE(declared, 2);
  let crc = 0xffff;
  for (const byte of bytes.subarray(0, -2)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  bytes.writeUInt16BE(crc, bytes.length - 2);
  return bytes.toString('hex').toUpperCase();
}

test('every previously manual entry has a task disposition and canonical entries match the UI builder', () => {
  assert.deepEqual(Object.keys(single).sort(), Object.keys(policy).filter(id => policy[id] === 'manual').sort());
  let checked = 0;
  for (const command of [...xbh, ...tcl]) {
    const mode = single[command.id]?.kind;
    if (!['checked', 'receipt', 'raw'].includes(mode)) continue;
    const parameters = Object.fromEntries(command.parameters.map(parameter => [parameter.key,
      parameter.type === 'ascii' ? 'SAMPLE' : parameter.options?.[0]?.value ?? parameter.min]));
    const { hex } = buildProtocolCommand(command, parameters);
    assert.equal(validateSingleFrame(command.id, hex), hex.replace(/\s/g, '').toUpperCase(), command.id);
    checked++;
  }
  assert.equal(checked, 36);
  assert.equal(single['lango-008'].kind, 'raw', 'a version-discovery response is not an upgrade verdict');
});

test('documented reversible power and ordinary operations are repeatable independently of reply evidence', () => {
  for (const id of ['lango-001', 'lango-002', 'lango-003', 'lango-004', 'lango-006', 'tcl-023']) {
    assert.equal(single[id].repeatable, true, id);
    assert.equal(single[id].transition, true, `${id}: preserve the connection-change guard`);
  }
  for (const [id, kind] of [['lango-052', 'raw'], ['lango-032', 'review'], ['lango-076', 'checked'], ['lango-report-1', 'receive'], ['tcl-005', 'receipt']]) {
    assert.equal(single[id].repeatable, true, id);
    assert.equal(single[id].kind, kind, `${id}: repeatability does not grant stronger reply evidence`);
  }
});

test('irreversible actions and uncertain device effects are not approved for repeated execution', () => {
  for (const id of ['lango-007', 'lango-008', 'lango-009', 'lango-045', 'lango-080', 'lango-092', 'lango-102', 'lango-105', 'lango-108',
    'tcl-016', 'tcl-022', 'tcl-031', 'tcl-038', 'tcl-042', 'tcl-044', 'tcl-045', 'tcl-048']) {
    assert.notEqual(single[id].repeatable, true, id);
  }
});

test('ordinary catalogue parameters stay bounded; explicitly reviewed frames keep identity and length', () => {
  assert.equal(validateSingleFrame('lango-052', xbhFrame('0324', [0x64])), xbhFrame('0324', [0x64]));
  assert.equal(validateSingleFrame('lango-052', xbhFrame('0324', [0x65])), null);
  assert.equal(validateSingleFrame('lango-052', xbhFrame('0325', [0x64]), { reviewed: true }), null);
  assert.equal(validateSingleFrame('lango-105', xbhFrame('021B', [1])), null);
  assert.equal(validateSingleFrame('lango-105', xbhFrame('021B', [1]), { reviewed: true }), xbhFrame('021B', [1]));
  assert.equal(validateSingleFrame('lango-105', 'FE08584248434D44021B01CF', { reviewed: true }), null);
  assert.equal(validateSingleFrame('lango-045', xbhFrame('0144'), { reviewed: true }), null);
  assert.equal(validateSingleFrame('lango-092', xbhFrame('0316', [1]), { reviewed: true }), null, 'do not send the similarly coded setter under the getter label');
  assert.equal(validateSingleFrame('lango-report-3', xbhFrame('05A0', [1]), { reviewed: true }), xbhFrame('05A0', [1]));
  assert.equal(validateSingleFrame('lango-report-4', xbhFrame('05A1'), { reviewed: true }), xbhFrame('05A1'));
  assert.equal(validateSingleFrame('lango-report-4', xbhFrame('05A0'), { reviewed: true }), null);
  assert.equal(validateSingleFrame('lango-report-2', xbhFrame('0502'), { reviewed: true }), null);
});

test('explicit Gamma frame validates CRC, exact group, whole length and bounded payload', () => {
  const frame = gammaFrame(256);
  assert.equal(validateSingleFrame('tcl-044', frame), null);
  assert.equal(validateSingleFrame('tcl-044', frame, { reviewed: true }), frame);
  assert.equal(validateSingleFrame('tcl-044', gammaFrame(255), { reviewed: true }), null);
  assert.equal(validateSingleFrame('tcl-044', gammaFrame(16376), { reviewed: true })?.length, 32768);
  assert.equal(validateSingleFrame('tcl-044', gammaFrame(16377), { reviewed: true }), null);
  assert.equal(validateSingleFrame('tcl-044', gammaFrame(256, { declared: 256 }), { reviewed: true }), null);
  assert.equal(validateSingleFrame('tcl-044', gammaFrame(256, { selector: 1 }), { reviewed: true }), null);
  assert.equal(validateSingleFrame('tcl-044', `${frame.slice(0, -1)}${frame.endsWith('0') ? '1' : '0'}`, { reviewed: true }), null);
});

test('receive-only matching validates whole RX frames and never accepts a report as TX', () => {
  const timer = xbhFrame('0501', [1]), timerCompleted = xbhFrame('0501', [4]);
  assert.equal(matchesSingleReport('lango-report-1', timer), true);
  assert.equal(matchesSingleReport('lango-report-1', timerCompleted), true);
  assert.equal(matchesSingleReport('lango-report-1', xbhFrame('0501', [0])), false);
  assert.equal(matchesSingleReport('lango-report-1', xbhFrame('0501', [1, 2])), false);
  assert.equal(matchesSingleReport('lango-report-1', 'FE0A584248434D44050101CF'), false);
  assert.equal(validateSingleFrame('lango-report-1', timer, { reviewed: true }), null);
  const keypress = xbhFrame('0502', [1]);
  assert.equal(matchesSingleReport('lango-report-2', keypress), true);
  assert.equal(matchesSingleReport('lango-report-2', xbhFrame('0502')), false, 'never count matching-shaped outgoing request');
  assert.equal(matchesSingleReport('lango-report-2', keypress + keypress), false);
  const microphone = xbhFrame('0401', Buffer.from('-12.31 -5.999'));
  assert.equal(matchesSingleReport('lango-107', microphone), true);
  assert.equal(matchesSingleReport('lango-107', xbhFrame('0401', Buffer.from('-12.31  -5.999'))), false);
  assert.equal(matchesSingleReport('lango-107', xbhFrame('0401', Buffer.from('test evidence'))), false);
});

test('same-session host TX conflicts can be recognized within concatenated records', () => {
  const hostA = xbhFrame('0501'), hostB = xbhFrame('0502'), unrelated = xbhFrame('0303', [1]);
  assert.equal(singleReportConflictsTx('lango-report-1', unrelated + hostA + unrelated), true);
  assert.equal(singleReportConflictsTx('lango-report-2', hostA + unrelated + hostB), true);
  assert.equal(singleReportConflictsTx('lango-report-2', hostA), false);
  assert.equal(singleReportConflictsTx('lango-report-2', 'A' + hostB + 'A'), false, 'unaligned nibbles are not a complete frame');
  assert.equal(singleReportConflictsTx('lango-report-2', hostB.slice(0, -2)), false);
  assert.equal(singleReportConflictsTx('lango-107', hostA + hostB), false);
  assert.equal(singleReportConflictsTx('lango-107', xbhFrame('0401', Buffer.from('-12.31 -5.999'))), true, 'a manually emitted microphone frame can echo');
});
