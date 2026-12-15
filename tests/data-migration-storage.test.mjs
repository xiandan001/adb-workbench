import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PORTABLE_PREF_KEYS, collectMigrationPreferences, applyMigrationPreferences, readMigratedPreference } from '../src/shared/dataMigrationStorage.js';
import { PINNED_DEVICES_KEY, readPinnedDevices } from '../src/shared/deviceDiscovery.js';
import { SERIAL_PREFS_KEY, SERIAL_HISTORY_KEY, defaultSerialPreferences, readSerialPreferences } from '../src/shared/serialSettings.js';
import { SHORTCUTS_KEY, HARMONY_SHORTCUTS_KEY, defaultDeviceShortcuts, readDeviceShortcuts } from '../src/shared/deviceNavigationShortcuts.js';
import { UI_WORKSPACE_KEY, defaultUiWorkspace } from '../src/shared/workbenchUiState.js';
import { SSH_CONNECTION_MEMORY_KEY, REPRODUCTION_CONFIG_KEY, defaultSshConnectionMemory, defaultReproductionConfig, revalidateReproductionConfig } from '../src/shared/connectionPreferences.js';
const require = createRequire(import.meta.url);
const backend = require('../electron/lib/data-migration-policy.cjs');
const cursor = require('../electron/lib/ui-cursor-spec.json');

function storage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { values, getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}

test('renderer and backend preference allowlists agree exactly', () => {
  assert.deepEqual(PORTABLE_PREF_KEYS, backend.PORTABLE_PREF_KEYS);
});

test('app cursor migration accepts only known local IDs and restores the system default by removing the key', () => {
  assert.equal(cursor.key, 'adb-workbench.ui-cursor.v1');
  assert.ok(PORTABLE_PREF_KEYS.includes(cursor.key));
  const target = storage({ currentTheme: 'graphite' });
  for (const id of cursor.ids) {
    const prefs = { [cursor.key]: JSON.stringify(id) };
    const exported = collectMigrationPreferences(storage(prefs));
    assert.deepEqual(backend.normalizePreferences(exported), prefs);
    applyMigrationPreferences(prefs, target);
    assert.equal(target.getItem(cursor.key), id === 'system' ? null : prefs[cursor.key]);
    assert.equal(readMigratedPreference(cursor.key, 'system', target), id);
  }
  const previous = target.getItem(cursor.key);
  for (const raw of ['jade', '"unknown"', '"../file.svg"', '"https://fixture.invalid/icon.svg"', '"jade"'.padEnd(65),
    'null', '3', '["jade"]', '{"id":"jade"}', '"__proto__"']) {
    const prefs = { [cursor.key]: raw };
    assert.throws(() => collectMigrationPreferences(storage(prefs)));
    assert.throws(() => backend.normalizePreferences(prefs));
    assert.throws(() => applyMigrationPreferences({ currentTheme: 'light', ...prefs }, target));
    assert.equal(target.getItem(cursor.key), previous);
    assert.equal(target.getItem('currentTheme'), 'graphite');
  }
});

test('same-window cursor notification occurs once after successful migration and never on failed writes', () => {
  const previous = globalThis.window, events = [];
  const target = storage({ [cursor.key]: '"jade"' });
  globalThis.window = { dispatchEvent: event => events.push([event.type, target.getItem(cursor.key)]) };
  try {
    applyMigrationPreferences({ currentTheme: 'default' }, target);
    applyMigrationPreferences({ [cursor.key]: '"cat"' }, target, [cursor.key]);
    applyMigrationPreferences({ [cursor.key]: '"system"' }, target);
    applyMigrationPreferences({ [cursor.key]: '"orbit"' }, target);
    applyMigrationPreferences({}, target, [cursor.key]);
    const write = target.setItem;
    target.setItem = (key, raw) => { if (key === 'currentTheme') throw Error('quota'); write(key, raw); };
    assert.throws(() => applyMigrationPreferences({ [cursor.key]: '"paw"', currentTheme: 'light' }, target), /quota/);
    assert.equal(target.getItem(cursor.key), null);
    assert.deepEqual(events, ['"cat"', null, '"orbit"', null].map(raw => ['workbench:cursor-changed', raw]));
  } finally { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; }
});

