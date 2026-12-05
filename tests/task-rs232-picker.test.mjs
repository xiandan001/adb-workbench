import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getProtocolParameters } from '../src/shared/rs232Protocol.js';
import { filterTaskProtocolRows, normalizeTaskReviewHex, taskCommandDisplayName, taskProtocolRestriction, taskProtocolRows, taskProtocolSnapshot } from '../src/shared/taskRs232Picker.js';

const customId = 'custom-44a45001-7ee4-4b2d-be9d-cf5ef9da668f';
const custom = { id: customId, name: 'Fixture 計時查詢', category: 'Fixture Lab', template: 'FE 08 58 42 48 43 4D 44 02 A3 CF',
  note: '', reviewed: true, replyCheck: { kind: 'range', min: 1, max: 8 } };
const find = (rows, id) => rows.find(row => row.id === id);
const prefs = (overrides = [], removed = []) => ({ version: 1, overrides, removed });

test('task search indexes every canonical row and combines name, command, wire and category filters', () => {
  const rows = taskProtocolRows(undefined, 'en-US');
  assert.equal(rows.length, 163);
  assert.equal(new Set(rows.map(row => row.id)).size, 163);
  assert.equal(rows.filter(row => row.protocol === 'xbh').length, 115);
  assert.equal(rows.filter(row => row.protocol === 'tcl').length, 48);
  const spaced = filterTaskProtocolRows(rows, { query: ' 02  37 ' }).map(row => row.id);
  assert.deepEqual(spaced, filterTaskProtocolRows(rows, { query: '0237' }).map(row => row.id));
  assert.deepEqual(spaced, filterTaskProtocolRows(rows, { query: '０２　３７' }).map(row => row.id));
  assert.ok(spaced.includes('lango-099'));
  const time = find(rows, 'lango-099');
  assert.ok(filterTaskProtocolRows(rows, { query: time.command.name }).includes(time));
  assert.ok(filterTaskProtocolRows(rows, { query: time.name, category: time.category }).includes(time));
  assert.deepEqual(filterTaskProtocolRows(rows, { query: 'LANGO-099' }).map(row => row.id), ['lango-099']);
  assert.deepEqual(filterTaskProtocolRows(rows, { query: '0237', protocol: 'tcl', category: time.category }), []);
});

test('library overrides and removed rows do not hide or alter original automation definitions', () => {
  const modified = { id: 'lango-099', name: 'Locally renamed', category: 'Fixture Lab', template: custom.template, note: '', reviewed: true };
  const rows = taskProtocolRows(prefs([modified, custom], ['lango-042']), 'zh-CN');
  assert.equal(rows.length, 164);
  assert.equal(find(rows, 'lango-099').name, '获取计时器时间');
  assert.deepEqual(taskProtocolSnapshot(find(rows, 'lango-099'), {}, 'stress'), { id: 'lango-099', hex: 'FE08584248434D440237CF' });
  assert.ok(find(rows, 'lango-042'));
  assert.deepEqual(filterTaskProtocolRows(rows, { query: 'lab', protocol: 'custom' }).map(row => row.id), [customId]);
});

test('ordinary writes and receipt-only steps can be selected for stress; factory reset cannot', () => {
  const rows = taskProtocolRows(undefined, 'zh-CN');
  const setVolume = find(rows, 'lango-042');
  assert.equal(setVolume.role, 'write');
  const snapshot = taskProtocolSnapshot(setVolume, { XX: '20' }, 'stress');
  assert.deepEqual(snapshot, { id: 'lango-042', hex: 'FE09584248434D44030314CF' });
  assert.notDeepEqual(taskProtocolSnapshot(setVolume, { XX: '35' }, 'stress'), snapshot);
  assert.throws(() => taskProtocolSnapshot(setVolume, {}));
  assert.throws(() => taskProtocolSnapshot(setVolume, { XX: '255' }));
  const reset = find(rows, 'lango-007');
  assert.equal(taskProtocolRestriction(reset, 'replay'), '');
  assert.equal(taskProtocolRestriction(reset, 'stress'), 'single-stress');
  assert.equal(taskProtocolSnapshot(reset, {}, 'stress'), null);
  assert.deepEqual(taskProtocolSnapshot(reset, {}, 'replay'), { id: reset.id, hex: reset.command.template.replace(/\s+/gu, '') });
  const ack = find(rows, 'tcl-003');
  assert.equal(ack.coverage, 'ack-only');
  assert.equal(taskProtocolRestriction(ack, 'replay'), '');
  assert.equal(taskProtocolRestriction(ack, 'stress'), '');
  assert.deepEqual(taskProtocolSnapshot(ack, {}, 'stress'), taskProtocolSnapshot(ack, {}, 'replay'));
});

test('power, shutdown, sleep, wake and reboot are selectable for stress with their original bytes', () => {
  const rows = taskProtocolRows(undefined, 'zh-CN');
  for (const id of ['lango-001', 'lango-002', 'lango-003', 'lango-004', 'lango-006']) {
    const row = find(rows, id);
    assert.equal(row.singleOnly, false, id);
    assert.equal(taskProtocolRestriction(row, 'stress'), '', id);
    assert.deepEqual(taskProtocolSnapshot(row, {}, 'stress'), { id, hex: row.command.template.replace(/\s+/gu, '') }, id);
  }
  for (const id of ['lango-007', 'lango-008', 'tcl-038']) assert.equal(taskProtocolRestriction(find(rows, id), 'stress'), 'single-stress', id);
});

