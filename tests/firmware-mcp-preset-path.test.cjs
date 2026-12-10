'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { resolvePresetEntry } = require('../electron/lib/firmware-mcp-preset-path.cjs');

const windows = { skip: process.platform !== 'win32' };
async function fixture(t) {
  const base = await fs.realpath(tmpdir());
  const root = await fs.mkdtemp(path.join(base, 'veylo-preset-path-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)).toLowerCase(), base.toLowerCase());
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}

test('MTK selects the exact manifest layout case-insensitively, not a scatter or other subtree', windows, async t => {
  const root = await fixture(t);
  const agent = path.join(root, 'Download_Agent');
  const unrelated = path.join(root, 'other');
  await fs.mkdir(agent);
  await fs.mkdir(unrelated);
  await fs.writeFile(path.join(root, 'MT8189_Android_scatter.xml'), '');
  await fs.writeFile(path.join(unrelated, 'flash.xml'), '');
  const manifest = path.join(agent, 'FLASH.XML');
  await fs.writeFile(manifest, '');
  assert.equal(await resolvePresetEntry('mtk', root.replaceAll('\\', '/') + '/'), manifest);
  assert.equal(await resolvePresetEntry('mtk', manifest), manifest);
  assert.equal(await resolvePresetEntry('mtk', agent), manifest);
  const top = path.join(root, 'flash.xml');
  await fs.writeFile(top, '');
  await assert.rejects(resolvePresetEntry('mtk', root), { code: 'FIRMWARE_PRESET_ENTRY_AMBIGUOUS' });
  assert.equal(await resolvePresetEntry('mtk', top), top);
});

test('RK directory needs a single top-level IMG, and an explicit image can disambiguate', windows, async t => {
  const root = await fixture(t);
  const folder = path.join(root, 'other');
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, 'hidden.img'), '');
  await assert.rejects(resolvePresetEntry('rk', root), { code: 'FIRMWARE_PRESET_ENTRY_NOT_FOUND' });
  const img = path.join(root, 'update.IMG');
  await fs.writeFile(img, '');
  assert.equal(await resolvePresetEntry('rk', root), img);
  await fs.writeFile(path.join(root, 'duplicate.img'), '');
  await assert.rejects(resolvePresetEntry('rk', root), { code: 'FIRMWARE_PRESET_ENTRY_AMBIGUOUS' });
  assert.equal(await resolvePresetEntry('rk', img), img);
  await assert.rejects(resolvePresetEntry('mtk', img), { code: 'FIRMWARE_PRESET_ENTRY_NOT_FOUND' });
});

test('rejects UNC, ADS, reserved names, Windows aliases and parent segments before resolving', windows, async () => {
  for (const unsafe of ['C:relative.img', '\\\\example.invalid\\bundle\\update.img', '\\\\?\\C:\\firmware\\update.img', 'C:/firmware/a.img:stream',
    'C:/firmware/../update.img', 'C:/firmware/./update.img', 'C:/firmware/COM¹.img', 'C:/firmware/NUL.xml', 'C:/firmware/a.img.',
    'C:/firmware /a.img', 'C:/firmware//a.img', 'C:/firmware/a?.img', 'C:/']) {
    await assert.rejects(resolvePresetEntry('rk', unsafe), { code: 'FIRMWARE_PRESET_PATH_INVALID' }, unsafe);
  }
});

test('rejects an explicit path through a junction and refuses junction entry candidates', windows, async t => {
  const root = await fixture(t);
  const actual = path.join(root, 'real');
  const outer = path.join(root, 'visible');
  await fs.mkdir(actual);
  await fs.mkdir(outer);
  await fs.writeFile(path.join(actual, 'flash.xml'), '');
  const junction = path.join(outer, 'download_agent');
  await fs.symlink(actual, junction, 'junction');
  await assert.rejects(resolvePresetEntry('mtk', path.join(junction, 'flash.xml')), { code: 'FIRMWARE_PRESET_PATH_INVALID' });
  await assert.rejects(resolvePresetEntry('mtk', outer), { code: 'FIRMWARE_PRESET_PATH_INVALID' });
});

test('applies a hard directory entry budget without limiting explicit file selection', windows, async t => {
  const root = await fixture(t);
  const img = path.join(root, 'image.img');
  await fs.writeFile(img, '');
  for (let index = 0; index < 256; index++) await fs.writeFile(path.join(root, `unrelated-${index}.txt`), '');
  await assert.rejects(resolvePresetEntry('rk', root), { code: 'FIRMWARE_PRESET_PATH_INVALID' });
  assert.equal(await resolvePresetEntry('rk', img), img);
});
