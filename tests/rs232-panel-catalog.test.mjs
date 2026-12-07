import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as protocol from '../src/shared/rs232Protocol.js';
import { defaultProtocolPreferences } from '../src/shared/rs232ProtocolPreferences.js';

test('panel reuses deeply immutable defaults and overlays only changed commands', () => {
  const defaults = protocol.protocolCommandView(defaultProtocolPreferences());
  assert.equal(defaults, protocol.protocolCommandView(defaultProtocolPreferences()));
  assert.equal(defaults.length, 163);
  const original = defaults.find(command => command.id === 'lango-042');
  const base = protocol.builtinProtocolCommand(original.id);
  assert.throws(() => { original.labels['en-US'] = 'changed'; }, TypeError);
  assert.throws(() => { base.parameters[0].max = 200; }, TypeError);
  const renamed = { id: original.id, name: 'Edited volume', category: original.category, template: original.template, note: '', reviewed: true };
  const prefs = { version: 1, overrides: [renamed], removed: [defaults[0].id] };
  const view = protocol.protocolCommandView(prefs);
  assert.equal(view.length, 162);
  assert.equal(view[0], defaults[1]);
  const edited = view.find(command => command.id === original.id);
  assert.notEqual(original, edited); assert.equal(edited.modified, true);
  assert.equal(edited.labels, undefined); assert.equal(base.name, original.name);
  renamed.name = 'Later edit'; assert.equal(edited.name, 'Edited volume');
  assert.equal(protocol.protocolCommandView(prefs).find(command => command.id === original.id).name, 'Later edit');
  const mutable = protocol.listProtocolCommands();
  mutable.find(command => command.id === original.id).parameters[0].max = 200;
  assert.notEqual(original.parameters[0].max, 200);
  assert.ok(protocol.builtinProtocolCommand(defaults[0].id));
});