test('4.7.21 portable metadata restores config only and never exports private terminal drafts or AI basket content', () => {
  const ui = { ...defaultUiWorkspace(), density: 'compact', expandedDeviceIds: ['USB-Exact'] };
  const ssh = { ...defaultSshConnectionMemory(), profileId: '10000000-0000-4000-8000-000000000001' };
  const reproduction = { ...defaultReproductionConfig(), deviceId: 'USB-Exact', selection: { video: false, logs: true, performance: false, serial: [{ workspace: 'terminal', sessionId: 'expired-serial' }], ssh: [] } };
  const source = storage({ [UI_WORKSPACE_KEY]: JSON.stringify(ui), [SSH_CONNECTION_MEMORY_KEY]: JSON.stringify(ssh), [REPRODUCTION_CONFIG_KEY]: JSON.stringify(reproduction),
    'adb-workbench.device-working-state.v1': '{private-draft}', activeDeviceId: 'do-not-migrate' });
  const transferred = collectMigrationPreferences(source), target = storage();
  assert.deepEqual(Object.keys(transferred).sort(), [UI_WORKSPACE_KEY, SSH_CONNECTION_MEMORY_KEY, REPRODUCTION_CONFIG_KEY].sort());
  applyMigrationPreferences(backend.normalizePreferences(transferred), target);
  assert.deepEqual(JSON.parse(target.getItem(UI_WORKSPACE_KEY)), ui); assert.deepEqual(JSON.parse(target.getItem(SSH_CONNECTION_MEMORY_KEY)), ssh);
  assert.deepEqual(revalidateReproductionConfig(JSON.parse(target.getItem(REPRODUCTION_CONFIG_KEY)), [], { serial: [], ssh: [] }).selection.serial, []);
  assert.equal(target.getItem('activeDeviceId'), null); assert.equal(target.getItem('adb-workbench.device-working-state.v1'), null);
  assert.equal(backend.isAllowedFile('ai-workspace-evidence-basket.json'), false);
});

test('Harmony shortcuts migrate through the real renderer allowlist without changing Android controls', () => {
  const native = defaultDeviceShortcuts('hdc:fixture'), android = defaultDeviceShortcuts();
  const source = storage({ [HARMONY_SHORTCUTS_KEY]: JSON.stringify(native) });
  const exported = collectMigrationPreferences(source);
  assert.deepEqual(Object.keys(exported), [HARMONY_SHORTCUTS_KEY]);
  const target = storage({ [SHORTCUTS_KEY]: JSON.stringify(android) });
  applyMigrationPreferences(backend.normalizePreferences(exported), target);
  assert.deepEqual(readDeviceShortcuts(target, 'hdc:fixture').config, native);
  assert.deepEqual(readDeviceShortcuts(target).config, android);
});

test('serial preferences migrate but history, COM bindings and running state never migrate', () => {
  const prefs = { ...defaultSerialPreferences(), config: { ...defaultSerialPreferences().config, baudRate: 115200 },
    favorites: [{ id: 'status', name: '状态', mode: 'hex', content: '00 ff', lineEnding: 'none' }] };
  const source = storage({ [SERIAL_PREFS_KEY]: JSON.stringify(prefs), [SERIAL_HISTORY_KEY]: '[{"content":"private"}]',
    'serial-current-port': 'COM4', 'serial-active-session': 'running' });
  const portable = collectMigrationPreferences(source);
  assert.deepEqual(Object.keys(portable), [SERIAL_PREFS_KEY]);
  const target = storage({ [SERIAL_HISTORY_KEY]: 'keep local history', 'serial-current-port': 'COM9', activeDeviceId: 'unchanged' });
  applyMigrationPreferences(backend.normalizePreferences(portable), target);
  assert.deepEqual(readSerialPreferences(target), prefs);
  assert.equal(target.getItem(SERIAL_HISTORY_KEY), 'keep local history');
  assert.equal(target.getItem('serial-current-port'), 'COM9');
  assert.equal(target.getItem('activeDeviceId'), 'unchanged');
  for (const unsafe of [{ ...prefs, path: 'COM4' }, { ...prefs, autoConnect: true }, { ...prefs, sessionId: 'running' },
    { ...prefs, config: { ...prefs.config, path: 'COM4' } },
    { ...prefs, favorites: [{ ...prefs.favorites[0], autoSend: true }] }]) {
    const input = { [SERIAL_PREFS_KEY]: JSON.stringify(unsafe) };
    assert.throws(() => backend.normalizePreferences(input));
    assert.throws(() => applyMigrationPreferences(input, target));
    assert.deepEqual(readSerialPreferences(target), prefs);
  }
  assert.throws(() => backend.normalizePreferences({ [SERIAL_HISTORY_KEY]: '[]' }));
  assert.throws(() => applyMigrationPreferences({ [SERIAL_HISTORY_KEY]: '[]' }, target));
});