test('receive-only steps keep an empty TX snapshot and reviewed frames require a valid explicit entry', () => {
  const rows = taskProtocolRows(undefined, 'zh-CN');
  for (const id of ['lango-107', 'lango-report-1', 'lango-report-2']) {
    const report = find(rows, id);
    assert.equal(report.singleKind, 'receive');
    assert.deepEqual(taskProtocolSnapshot(report, {}, 'replay'), { id, hex: '' });
    assert.equal(taskProtocolRestriction(report, 'stress'), '');
    assert.deepEqual(taskProtocolSnapshot(report, {}, 'stress'), { id, hex: '' });
  }
  const reviewed = find(rows, 'lango-105');
  assert.equal(reviewed.singleKind, 'review');
  const hex = 'FE 08 58 42 48 43 4D 44 02 1B CF';
  assert.equal(taskProtocolSnapshot(reviewed, {}, 'replay'), null, 'source frames are never auto-corrected');
  assert.equal(taskProtocolSnapshot(reviewed, {}, 'replay', { hex, confirmed: false }), null);
  assert.equal(taskProtocolSnapshot(reviewed, {}, 'replay', { hex: `${hex} 00`, confirmed: true }), null);
  assert.deepEqual(taskProtocolSnapshot(reviewed, {}, 'stress', { hex, confirmed: true }),
    reviewed.singleOnly ? null : { id: reviewed.id, hex: hex.replace(/\s+/gu, ''), reviewed: true });
  assert.deepEqual(taskProtocolSnapshot(reviewed, {}, 'replay', { hex, confirmed: true }), { id: reviewed.id, hex: hex.replace(/\s+/gu, ''), reviewed: true });
  assert.equal(normalizeTaskReviewHex(find(rows, 'tcl-044'), 'AA FE 00 08 E9 02 00 00'), '', 'accept no malformed extended frame');
});

test('formerly restricted canonical rows follow the catalogue repeatability in stress', () => {
  const rows = taskProtocolRows(undefined, 'zh-CN').filter(row => ['checked', 'receipt', 'raw'].includes(row.singleKind));
  assert.ok(rows.length > 20);
  for (const row of rows) {
    const values = Object.fromEntries(getProtocolParameters(row.command).map(parameter => [parameter.key,
      parameter.type === 'byte' ? parameter.options?.[0]?.value ?? parameter.min
        : parameter.type === 'ascii' ? 'A'.repeat(parameter.minBytes || 1) : '00'.repeat(parameter.minBytes || 1)]));
    const snapshot = taskProtocolSnapshot(row, values, 'replay');
    assert.match(snapshot.hex, /^(?:[0-9A-F]{2})+$/u, row.id);
    assert.deepEqual(taskProtocolSnapshot(row, values, 'stress'), row.singleOnly ? null : snapshot, row.id);
  }
});

test('custom output owns an independent normalized reply snapshot, not a live library pointer or confirmation', () => {
  const selected = find(taskProtocolRows(prefs([custom]), 'zh-CN'), customId);
  const snapshot = taskProtocolSnapshot(selected, {}, 'stress');
  assert.deepEqual(snapshot, { id: customId, name: custom.name, hex: 'FE08584248434D4402A3CF', replyCheck: { kind: 'range', min: 1, max: 8 } });
  assert.equal(selected.role, 'write');
  assert.equal(taskCommandDisplayName({ rs232CommandId: customId, rs232Command: snapshot }, 'en-US'), custom.name);
  const updated = { ...custom, name: 'Renamed', replyCheck: { ...custom.replyCheck, min: 6 } };
  const later = taskProtocolSnapshot(find(taskProtocolRows(prefs([updated]), 'zh-CN'), customId), {}, 'stress');
  assert.equal(later.replyCheck.min, 6);
  assert.equal(snapshot.replyCheck.min, 1);
  assert.equal(snapshot.name, custom.name);
  assert.equal(taskProtocolRestriction(find(taskProtocolRows(prefs([{ ...custom, reviewed: false }])), customId)), 'custom-review');
  const { replyCheck: _unused, ...noRule } = custom;
  assert.equal(taskProtocolSnapshot(find(taskProtocolRows(prefs([noRule])), customId), {}, 'replay'), null);
});

test('keyboard selection and custom library editing do not call a serial transport; applying only changes the task draft', () => {
  const picker = readFileSync(new URL('../src/components/TaskRs232CommandPicker.jsx', import.meta.url), 'utf8');
  const fields = readFileSync(new URL('../src/components/TaskRs232QueryFields.jsx', import.meta.url), 'utf8');
  assert.match(picker, /event\.key === 'Enter'.*choose\(active\); return;/);
  assert.match(picker, /role="combobox"[\s\S]*aria-activedescendant/);
  assert.match(picker, /onClick=\{\(\) => \{ if \(details\.snapshot\) onApply\(details\.snapshot\); \}\}/);
  assert.match(fields, /onChange\(\{ rs232CommandId: snapshot\.id, rs232Command: snapshot, .*timeoutMs: 5000/);
  assert.match(picker, /<Rs232ProtocolCommandEditor[\s\S]*replyCheckEnabled taskMode/);
  assert.doesNotMatch(picker + fields, /serialSend|serialConnect|electronAPI|taskRun|\.write\(/);
});
