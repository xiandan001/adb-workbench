const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { inspectTaskRun } = require('../electron/lib/task-preflight.cjs');

test('preflight reports offline, unauthorized and occupied targets plus individual missing inputs', async () => {
  const localPath = path.resolve('missing.apk');
  const value = await inspectTaskRun({ script: { steps: [{ type: 'installApk', localPath }] }, deviceIds: ['A', 'B', 'C', 'D', 'E'] }, {
    listDevices: async () => [{ id: 'A', status: 'device' }, { id: 'B', status: 'unauthorized' }, { id: 'D', status: 'unconfirmed' }, { id: 'E', status: 'device' }],
    isBusy: id => id === 'A', io: { lstat: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); } },
  });
  assert.equal(value.ok, false);
  assert.equal(value.fingerprint, '');
  assert.deepEqual(value.issues.map(issue => issue.code), ['TASK_TARGET_BUSY', 'TASK_TARGET_UNAUTHORIZED', 'TASK_TARGET_OFFLINE', 'TASK_TARGET_UNCONFIRMED', 'TASK_FILE_MISSING']);
  assert.equal(value.issues.at(-1).fileName, 'missing.apk');
  assert.deepEqual(value.checked, { devices: 1, files: 0 });
});

test('preflight identity changes on file replacement or device reconnection; network paths are not probed', async () => {
  let ino = 3, generation = 5, calls = 0;
  const deps = { listDevices: async () => [{ id: 'A', status: 'device', generation }], io: {
    lstat: async () => { calls++; return { dev: 1, ino, size: 20, mtimeMs: 160, ctimeMs: 161, isFile: () => true, isSymbolicLink: () => false }; }, access: async () => {},
  } };
  const args = { script: { steps: [{ type: 'imageCompare', baselinePath: path.resolve('known.png') }] }, deviceIds: ['A'] };
  const first = await inspectTaskRun(args, deps);
  assert.equal(first.ok, true);
  assert.equal((await inspectTaskRun(args, deps)).fingerprint, first.fingerprint);
  ino++;
  const changed = await inspectTaskRun(args, deps);
  assert.notEqual(changed.fingerprint, first.fingerprint);
  generation++;
  assert.notEqual((await inspectTaskRun(args, deps)).fingerprint, changed.fingerprint);
  const before = calls;
  args.script.steps[0].baselinePath = '\\\\untrusted-host\\share\\a.png';
  assert.equal((await inspectTaskRun(args, deps)).issues[0].code, 'TASK_FILE_LOCAL');
  assert.equal(calls, before);
});

test('serial-only does not enumerate ADB and requires the selected, idle COM session', async () => {
  const args = { script: { mode: 'stress', steps: [{ id: 'timer', type: 'rs232Query', rs232CommandId: 'lango-099' }, { id: 'pause', type: 'delay' }] }, serialSessionId: 'selected' };
  let serial = { status: 'connected', sessionId: 'other', path: 'COM4' };
  const deps = { listDevices: () => assert.fail('No device discovery for serial-only'), getSerialConnection: () => serial };
  assert.equal((await inspectTaskRun(args, deps)).issues[0].code, 'TASK_SERIAL_CHANGED');
  serial = { ...serial, sessionId: 'selected', busy: true };
  assert.equal((await inspectTaskRun(args, deps)).issues[0].code, 'TASK_SERIAL_BUSY');
  serial = { ...serial, busy: false };
  serial.blockedCommandIds = ['lango-099'];
  assert.equal((await inspectTaskRun(args, deps)).issues[0].code, 'TASK_SERIAL_AMBIGUOUS');
  delete serial.blockedCommandIds;
  const result = await inspectTaskRun(args, deps);
  assert.equal(result.ok, true);
  assert.match(result.fingerprint, /^[a-f0-9]{64}$/);
  args.script.loop = { count: 101, intervalMs: 0 };
  const counted = await inspectTaskRun(args, deps);
  assert.equal(counted.ok, true);
  assert.equal(counted.rs232Commands[0].attempts, 101);
  args.script.loop = { count: 0, durationMs: 3000, intervalMs: 61000 };
  const timed = await inspectTaskRun(args, deps);
  assert.equal(timed.ok, true);
  assert.equal(timed.rs232Commands[0].attempts, null);
  assert.notEqual(timed.fingerprint, counted.fingerprint);
  args.script.loop = { durationMs: -1 };
  assert.equal((await inspectTaskRun(args, deps)).issues[0].code, 'TASK_RS232_LIMIT');
  args.script.loop = { count: 1 };
  args.script.steps[0].rs232CommandId = 'lango-042';
  assert.equal((await inspectTaskRun(args, deps)).issues[0].code, 'TASK_RS232_QUERY');
});

test('file-less custom commands and Maestro arguments do not require a script file in preflight', async () => {
  const result = await inspectTaskRun({ script: { steps: [
    { type: 'externalScript', command: 'echo', args: 'example' }, { type: 'externalScript', adapter: 'maestro', args: '--version' },
  ] }, deviceIds: ['A'] }, {
    listDevices: async () => [{ id: 'A', status: 'device' }], io: { lstat: () => assert.fail('script path is optional') },
  });
  assert.equal(result.ok, true);
  assert.equal(result.checked.files, 0);
});

test('legacy and timed stress settings survive mixed TCP IP Control and RS232 preflight', async () => {
  const script = { type: 'stress', stress: { times: 101, intervalMs: 0 },
    steps: [{ id: 'serial', type: 'rs232Query', rs232CommandId: 'lango-005' }] };
  const deps = { getSerialConnection: () => ({ status: 'connected', sessionId: 'id', path: 'TEST' }),
    getIpTarget: () => ({ status: 'connected', sessionId: 'ip', mode: 'tcp-client', host: '192.0.2.1', port: 9000 }) };
  const run = () => inspectTaskRun({ script, serialSessionId: 'id' }, deps);
  assert.equal((await run()).rs232Commands[0].attempts, 101);
  script.stress = { times: 101, intervalMs: 0 };
  script.steps.push({ id: 'ip', type: 'ipControlQuery', ipCommandId: 'lango-005' });
  const fixed = await run();
  assert.equal(fixed.ok, true);
  assert.deepEqual([fixed.rs232Commands[0].attempts, fixed.ipCommands[0].attempts], [101, 101]);
  script.stress = { times: 0, durationMs: 10000, intervalMs: 65000 };
  const timed = await run();
  assert.equal(timed.ok, true);
  assert.deepEqual([timed.rs232Commands[0].attempts, timed.ipCommands[0].attempts], [null, null]);
  assert.notEqual(timed.fingerprint, fixed.fingerprint);
  script.steps.shift();
  script.stress.intervalMs = -1;
  assert.deepEqual((await run()).issues, [{code:'TASK_IP_LIMIT',section:'stress'}]);
});
