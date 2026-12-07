import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirectoryLoader, directoryListing } from '../src/shared/deviceDirectoryRequests.js';

test('latest navigation wins per device; repeated pending reads share a listing', async () => {
  let entries = {}, reads = [];
  const browse = createDirectoryLoader((id, path) => new Promise(resolve => reads.push({ id, path, resolve })),
    (device, patch) => { entries[device.id] = { ...directoryListing(entries, device), ...patch, generation: device.generation }; });
  const a = { id: 'A', generation: 1 }, b = { id: 'B', generation: 1 };
  const old = browse(a, '/system'), same = browse(a, '/system'), other = browse(b, '/'), latest = browse(a, '/product');
  assert.equal(reads.length, 3);
  reads[2].resolve({ currentPath: '/product', items: [] }); await latest;
  reads[0].resolve({ currentPath: '/system', items: ['wrong'] }); await Promise.all([old, same]);
  assert.equal(directoryListing(entries, a).path, '/product');
  assert.equal(directoryListing(entries, b).loading, true);
  reads[1].resolve({ currentPath: '/', items: ['ok'] }); await other;
  assert.deepEqual(directoryListing(entries, b).items, ['ok']);
  assert.equal(directoryListing(entries, { ...a, generation: 2 }).loaded, undefined);
});

test('a failed navigation keeps the previous listing, and retry can resolve to an empty folder', async () => {
  let entry = {}, fail = false;
  const device = { id: 'A', generation: 0 };
  const browse = createDirectoryLoader(async (_id, path) => {
    if (fail) throw Error('denied');
    return { currentPath: path, items: [] };
  }, (_device, patch) => { entry = { ...entry, ...patch }; });
  await browse(device, '/good'); fail = true; await browse(device, '/private');
  assert.equal(entry.path, '/good'); assert.equal(entry.error, 'denied'); assert.equal(entry.loading, false);
  fail = false; await browse(device, '/private');
  assert.equal(entry.path, '/private'); assert.equal(entry.loaded, true); assert.equal(entry.error, '');
});
