const test = require('node:test');
const assert = require('node:assert/strict');
const { createMirrorDiagnostics, normalizeMirrorLogEvent, classifyAdbTransferError } = require('../electron/lib/mirror-diagnostics.cjs');

test('semantic diagnostics retain only fixed classifications and numeric/version/dimension metadata', () => {
  let now = 10; const rows = [], monitor = createMirrorDiagnostics({ transport: 'adb', mirrorNumber: 1, attemptNumber: 2, phase: 'launch', record: row => rows.push(row), now: () => now });
  monitor.event('opening'); monitor.output(Buffer.from('scrcpy 5.0.1 <https://private/?token=SECRET>\nINFO: Texture: 1920x1080\nERROR: Cannot create AudioRecord device=PRIVATE\n'));
  monitor.event('ready', { readiness: 'texture', phase: 'streaming' }); now = 30; monitor.finish('exit', { exitCode: 1, signal: 'SIGTERM', reason: 'AUDIO_CAPTURE' }); monitor.finish('exit', { exitCode: 2 });
  assert.equal(rows.filter(row => row.event === 'exit').length, 1); assert.equal(rows.at(-1).durationMs, 20); assert.equal(rows.at(-1).toolVersion, '5.0.1'); assert.equal(rows.at(-1).width, 1920); assert.equal(rows.at(-1).height, 1080); assert.equal(rows.at(-1).reason, 'AUDIO_CAPTURE');
  assert.doesNotMatch(JSON.stringify(rows), /SECRET|PRIVATE|https|token=|device=|message|command|payload/); for (const row of rows) assert.deepEqual(normalizeMirrorLogEvent(row), row);
});
test('split signatures and giant lines are classified with bounded raw carry, partial disclosed and no history after disposal', () => {
  const rows = [], monitor = createMirrorDiagnostics({ transport: 'adb', record: row => rows.push(row) });
  monitor.output(Buffer.from('INFO: Tex')); assert.equal(monitor.output(Buffer.from('ture: 640x360\n')).videoReady, true);
  monitor.output(Buffer.alloc(1024 * 1024, 65), 'stderr'); assert.ok(monitor.bufferedBytes() <= 4096); monitor.output(Buffer.from('\nCannot create Audio'), 'stderr'); assert.equal(monitor.output(Buffer.from('Record\n'), 'stderr').audioStartupFailure, true);
  monitor.finish('exit', { exitCode: 1 }); assert.equal(monitor.bufferedBytes(), 0); assert.equal(rows.at(-1).diagnosticPartial, true); assert.ok(rows.at(-1).diagnosticTail.includes('AUDIO_CAPTURE')); const count = rows.length; monitor.dispose(); monitor.output(Buffer.from('ERROR: SECRET\n')); monitor.event('ready'); assert.equal(rows.length, count);
});
test('Windows D3D11VA and legacy renderer texture sizes signal video readiness across pipe chunks', () => {
  for (const prefix of ['Texture (D3D11VA)', 'Texture', 'Initial texture', 'New texture']) {
    const monitor = createMirrorDiagnostics({ transport: 'adb' });
    assert.equal(monitor.output('INFO: ' + prefix.slice(0,3), 'stderr').videoReady, false);
    assert.equal(monitor.output(prefix.slice(3) + ': 1920x1080\r\n', 'stderr').videoReady, true);
    const row = monitor.event('ready',{readiness:'texture'});
    assert.deepEqual([row.width,row.height], [1920,1080]);
  }
  for (const line of ['INFO: Texture:', 'INFO: Texture: 0x0', 'INFO: Texture (D3D11VA): 20000x300',
    'ERROR: Texture: 1920x1080', 'INFO: Renderer: direct3d11']) {
    assert.equal(createMirrorDiagnostics({transport:'adb'}).output(line).videoReady,false);
  }
});
test('strict event projection ignores arbitrary text and unsafe values without invoking accessors or proxy traps', () => {
  const secret = 'SECRET C:/private https://host/?token=token';
  const row = normalizeMirrorLogEvent({ source: 'mirror', event: 'failure', transport: 'adb', reason: secret, phase: secret, signal: secret, exitCode: Infinity, width: 20000, toolVersion: secret, diagnosticTail: ['AUDIO_CAPTURE', secret], message: secret });
  assert.deepEqual(row, { source: 'mirror', event: 'failure', transport: 'adb' });
  let calls = 0; const getter = { source: 'mirror', event: 'failure', transport: 'adb', get reason() { calls++; return secret; } }; normalizeMirrorLogEvent(getter); assert.equal(calls, 0);
  assert.equal(normalizeMirrorLogEvent(new Proxy({}, { get() { calls++; throw Error(); } })), null); assert.equal(calls, 0);
  assert.equal(normalizeMirrorLogEvent({ source: 'mirror', event: 'arbitrary', transport: 'adb' }), null);
});
test('optional recording errors never change classification results or process behavior', () => {
  const monitor = createMirrorDiagnostics({ transport: 'adb', record: () => { throw Error('sink'); } });
  assert.doesNotThrow(() => monitor.event('spawn')); assert.equal(monitor.output(Buffer.from('Cannot create AudioRecord\n')).audioStartupFailure, true); assert.doesNotThrow(() => monitor.finish('failure', { reason: 'SPAWN_FAILED' }));
});

