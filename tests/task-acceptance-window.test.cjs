const { test } = require('node:test');
const assert = require('node:assert/strict');
const { beginLogWindow, readLogWindow, crashWarnings } = require('../electron/lib/task-acceptance-window.cjs');
const { buildSuiteScript } = require('../electron/lib/acceptance-suite.cjs');

const clock = '12345678-1234-1234-1234-123456789abc\n1760000000.123456123';
const ok = stdout => ({ ok: true, stdout });
test('Android acceptance keeps the physical log buffers intact and excludes old AndroidRuntime noise and crashes', async () => {
  const calls = [];
  const exec = async (_id, args) => {
    calls.push(args);
    return ok(args[0] === 'shell' ? clock : '1760000000.123450 1 1 E AndroidRuntime: FATAL EXCEPTION: stale\n1760000000.123457 1 1 I AndroidRuntime: VM started\n1760000000.123458 1 1 E ActivityManager: ANR in example\n');
  };
  const scope = await beginLogWindow('android-a', exec);
  const current = await readLogWindow(scope, 'android-a', exec);
  assert.equal(current.ok, true);
  assert.doesNotMatch(current.stdout, /stale/);
  assert.deepEqual(crashWarnings(current, { failOnCrash: true, failOnAnr: true }).map(w => w.type), ['anr']);
  assert.ok(calls.some(cmd => cmd.includes('-T')));
  assert.ok(!calls.flat().includes('-c'));
});

test('unknown boundary, changed boot, changed transport or errors cannot produce a clean bill of health', async () => {
  const scope = await beginLogWindow('android-a', async () => ok(clock));
  for (const [window, id, exec] of [[null, 'android-a', async () => ok(clock)], [scope, 'android-b', async () => ok(clock)],
    [scope, 'android-a', async () => ok(clock.replace(/^1/, '2'))], [scope, 'android-a', async () => ({ ok:false })]]) {
    const res = await readLogWindow(window, id, exec);
    assert.equal(res.ok, false);
    assert.deepEqual(crashWarnings(res, { failOnCrash:true }).map(w => w.type), ['collection']);
  }
});

test('HiLog uses retained anchor lines; missing or ambiguous anchor is not evidence of no crash', async () => {
  const history = '12-01 10:01:22.100  123  123 E A02345/App: APP_CRASH old';
  const read = value => async () => ok(value);
  const scope = await beginLogWindow('hdc:a', null, read(history));
  assert.equal((await readLogWindow(scope, 'hdc:a', null, read(history+'\nnew'))).stdout, 'new');
  assert.equal((await readLogWindow(scope, 'hdc:a', null, read('unrelated'))).ok, false);
  assert.equal((await readLogWindow(scope, 'hdc:a', null, read(history+'\n'+history))).ok, false);
});

test('shipped install and stability suites never execute a device log clear', () => {
  for (const id of ['install-launch', 'launch-stability']) {
    const script = buildSuiteScript(id, { apkPath: __filename, packageName: 'test.app' });
    assert.ok(!script.steps.some(step => /logcat\s+-c/.test(step.command)));
  }
});
