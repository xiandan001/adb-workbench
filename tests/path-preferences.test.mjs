import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { createPathPreferences, emptyPaths } from '../src/shared/pathPreferences.js';

function editor(save, saveOnClose) {
  let timer, errors = 0;
  const applied = [];
  const form = createPathPreferences({ save, saveOnClose, onChange: value => applied.push(value), onError: () => { errors++; },
    schedule: callback => { timer = callback; return 1; }, cancel: () => { timer = undefined; } });
  return { form, applied, idle: () => timer?.(), get errors() { return errors; } };
}

function driver(body) {
  const file = new URL('../electron/lib/settings.cjs', import.meta.url), load = createRequire(file);
  const counts = { read: 0, write: 0, sync: 0 }, handlers = {}, events = {};
  const io = { promises: { readFile: async () => { counts.read++; return body; }, mkdir: async () => {},
    open: async () => { let temp; return { writeFile: async v => { counts.write++; temp = v; }, sync: async () => { counts.sync++; }, close: async () => { io.temp = temp; } }; },
    rename: async () => { body = io.temp; }, unlink: async () => {} } };
  const owner = { isDestroyed: () => false, webContents: { mainFrame: {} } };
  const context = { module: { exports: {} }, console, require: n => n === 'electron' ? { app: { getPath: () => '/mock' } } : n === 'fs' ? io : load(n) };
  vm.runInNewContext(readFileSync(file, 'utf8'), context);
  context.module.exports.register({ handle: (k, fn) => { handlers[k] = fn; }, on: (k, fn) => { events[k] = fn; } }, () => owner);
  return { counts, load: async () => context.module.exports.readSettings(), save: patch => handlers['settings:savePatch']({}, patch),
    async close(patch, foreign = false) { const event = { sender: owner.webContents, senderFrame: foreign ? {} : owner.webContents.mainFrame };
      await events['settings:flushPathPreferences'](event, patch); return event.returnValue.success; } };
}

test('six paths hydrate without writing, a burst is one fsync, and clear persists default across restart', async () => {
  const path = 'D:/QA/Case01/screenshots', disk = driver('{}'), e = editor(disk.save);
  assert.equal(path.length, 24); e.form.hydrate(await disk.load());
  for (let i = 1; i <= path.length; i++) e.form.edit('screenshotPath', path.slice(0, i));
  assert.equal(e.applied.length, 1, 'typing updates only field subscribers');
  assert.equal(e.form.value('screenshotPath'), path); assert.equal(disk.counts.sync, 0);
  await e.idle(); assert.equal(disk.counts.sync, 1);
  e.form.edit('screenshotPath', ''); await e.form.flush();
  assert.equal(disk.counts.sync, 2); assert.equal((await disk.load()).screenshotPath, '');
  const reopened = editor(disk.save); reopened.form.hydrate(await disk.load());
  assert.deepEqual(reopened.applied.at(-1), emptyPaths());
  for (const key of Object.keys(emptyPaths())) reopened.form.edit(key, '');
  await reopened.form.flush(); assert.equal(disk.counts.sync, 2);
});

test('slow reads and late writes do not clobber more recent drafts; lost saves retain input and are retryable', async () => {
  let release; const calls = [];
  const e = editor(patch => { calls.push(patch); return new Promise(r => { release = r; }); });
  e.form.edit('qualityCenterPath', 'A'); const first = e.form.flush();
  e.form.edit('qualityCenterPath', 'B'); const second = e.form.flush();
  e.form.hydrate({ qualityCenterPath: 'old', inspectionPath: 'keep' });
  assert.equal(e.form.value('qualityCenterPath'), 'B'); assert.equal(e.form.value('inspectionPath'), 'keep');
  release({ success:true }); await first; await Promise.resolve();
  assert.deepEqual(calls, [{ qualityCenterPath:'A' }, { qualityCenterPath:'B' }]);
  release({ success:false }); assert.equal(await second, false); assert.equal(e.errors, 1);
  const retry = e.form.flush(); release({success:true}); assert.equal(await retry, true);
  assert.equal(e.form.value('qualityCenterPath'), 'B');
});

test('only dirty path values flush before unload; failures prevent silently discarding edits', async () => {
  const calls = []; let ok = false;
  const e = editor(async () => ({success:true}), patch => { calls.push(patch); return {success:ok}; });
  assert.equal(e.form.flushOnClose(), true); assert.equal(calls.length, 0);
  e.form.edit('taskCenterPath','Z'); assert.equal(e.form.flushOnClose(), false); assert.equal(e.form.value('taskCenterPath'),'Z');
  ok = true; assert.equal(e.form.flushOnClose(), true); assert.equal(e.form.flushOnClose(), true); assert.equal(calls.length, 2);
  const disk = driver('{}');
  assert.equal(await disk.close({locale:'en-US'}), false);
  assert.equal(await disk.close({qualityCenterPath:'not saved'}, true), false); assert.equal(disk.counts.write, 0);
  const first = disk.save({ qualityCenterPath:'A' });
  assert.equal(await disk.close({qualityCenterPath:'B'}),true); await first;
  assert.equal((await disk.load()).qualityCenterPath,'B');
  assert.equal(await disk.close({qualityCenterPath:'B'}),true); assert.equal(disk.counts.sync, 2);
});