test('the legacy demux/audio cross-line fallback remains recognized without retaining full output', () => {
  const monitor = createMirrorDiagnostics({ transport: 'adb' }); monitor.output(Buffer.from('INFO: Audio capture enabled\n'));
  assert.equal(monitor.output(Buffer.from('ERROR: Demuxer error\n'), 'stderr').audioStartupFailure, true); assert.equal(monitor.bufferedBytes(), 0);
});

const pushFailure = 'ERROR: "adb push" returned with value 1\r\n';
const genericFailure = 'ERROR: Server connection failed\n';

test('RK3576: preserve sync closure across pipe splits, push exit and server failure without recording raw output', () => {
  const output = Buffer.from('adb: error: connect failed: closed\r\n' + pushFailure + genericFailure);
  for (let offset = 0; offset <= output.length; offset++) {
    const rows = [], monitor = createMirrorDiagnostics({ transport: 'adb', record: row => rows.push(row) });
    monitor.output(output.subarray(0, offset), 'stderr');
    monitor.output('INFO: ADB device found: PRIVATE_DEVICE\n', 'stdout');
    const flags = monitor.output(output.subarray(offset), 'stderr');
    assert.equal(flags.failureReason, 'ADB_SYNC_CLOSED');
    assert.equal(flags.deviceUnavailable, false);
    monitor.finish('exit', { exitCode: 1, reason: 'EARLY_EXIT' });
    assert.equal(rows.at(-1).reason, flags.failureReason);
    assert.ok(rows.at(-1).diagnosticTail.includes(flags.failureReason));
    assert.deepEqual(normalizeMirrorLogEvent(rows.at(-1)), rows.at(-1));
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_DEVICE|connect failed|adb push/);
    assert.equal(monitor.bufferedBytes(), 0);
  }
});

test('probe and mirror agree on transfer failures; device loss and authorization stop recovery', () => {
  for (const [text, expected] of [
    ['adb: error: connect failed: closed', 'ADB_SYNC_CLOSED'],
    ['adb.exe: error: failed to copy to /data/local/tmp: No space left on device', 'ADB_STORAGE_FULL'],
    ["adb: error: failed to copy: remote couldn't create file: Permission denied", 'ADB_WRITE_DENIED'],
    ['adb: error: Permission denied', 'ADB_WRITE_DENIED'],
    ['adb shell: Permission denied', 'AUTHORIZATION'],
    ['adb: error: failed to copy file: Read-only file system', 'ADB_WRITE_DENIED'],
    ['adb: error: connect failed: Operation timed out', 'ADB_TIMEOUT'],
    ['adb: error: device unauthorized.', 'AUTHORIZATION'],
    ["adb.exe: device 'PRIVATE' not found", 'DEVICE_DISCONNECTED'],
    ['adb: error: device offline', 'DEVICE_DISCONNECTED'],
    [pushFailure, 'ADB_PUSH_FAILED'],
  ]) {
    assert.equal(classifyAdbTransferError(text), expected, text);
    const monitor = createMirrorDiagnostics({ transport: 'adb' });
    monitor.output(text + '\n', 'stderr');
    const flags = monitor.output(pushFailure + genericFailure, 'stderr');
    assert.equal(flags.failureReason, expected, text);
    assert.equal(flags.deviceUnavailable, ['AUTHORIZATION', 'DEVICE_DISCONNECTED'].includes(expected));
  }
  assert.equal(classifyAdbTransferError(''), null);
  assert.equal(classifyAdbTransferError('unknown cause'), null);
});

test('push evidence may arrive before the copy error, but cannot override a device loss or an explicit stop', () => {
  const rows = [], monitor = createMirrorDiagnostics({ transport: 'adb', record: row => rows.push(row) });
  assert.equal(monitor.output(pushFailure, 'stderr').failureReason, 'ADB_PUSH_FAILED');
  assert.equal(monitor.output('adb: error: connect failed: closed\n', 'stdout').failureReason, 'ADB_SYNC_CLOSED');
  assert.equal(monitor.output('ERROR: device offline\n', 'stderr').failureReason, 'DEVICE_DISCONNECTED');
  assert.equal(monitor.output(genericFailure, 'stderr').failureReason, 'DEVICE_DISCONNECTED');
  monitor.finish('stop', { reason: 'USER_STOP' });
  assert.equal(rows.at(-1).reason, 'USER_STOP');
});

test('no inferred push from a generic connection issue, decoder failure, or HDC output', () => {
  for (const [text, expected] of [
    ['ERROR: Connection closed', undefined],
    ['adb: error: connect failed: closed', undefined],
    ['ERROR: timeout waiting for video', undefined],
    ['ERROR: Video encoder failed', 'VIDEO_ENCODER'],
    ['ERROR: MediaCodec decoder error', 'VIDEO_DECODER'],
    ['ERROR: unauthorized', 'AUTHORIZATION'],
    ['ERROR: device disconnected', 'DEVICE_DISCONNECTED'],
  ]) {
    const monitor = createMirrorDiagnostics({ transport: 'adb' });
    const flags = monitor.output(text + '\n' + genericFailure, 'stderr');
    assert.equal(flags.failureReason, expected, text);
    if (!expected) assert.equal(Object.hasOwn(flags, 'failureReason'), false);
  }
  const hdc = createMirrorDiagnostics({ transport: 'hdc' });
  assert.equal(hdc.output('adb: error: connect failed: closed\n' + pushFailure).failureReason, undefined);
});
