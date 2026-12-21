const test = require('node:test');
const assert = require('node:assert/strict');
const { createAcceptance, makeInspector } = require('../electron/lib/post-flash-acceptance.cjs');
const { acceptedFlashProfiles } = require('../electron/lib/firmware-direct-profiles.cjs');

function fixture(platform, options = {}) {
  const profile = acceptedFlashProfiles.find(row => row.platform === platform);
  const usb = { serial: 'DEVICE-91928', location: 'portA', vid: profile.adbVids[0], identity: 'usb-one' };
  const inventory = { ok: true, adb: [usb] };
  const receipt = { platform, jobId: 'job', product: profile.product, writtenAt: Date.now(), firmwareId: 'package',
    location: platform === 'rk' ? usb.location : undefined, preexisting: ['portB'], preexistingSerials: ['OLD-DEVICE'] };
  const commands = [], records = [];
  const state = {
    detail: 'device product:' + profile.product + ' transport_id:42',
    values: ['1', 'release-9', '0', '1', 'hw-r2', '', profile.product, profile.boardPlatform,
      '14', 'Service package: found', 'Physical size: 3840x2160', 'mWakefulness=Awake', ''],
  };
  const inspect = makeInspector(async () => inventory, async args => {
    commands.push(args);
    if (args[0] === 'devices') return { ok: true, stdout: 'daemon start\nList of devices attached\n' +
      usb.serial + ' ' + state.detail + '\n' };
    state.onShell?.();
    return { ok: true, stdout: state.values.join('__V6_LINE__') };
  });
  const manager = createAcceptance({ profiles: acceptedFlashProfiles, inspect, publish: row => records.push(row),
    timeoutMs: 200, pollMs: 3, ...options });
  const run = async () => {
    manager.written(receipt);
    await manager.finished();
    return records.at(-1);
  };
  return { usb, inventory, state, receipt, commands, records, manager, run };
}

for (const platform of ['rk', 'mtk']) test(platform + ': a verified new USB target needs no selected ADB device or station', async () => {
  const f = fixture(platform);
  f.inventory.adb.push({ ...f.usb, location: 'portB', serial: 'OLD-DEVICE' });
  const result = await f.run();
  assert.equal(result.automatic, true);
  assert.equal(result.phase, 'done');
  assert.deepEqual([result.write, result.boot, result.adb, result.functional], ['written', 'pass', 'pass', 'pass']);
  assert.equal(result.checks.android.actual, '14');
  assert.equal(result.checks.build.actual, 'release-9');
  assert.equal(result.checks.build.status, 'observed');
  assert.equal(result.checks.wifi.status, 'observed');
  assert.equal(result.checks.bluetooth.connection, null);
  assert.equal(result.checks.display.actual, '3840x2160');
  assert.equal(result.checks.packages.status, 'pass');
  assert.equal(result.proof.source, 'usb-auto-product');
  assert.ok(!JSON.stringify(f.records).includes(f.usb.serial));
  assert.equal(f.commands.length, 3);
  assert.deepEqual(f.commands[1].slice(0, 3), ['-t', '42', 'shell']);
  assert.doesNotMatch(f.commands[1][3], /\b(?:input|am|reboot|setprop|start|stop|su|install)\b|settings put/);
  for (const probe of ['sys.boot_completed', 'ro.build.version.release', 'ro.board.platform', 'wm size', 'service check package'])
    assert.ok(f.commands[1][3].includes(probe));
});

test('an explicit station plan takes precedence; build mismatch does not undo writing or completed boot', async () => {
  const station = { id: 'station', revision: 2, deviceId: 'DEVICE-91928' };
  const f = fixture('rk', { stations: async () => [station] });
  await f.manager.prepare(f.receipt, { stationId: station.id, revision: 2, build: 'expected' });
  const result = await f.run();
  assert.equal(result.automatic, false);
  assert.equal(result.boot, 'pass');
  assert.equal(result.write, 'written');
  assert.equal(result.proof.source, 'usb-station-product');
  assert.equal(result.checks.build.status, 'fail');
  assert.equal(result.functional, 'fail');
});

test('standby, an unavailable read and a missing system service are separate observations', async () => {
  const f = fixture('mtk');
  f.state.values[11] = 'mWakefulness=Asleep';
  f.state.values[9] = 'Service package: not found';
  const failed = await f.run();
  assert.equal(failed.boot, 'pass');
  assert.equal(failed.checks.wake.actual, 'Asleep');
  assert.equal(failed.functional, 'fail');
  const unreadable = fixture('rk');
  unreadable.state.values[1] = 'Permission denied';
  assert.equal((await unreadable.run()).functional, 'unknown');
});

