import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readMigratedPreference as readStartup } from '../src/shared/workbenchStartupPreferences.js';
import { readMigratedPreference as readFull } from '../src/shared/dataMigrationStorage.js';

test('first-render preferences keep exactly the same validation and fallback as full migration', () => {
  for (const [key, raw, valid] of [
    ['deviceNames', '{"fixture":"Lab device"}', true], ['deviceNames', '{"fixture":""}', false],
    ['deviceNames', '{"fixture":{"__proto__":{}}}', false], ['deviceNames', '[]', false],
    ['currentTheme', 'graphite', true], ['currentTheme', '../invalid', false],
    ['scrcpySettings', '{"screenOff":true,"stayAwake":false,"bitrate":"4 Mbps","maxSize":"1280"}', true],
    ['scrcpySettings', '{"screenOff":true,"stayAwake":false,"bitrate":"0 Mbps","maxSize":"1280"}', false],
    ['currentTheme', null, false],
  ]) {
    const storage = { getItem: k => { assert.equal(k, key); return raw; } };
    assert.deepEqual(readStartup(key, null, storage), readFull(key, null, storage));
    assert.equal(readStartup(key, null, storage) !== null, valid);
  }
});

test('common first-render dependencies do not import complete migration and protocol catalogs eagerly', () => {
  const get = file => readFileSync(new URL('../src/' + file, import.meta.url),'utf8');
  assert.doesNotMatch(get('App.jsx'), /^import .*from ['"].*\/(?:TaskCenter|SerialPanel|QualityWorkspace|dataMigrationStorage|DataMigrationSettings)(?:\.jsx?)?['"]/m);
  assert.doesNotMatch(get('shared/dataMigrationBootstrap.js'), /^import .*dataMigrationStorage/m);
  assert.doesNotMatch(get('shared/workbenchStartupPreferences.js'), /rs232Protocol|dataMigrationStorage/);
});
