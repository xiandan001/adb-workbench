const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { inspectMirrorTransfer } = require('../electron/lib/mirror-transfer.cjs');

const deviceRef = { id: 'USB-fixture', transport: 'adb', transportId: '22', generation: 8 };
const target = { deviceId: deviceRef.id, deviceRef, guard() {} };
const online = { ok: true, stdout: 'device\r\n' };
const pushed = { ok: true, stderr: 'file.txt: 1 file pushed, 0 skipped. 0.1 MB/s' };
const writable = { ok: true, stdout: 'writable\n' };
const closed = { ok: false, stderr: 'adb: error: connect failed: closed\n' };
const unknown = { connection: 'unknown', transfer: 'unknown', directory: 'unknown', reason: 'UNKNOWN' };

async function inspect(replies, full = false) {
  const calls = [];
  const result = await inspectMirrorTransfer({ ...target, full, run: async (args, options) => {
    const contents = args[2] === 'push' ? fs.readFileSync(args[4], 'utf8') : '';
    calls.push({ args, options, contents });
    return replies[calls.length - 1];
  } });
  assert.deepEqual(calls.map(call => call.args[2]), (full ? ['get-state', 'push', 'shell'] : ['push']).slice(0, replies.length));
  for (const { args, options, contents } of calls) {
    assert.deepEqual(args.slice(0, 2), ['-s', target.deviceId]);
    assert.equal(options.deviceRef, deviceRef);
    assert.equal(options.queue, false);
    assert.equal(options.background, true);
    assert.ok(options.timeoutMs > 0 && options.timeoutMs <= 1500);
    if (args[2] === 'push') {
      assert.equal(args[3], '-n');
      assert.equal(args.length, 6);
      assert.match(args[5], /^\/data\/local\/tmp\/\.veylo-[a-f\d-]+\.txt$/);
      assert.equal(contents, 'Veylo\n');
      assert.equal(fs.existsSync(args[4]), false);
    }
    if (args[2] === 'shell') {
      assert.match(args[3], /-w \/data\/local\/tmp/);
      assert.doesNotMatch(args[3], /rm |mkdir|touch|>|reboot/);
    }
  }
  return result;
}

test('fast mirror transfer is a single bounded dry run and never certifies directory access', async () => {
  assert.deepEqual(await inspect([pushed]), { connection: 'ok', transfer: 'ok', directory: 'unknown', reason: 'NONE' });
  for (const reply of [
    { ok: false, stderr: 'adb: error: dry-run not supported by the device' },
    { ok: false, stderr: "adb: unrecognized option '-n'" },
    { ok: false, stderr: 'unexpected PRIVATE-DETAILS' },
    { ok: true, stdout: '0 files pushed, 1 skipped.' }, { ok: true, stdout: '' }
  ]) assert.deepEqual(await inspect([reply]), unknown);
});

test('RK3576 transfer errors stay independent from status and directory checks', async () => {
  assert.deepEqual(await inspect([closed]), { ...unknown, transfer: 'failed', reason: 'ADB_SYNC_CLOSED' });
  assert.deepEqual(await inspect([online, closed, writable], true),
    { connection: 'ok', transfer: 'failed', directory: 'ok', reason: 'ADB_SYNC_CLOSED' });
  assert.deepEqual(await inspect([online, pushed, writable], true),
    { connection: 'ok', transfer: 'ok', directory: 'ok', reason: 'NONE' });
  assert.deepEqual(await inspect([online, pushed, { ok: true, stdout: 'denied' }], true),
    { connection: 'ok', transfer: 'ok', directory: 'failed', reason: 'ADB_WRITE_DENIED' });
  assert.deepEqual(await inspect([online, pushed, { ok: true, stdout: 'other' }], true),
    { connection: 'ok', transfer: 'ok', directory: 'unknown', reason: 'UNKNOWN' });
  assert.deepEqual(await inspect([online, { ok: false, stderr: 'dry-run not supported by the device' }, writable], true),
    { connection: 'ok', transfer: 'unknown', directory: 'ok', reason: 'UNKNOWN' });
  assert.deepEqual(await inspect([online, pushed, closed], true),
    { connection: 'ok', transfer: 'ok', directory: 'unknown', reason: 'TRANSPORT' });
});

test('unauthorized or disconnected devices are not probed further and raw errors never leave the probe', async () => {
  for (const [reply, reason] of [
    [{ ok: false, stderr: 'adb: device unauthorized PRIVATE-DETAILS' }, 'AUTHORIZATION'],
    [{ ok: true, stdout: 'offline\n' }, 'DEVICE_DISCONNECTED'],
    [{ ok: false, timedOut: true }, 'ADB_TIMEOUT']
  ]) assert.deepEqual(await inspect([reply], true), { ...unknown, connection: 'failed', reason });
  assert.deepEqual(await inspect([{ ok: false, timedOut: true }]), { ...unknown, transfer: 'failed', reason: 'ADB_TIMEOUT' });
  assert.deepEqual(await inspect([{ ok: false, stderr: 'adb: failed to copy PRIVATE: No space left on device' }]),
    { ...unknown, transfer: 'failed', reason: 'ADB_STORAGE_FULL' });
  assert.deepEqual(await inspect([{ ok: false, stderr: 'adb: error: Permission denied' }]),
    { ...unknown, transfer: 'failed', reason: 'ADB_WRITE_DENIED' });
  assert.deepEqual(await inspect([online, { ok: false, stderr: 'device offline' }], true),
    { ...unknown, connection: 'failed', reason: 'DEVICE_DISCONNECTED' });
});

test('wrong bindings do not issue commands and a local tool failure leaves no temporary probe', async () => {
  const files = [];
  const run = async args => { files.push(args[4]); throw new Error('private spawn details'); };
  for (const ref of [{ ...deviceRef, id: 'other' }, { ...deviceRef, transport: 'hdc' }]) {
    assert.deepEqual(await inspectMirrorTransfer({ ...target, deviceRef: ref, run }), unknown);
  }
  assert.equal(files.length, 0);
  assert.deepEqual(await inspectMirrorTransfer({ ...target, run }), unknown);
  assert.equal(files.length, 1);
  assert.equal(fs.existsSync(files[0]), false);
});

test('changed ownership aborts a pending probe, cleans its file and never dispatches to a replacement', async () => {
  const changed = new Error('changed');
  for (const at of [0, 1, 2, 3]) {
    const calls = [];
    await assert.rejects(inspectMirrorTransfer({ ...target, full: true,
      guard() { if (calls.length === at) throw changed; },
      run: async args => { calls.push(args); return [online, pushed, writable][calls.length - 1]; },
    }), err => err === changed);
    assert.equal(calls.length, at);
    if (at >= 2) assert.equal(fs.existsSync(calls[1][4]), false);
  }
});