test('no shell command for an ambiguous, unrelated or previously connected USB target', async () => {
  for (const setup of [
    f => f.inventory.adb.push({ ...f.usb, serial: 'OTHER-DEVICE', location: 'portC' }),
    f => f.inventory.adb.push({ ...f.usb, location: 'portC' }),
    f => f.receipt.preexistingSerials.push(f.usb.serial),
    f => { f.usb.vid = 'ffff'; },
    f => { f.usb.serial = '0123456789ABCDEF'; },
    f => { f.state.detail = 'device product:other transport_id:42'; },
    f => { f.state.detail += '\nOTHER-DEVICE device product:other transport_id:42'; },
    f => { f.state.detail += '\n' + f.usb.serial + ' offline'; },
  ]) {
    const f = fixture('mtk', { timeoutMs: 25 });
    setup(f);
    const result = await f.run();
    assert.equal(result.boot, 'unknown');
    assert.ok(f.commands.every(args => args[0] === 'devices'));
  }
});

test('a model, board, transport or identity change between samples invalidates the result', async () => {
  for (const setup of [
    f => { f.state.values[6] = 'Other model'; },
    f => { f.state.values[7] = 'Other platform'; },
    f => { f.state.onShell = () => { f.state.detail = f.state.detail.replace('42', '43'); }; },
    f => { f.state.onShell = () => { f.usb.identity = 'usb-two'; }; },
  ]) {
    const f = fixture('rk');
    setup(f);
    const result = await f.run();
    assert.equal(result.phase, 'changed');
    assert.equal(result.reason, 'mismatch');
    assert.equal(result.boot, 'unknown');
    assert.deepEqual(result.checks, {});
  }
});

test('disconnected, offline, unauthorized, booting and malformed reports time out without proving boot', async () => {
  for (const reason of ['no-adb', 'offline', 'unauthorized', 'booting', 'adb-error']) {
    const f = fixture('rk', { timeoutMs: 25 });
    if (reason === 'no-adb') f.inventory.adb = [];
    else if (reason === 'booting') f.state.values[0] = '0';
    else if (reason === 'adb-error') f.state.values.pop();
    else f.state.detail = reason + ' transport_id:42';
    const result = await f.run();
    assert.equal(result.phase, 'timeout');
    assert.equal(result.reason, reason);
    assert.equal(result.write, 'written');
    assert.equal(result.adb, reason === 'booting' ? 'pass' : 'unknown');
    assert.equal(result.boot, 'unknown');
    assert.equal(result.functional, 'unknown');
    assert.equal(f.manager.busy(), false);
    if (!['booting', 'adb-error'].includes(reason)) assert.ok(f.commands.every(args => args[0] === 'devices'));
  }
});

test('a retry after timeout reads the same MTK target only and retains the earlier run', async () => {
  const f = fixture('mtk', { timeoutMs: 40 });
  const authenticated = f.state.detail;
  f.state.detail = 'unauthorized';
  const first = await f.run();
  assert.equal(first.phase, 'timeout');
  f.state.detail = authenticated;
  const retry = id => f.manager.recheck('job', id, 'mtk', 'package');
  await retry(first.runId);
  await f.manager.finished();
  const second = f.records.at(-1);
  assert.equal(second.functional, 'pass');
  assert.equal(second.recheckOf, first.runId);
  assert.equal(second.bootMs, null);
  assert.deepEqual(f.manager.state('mtk', 'package', 'job').history, [first]);
  f.usb.serial = 'DIFFERENT-9090';
  await retry(second.runId);
  await f.manager.finished();
  assert.equal(f.records.at(-1).reason, 'mismatch');
  assert.equal(f.commands.filter(args => args[0] === '-t').length, 1);
  await assert.rejects(retry(first.runId), /stale/);
});

test('cancellation stops waiting without triggering a second flash or a new inspection', async () => {
  const f = fixture('mtk', { pollMs: 1000 });
  f.inventory.adb = [];
  f.manager.written(f.receipt);
  assert.ok(f.manager.busy());
  f.manager.cancel(f.receipt.jobId);
  await f.manager.finished();
  f.manager.written(f.receipt);
  assert.equal(f.records.at(-1).phase, 'cancelled');
  assert.equal(f.records.at(-1).write, 'written');
  assert.equal(f.manager.busy(), false);
  assert.equal(f.commands.length, 0);
});