test('ASCII v2 preferences migrate with old UTF-8 and HEX favorites without binding or execution state', () => {
  const prefs = { ...defaultSerialPreferences(), receiveMode: 'ascii', sendMode: 'ascii', lineEnding: 'crlf', favorites: [
    { id: 'ascii', name: 'AT', mode: 'ascii', content: 'AT', lineEnding: 'crlf' },
    { id: 'text', name: '文本', mode: 'text', content: '中文😀', lineEnding: 'lf' },
    { id: 'hex', name: '字节', mode: 'hex', content: '00 ff', lineEnding: 'none' }
  ] };
  const source = storage({ [SERIAL_PREFS_KEY]: JSON.stringify(prefs) });
  const target = storage({ activeDeviceId: 'unchanged', 'serial-current-port': 'COM9' });
  applyMigrationPreferences(backend.normalizePreferences(collectMigrationPreferences(source)), target);
  assert.deepEqual(readSerialPreferences(target), prefs);
  assert.equal(target.getItem('activeDeviceId'), 'unchanged');
  assert.equal(target.getItem('serial-current-port'), 'COM9');
  assert.equal(target.getItem(SERIAL_HISTORY_KEY), null);
  const invalid = { ...prefs, favorites: [{ ...prefs.favorites[0], content: '中' }] };
  const input = { [SERIAL_PREFS_KEY]: JSON.stringify(invalid) };
  assert.throws(() => backend.normalizePreferences(input), /ASCII/);
  assert.throws(() => applyMigrationPreferences(input, target), /ASCII/);
  assert.deepEqual(readSerialPreferences(target), prefs);
});

test('migration accepts v1 and v2 serial preferences while preserving two independent v2 configs', () => {
  const legacy = { version: 1, config: { ...defaultSerialPreferences().config, baudRate: 57600 }, receiveMode: 'ascii',
    sendMode: 'hex', lineEnding: 'crlf', favorites: [{ id: 'status', name: '状态', mode: 'ascii', content: 'AT', lineEnding: 'crlf' }] };
  const v2 = { ...legacy, version: 2, terminalConfig: { ...legacy.config, baudRate: 921600, parity: 'odd' } };
  for (const input of [legacy, v2]) {
    const raw = JSON.stringify(input);
    const source = storage({ [SERIAL_PREFS_KEY]: raw, [SERIAL_HISTORY_KEY]: 'local-only' });
    const portable = collectMigrationPreferences(source);
    assert.equal(source.getItem(SERIAL_PREFS_KEY), raw, 'export validation must not upgrade the source in place');
    const normalized = backend.normalizePreferences(portable);
    const expected = input.version === 1 ? { ...legacy, version: 2, terminalConfig: { ...legacy.config } } : v2;
    assert.deepEqual(JSON.parse(normalized[SERIAL_PREFS_KEY]), expected);
    const target = storage({ activeDeviceId: 'keep', [SERIAL_HISTORY_KEY]: 'keep-target-history' });
    applyMigrationPreferences(normalized, target);
    assert.deepEqual(readSerialPreferences(target), expected);
    assert.equal(target.getItem('activeDeviceId'), 'keep');
    assert.equal(target.getItem(SERIAL_HISTORY_KEY), 'keep-target-history');
    const directTarget = storage();
    applyMigrationPreferences(portable, directTarget);
    assert.deepEqual(readSerialPreferences(directTarget), expected);
  }
});

test('malformed v2 terminal config rejects migration before touching any existing preference', () => {
  const saved = storage({ currentTheme: 'default', [SERIAL_PREFS_KEY]: JSON.stringify(defaultSerialPreferences()) });
  const before = saved.getItem(SERIAL_PREFS_KEY);
  const invalid = { ...defaultSerialPreferences(), terminalConfig: { ...defaultSerialPreferences().config, path: 'COM3' } };
  const preferences = { currentTheme: 'tech', [SERIAL_PREFS_KEY]: JSON.stringify(invalid) };
  assert.throws(() => backend.normalizePreferences(preferences));
  assert.throws(() => applyMigrationPreferences(preferences, saved));
  assert.equal(saved.getItem('currentTheme'), 'default');
  assert.equal(saved.getItem(SERIAL_PREFS_KEY), before);
});

test('device pins migrate and restore without changing the active device or unrelated preferences', () => {
  const saved = storage({ [PINNED_DEVICES_KEY]: '["离线设备","192.168.1.2:5555"]', activeDeviceId: 'current' });
  const exported = collectMigrationPreferences(saved);
  assert.deepEqual(exported, { [PINNED_DEVICES_KEY]: '["离线设备","192.168.1.2:5555"]' });
  const target = storage({ activeDeviceId: 'target-current', unrelated: 'keep' });
  applyMigrationPreferences(backend.normalizePreferences(exported), target);
  assert.deepEqual(readPinnedDevices(target), ['离线设备', '192.168.1.2:5555']);
  assert.equal(target.getItem('activeDeviceId'), 'target-current');
  assert.equal(target.getItem('unrelated'), 'keep');
  for (const value of [null, {}, [42], [''], [' '], ['bad\u0000id'], ['x'.repeat(301)], Array(1001).fill('a')]) {
    const preferences = { [PINNED_DEVICES_KEY]: JSON.stringify(value) };
    assert.throws(() => applyMigrationPreferences(preferences, target));
    assert.throws(() => backend.normalizePreferences(preferences));
  }
  assert.deepEqual(readPinnedDevices(target), ['离线设备', '192.168.1.2:5555']);
});

