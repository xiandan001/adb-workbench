const test = require('node:test');
const assert = require('node:assert/strict');
const { listAndroidDirectory } = require('../electron/lib/android-directory-listing.cjs');

test('lists the contents of a directory alias and accepts listings without a total header', async () => {
  const result = await listAndroidDirectory('device-A', '/sdcard', async args => {
    assert.deepEqual(args, ['-s', 'device-A', 'shell', 'ls', '-la', "'/sdcard/'"]);
    return 'drwxr-xr-x 2 root root 4096 2026-12-07 10:00 First folder\n-rw-r--r-- 1 root root 12 2026-12-07 10:00 A  B.apk\n';
  });
  assert.deepEqual(result.items.map(r => [r.path, r.isDirectory]), [['/sdcard/First folder', true], ['/sdcard/A  B.apk', false]]);
});

test('keeps navigation paths literal, hides link targets from filenames, and rejects non-absolute paths', async () => {
  const result = await listAndroidDirectory('dev', "/sdcard/User's files", async args => {
    assert.equal(args.at(-1), "'/sdcard/User'\\''s files/'");
    return 'total 0\nlrwxrwxrwx 1 root root 4 2026-12-07 10:00 alias -> /storage/primary\n';
  });
  assert.equal(result.items[0].name, 'alias');
  assert.equal(result.items[0].path, "/sdcard/User's files/alias");
  await assert.rejects(listAndroidDirectory('dev', 'relative', () => assert.fail('invalid directory')), /./);
});
