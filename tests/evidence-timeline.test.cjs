const assert = require('node:assert/strict');
const test = require('node:test');
const { createEvidenceTimeline, resolveEvidenceName, readContextLines, indexContextLines } = require('../electron/lib/evidence-timeline.cjs');

const prefix = 'evidence/';
const manifestName = `${prefix}run-result.json`;
const at = second => `2026-12-04T04:01:${String(second).padStart(2, '0')}.000Z`;
const taskStep = (id, second, fields = {}) => ({ id, index: 0, type: 'rs232Query', label: id, status: 'failed',
  startedAt: at(0), endedAt: at(second), ...fields });
function fixture(files) {
  const contents = Object.fromEntries(Object.entries(files).map(([name, value]) => [`${prefix}${name}`, value]));
  const entries = new Map(Object.entries(contents).map(([name, value]) => [name, { name, kind: 'text', bytes: Buffer.byteLength(value) }]));
  return { entries, readText: async (name, maxBytes) => {
    assert(entries.has(name));
    assert(entries.get(name).bytes <= maxBytes);
    return contents[name];
  } };
}
const jsonl = values => values.map(row => JSON.stringify(row)).join('\n') + '\n';

test('task timeline orders failures across devices and de-duplicates mirrored stress steps', async () => {
  const root = 'D:\\runs\\one';
  const late = taskStep('late', 24, { artifact: `${root}\\rs232\\late.log` });
  const early = taskStep('early', 11, { roundIndex: 2, artifact: `${root}\\rs232\\early.log` });
  const input = fixture({ 'run-result.json': JSON.stringify({ schemaVersion: 1, artifactDir: root, startedAt: at(0),
    deviceRuns: [{ originalDeviceId: 'd1', steps: [late] }, { originalDeviceId: 'd2', steps: [early], stressRounds: [{ index: 2, steps: [early] }] }] }),
  'rs232/late.log': 'later error', 'rs232/early.log': 'earlier error' });
  const data = await createEvidenceTimeline({ type: 'task', ...input });
  assert.equal(data.events.length, 2);
  assert.deepEqual(data.events.map(({ label, deviceId, round, references }) => [label, deviceId, round, references[0].name]), [
    ['early', 'd2', 2, 'evidence/rs232/early.log'], ['late', 'd1', null, 'evidence/rs232/late.log']]);
  assert.equal(data.firstAnomalyId, data.events[0].id);
  assert.equal(data.events[0].kind, 'step');
});

test('reproduction uses one host clock, preserves collection-relative TX/RX and never flags a note as a fault', async () => {
  const input = fixture({
    'serial-rs232.jsonl': jsonl([{ offsetMs: 700, sourceTime: 'host-receipt', text: jsonl([
      { id: 1, time: Date.parse(at(35)), direction: 'TX', text: 'FE 08' },
      { id: 2, time: Date.parse(at(3)), direction: 'RX', text: 'FE 09' }
    ]) }]),
    'device-timeline.jsonl': jsonl([{ offsetMs: 950, sourceTime: 'host-receipt', text: '12-04 12:01:00.000  100  200 E AndroidRuntime: FATAL EXCEPTION: main' }]),
    'performance.jsonl': jsonl([{ offsetMs: 500, sourceTime: 'host-sample', snapshot: { cpu: { usage: 90 } } }]),
    'device.log': 'legacy text without clock mapping' });
  const info = { clockBasis: 'host-monotonic', deviceId: 'unit-test', files: [...input.entries].map(([name]) => ({ name: name.slice(prefix.length) })),
    markers: [{ note: '观察', offsetMs: 100, videoOffsetMs: null }] };
  const data = await createEvidenceTimeline({ type: 'reproduction', info, ...input });
  assert.deepEqual(data.events.map(row => [row.kind, row.offsetMs]), [['marker', 100], ['sample', 500], ['tx', 700], ['rx', 700], ['log', 950]]);
  assert.equal(data.events[2].timing, 'approximate');
  assert.equal(data.events[2].references[0].line, 1);
  assert.equal(data.firstAnomalyId, data.events.at(-1).id);
  assert.deepEqual(data.unaligned, ['evidence/device.log']);
});

test('invalid optional source does not remove healthy events; old package timestamps are not promoted to aligned', async () => {
  const input = fixture({ 'serial-rs232.jsonl': 'bad json\n', 'device.log': 'old data' });
  const info = { markers: [{ note: '旧标记', offsetMs: 100, videoOffsetMs: null }], files: [...input.entries].map(([name]) => ({ name: name.slice(prefix.length) })) };
  const data = await createEvidenceTimeline({ type: 'reproduction', info, ...input });
  assert.equal(data.events[0].offsetMs, null);
  assert.equal(data.events[0].timing, 'unknown');
  assert.equal(data.firstAnomalyId, null);
  assert.equal(data.partial, true);
});

test('evidence names never escape the archive or rely on a basename', () => {
  const { entries } = fixture({ 'rs232/frame.log': 'in', 'frame.log': 'other', 'untouched.log': 'protected' });
  assert.equal(resolveEvidenceName('C:\\root\\task', 'C:\\root\\task\\rs232\\frame.log', entries), 'evidence/rs232/frame.log');
  assert.equal(resolveEvidenceName('/var/task', '/var/task/rs232/frame.log', entries), 'evidence/rs232/frame.log');
  assert.equal(resolveEvidenceName('C:\\root\\task', 'rs232\\frame.log', entries), 'evidence/rs232/frame.log');
  for (const candidate of ['C:\\root\\task2\\rs232\\frame.log', 'D:\\root\\task\\frame.log', 'C:\\root\\task\\rs232\\..\\frame.log',
    '../untouched.log', 'C:\\root\\task\\other\\frame.log', 'file:///C:/root/task/untouched.log', '\\\\host\\path\\frame.log']) {
    assert.equal(resolveEvidenceName('C:\\root\\task', candidate, entries), null, candidate);
  }
  assert.equal(entries.has(manifestName), false);
});

test('archive line jumps show bounded adjacent evidence, not an arbitrary alternate path', () => {
  assert.deepEqual(readContextLines('一\r\n二\r\n三\r\n四\r\n五\r\n六', 4), { startLine: 2, text: '二\n三\n四\n五\n六' });
  assert.equal(readContextLines('only one', 3), null);
  const text = Array.from({ length: 1000 }, (_, i) => (i % 7 === 0 ? '' : String(i))).join('\r\n') + '\r\n';
  const offsets = indexContextLines(text);
  assert.ok(offsets.length <= 1 + 1000 / 128);
  for (const line of [1, 127, 128, 129, 650, 999, 1000, 1001]) assert.deepEqual(readContextLines(text, line, offsets), readContextLines(text, line));
});
