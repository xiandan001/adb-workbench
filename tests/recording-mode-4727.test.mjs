import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'rolldown/utils';
import { recordingModeSelection } from '../src/shared/recordingWorkspace.js';

test('compact recording switches in one click, only describes logs when selected and locks during capture', () => {
  const source = fs.readFileSync(new URL('../src/components/RecordingModeControl.jsx', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace('export default function', 'function');
  const { code } = transformSync('RecordingModeControl.jsx', source, { jsx: { runtime: 'classic' } });
  const React = { Fragment: 'fragment', createElement: (type, props, ...children) => ({ type, props, children }) };
  const render = runInNewContext(code + '\nRecordingModeControl', { React, recordingModeSelection, useLocale() {}, tr: t => t });
  const changes = [];
  const view = (preferredWithLogs, session) => {
    const root = render({ compact: true, theme: {}, preferredWithLogs, recording: { loaded: true, session }, onChange: value => changes.push(value) });
    const [caption, group] = root.children[0].children;
    return { note: caption.children[1], buttons: group.children.flat() };
  };
  const idle = view(false);
  assert.ok(!idle.note);
  assert.equal(idle.buttons.length, 2);
  idle.buttons[1].props.onClick();
  assert.deepEqual(changes, [true]);
  const active = view(false, { status: 'recording', withLogs: true });
  assert.match(active.note.children[0], /100 MB/);
  assert.equal(active.buttons[1].props['aria-pressed'], true);
  assert.ok(active.buttons.every(button => button.props.disabled));
  active.buttons[0].props.onClick();
  assert.deepEqual(changes, [true]);
});

test('recording mode shows the active immutable session choice rather than a changed preference', () => {
  for (const status of ['starting', 'recording', 'stopping', 'saving']) {
    assert.deepEqual(recordingModeSelection({ loaded: true, pending: false, session: { status, withLogs: true } }, false), { active: true, withLogs: true, locked: true });
    assert.equal(recordingModeSelection({ loaded: true, session: { status, withLogs: false } }, true).withLogs, false);
  }
});
test('idle default is off, stored mode is retained, and pending or unloaded controls cannot change it', () => {
  assert.deepEqual(recordingModeSelection({ loaded: true, pending: false }, false), { active: false, withLogs: false, locked: false });
  assert.equal(recordingModeSelection({ loaded: true }, true).withLogs, true);
  assert.equal(recordingModeSelection({ loaded: false }, true).locked, true);
  assert.equal(recordingModeSelection({ loaded: true, pending: true }, true).locked, true);
});
test('compact mode uses an always-present mode control and does not hide effective log collection behind more tools', () => {
  const card = fs.readFileSync(new URL('../src/components/DeviceCard.jsx', import.meta.url), 'utf8');
  assert.match(card, /<RecordingModeControl recording=\{recording\} preferredWithLogs=\{recordWithLogs\}/);
  assert.doesNotMatch(card, /showSecondaryTools && <RecordingModeControl/);
  assert.match(card, /recording\.start\(\{ withLogs: recordWithLogs \}\)/);
  const mode = fs.readFileSync(new URL('../src/components/RecordingModeControl.jsx', import.meta.url), 'utf8');
  assert.match(mode, /if \(!mode.locked\) onChange/); assert.doesNotMatch(mode, /serialConnect|recording\.start|aiWorkspace/);
});