test('collect copies only supported saved preferences and propagates failures', () => {
  const saved = storage({ currentTheme: 'tech', deviceNames: '{"a":"设备"}', autoUpdateEnabled: 'true', 'vip-token': 'not-exported', activeDeviceId: 'old' });
  assert.deepEqual(collectMigrationPreferences(saved), { autoUpdateEnabled: 'true', deviceNames: '{"a":"设备"}', currentTheme: 'tech' });
  assert.throws(() => collectMigrationPreferences(storage({ deviceNames: '{bad' })));
  assert.throws(() => collectMigrationPreferences({ getItem() { throw new Error('blocked'); } }), /blocked/);
});

test('apply merges only imported keys and preserves all unrelated local storage', () => {
  const saved = storage({ currentTheme: 'default', autoUpdateEnabled: 'true', 'unrelated-key': 'keep', 'vip-token': 'keep-local' });
  applyMigrationPreferences({ currentTheme: 'tech', deviceNames: '{"a":"设备"}' }, saved);
  assert.equal(saved.getItem('currentTheme'), 'tech');
  assert.equal(saved.getItem('autoUpdateEnabled'), 'true');
  assert.equal(saved.getItem('unrelated-key'), 'keep');
  assert.equal(saved.getItem('vip-token'), 'keep-local');
});

test('apply validates all keys and values before any storage write', () => {
  const saved = storage({ currentTheme: 'default' });
  for (const bad of [{ currentTheme: 'tech', 'vip-token': 'bad' }, { currentTheme: 'tech', deviceNames: '[]' },
    { currentTheme: 'tech', autoUpdateEnabled: '"true"' }, { deviceNames: '{"__proto__":{"polluted":true}}' },
    JSON.parse('{"constructor":"true"}')]) {
    assert.throws(() => applyMigrationPreferences(bad, saved));
    assert.equal(saved.getItem('currentTheme'), 'default');
  }
  assert.throws(() => applyMigrationPreferences(Object.create({ currentTheme: 'tech' }), saved));
});

test('quota failure rolls back earlier writes and removes keys originally absent', () => {
  const saved = storage({ currentTheme: 'default', untouched: 'keep' });
  const write = saved.setItem;
  saved.setItem = (key, value) => { if (key === 'packageSearchVisible') throw new Error('quota'); write(key, value); };
  assert.throws(() => applyMigrationPreferences({ currentTheme: 'tech', deviceNames: '{}', packageSearchVisible: 'false' }, saved), /quota/);
  assert.equal(saved.getItem('currentTheme'), 'default');
  assert.equal(saved.getItem('deviceNames'), null);
  assert.equal(saved.getItem('untouched'), 'keep');
});

test('explicit restoration removes only allowlisted formerly absent keys and rolls back removal on later failure', () => {
  const saved = storage({ currentTheme: 'tech', deviceNames: '{}', unrelated: 'keep' });
  applyMigrationPreferences({ currentTheme: 'default' }, saved, ['deviceNames']);
  assert.equal(saved.getItem('deviceNames'), null);
  assert.equal(saved.getItem('unrelated'), 'keep');
  assert.throws(() => applyMigrationPreferences({}, saved, ['unrelated']));
  const write = saved.setItem;
  saved.setItem = (key, value) => { if (key === 'packageSearchVisible') throw new Error('quota'); write(key, value); };
  assert.throws(() => applyMigrationPreferences({ packageSearchVisible: 'true' }, saved, ['currentTheme']), /quota/);
  assert.equal(saved.getItem('currentTheme'), 'default');
});

test('read returns raw theme, parsed objects and booleans, malformed values return fallback', () => {
  const saved = storage({ currentTheme: 'tech', deviceNames: '{"a":"设备"}', autoUpdateEnabled: 'false',
    scrcpySettings: '{"screenOff":false,"stayAwake":true,"bitrate":"8 Mbps","maxSize":"0"}' });
  assert.equal(readMigratedPreference('currentTheme', 'default', saved), 'tech');
  assert.equal(readMigratedPreference('autoUpdateEnabled', true, saved), false);
  assert.deepEqual(readMigratedPreference('deviceNames', {}, saved), { a: '设备' });
  assert.equal(readMigratedPreference('scrcpySettings', null, saved).bitrate, '8 Mbps');
  saved.setItem('scrcpySettings', '{}');
  assert.equal(readMigratedPreference('scrcpySettings', null, saved), null);
  saved.setItem('deviceNames', '{"a":42}');
  assert.deepEqual(readMigratedPreference('deviceNames', {}, saved), {});
});
