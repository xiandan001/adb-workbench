const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { setImmediate: flush } = require('node:timers/promises');

const source = fs.readFileSync(require.resolve('../src/components/DeviceWifiDialog.jsx'), 'utf8');
const styles = fs.readFileSync(require.resolve('../src/components/DeviceWifiDialog.css'), 'utf8');
const load = source.match(/const loadView = useCallback\((async current => \{[\s\S]+?\n {2}\}), \[deviceId\]\);/)[1];
const operate = source.match(/async function run\(kind, task, accept, reject\) \{[\s\S]+?\n {2}\}/)[0];
const initial = { ok: true, enabled: true, ssid: 'Current', canWrite: true };
const transient = () => ({ ok: false, code: 'STATUS_FAILED' });
function harness(readView, schedule = callback => callback()) {
  const state = {}, current = { active: true }, busyRef = { current: 'status' };
  const ctx = { online: true, statusFresh: true, deviceId: 'A', busyRef, lifetime: { current }, viewRevision: { current: 0 }, clearSelection() {}, readView, setTimeout: schedule };
  for (const field of ['Pending', 'Error', 'ListPending', 'ListError', 'Connected', 'SettingsOpened', 'ScanFresh', 'Snapshot', 'Networks', 'StatusFresh', 'ListReady']) {
    ctx['set' + field] = value => { state[field] = value; };
  }
  const [loadView, run] = vm.runInNewContext(`[( ${load} ), ( ${operate} )]`, ctx);
  return { state, current, busyRef, loadView: () => loadView(current), run };
}

test('Wi-Fi opens centered above the workspace; only the modal body scrolls and the backdrop stays lightweight', () => {
  assert.match(source, /dialog\.showModal\(\)/);
  assert.doesNotMatch(source, /dialog\.(?:show|scrollIntoView)\(/);
  assert.match(styles, /\.device-wifi-dialog\s*\{[^}]*position:\s*fixed[^}]*inset:\s*0[^}]*margin:\s*auto/);
  assert.match(styles, /\.device-wifi-dialog::backdrop\s*\{[^}]*background:/);
  assert.match(styles, /\.wifi-dialog-body\s*\{[^}]*overflow:\s*auto[^}]*overscroll-behavior:\s*contain/);
  assert.doesNotMatch(styles, /backdrop-filter/);
});

test('a late cached list cannot undo a switch after the progressive status has enabled the controls', async () => {
  let finishList;
  const switched = { ...initial, enabled: false, ssid: '' };
  const f = harness(async (_device, publish) => {
    publish(initial); await new Promise(r => { finishList = r; }); return { ...initial, networks: ['obsolete'] };
  });
  const pending = f.loadView();
  assert.equal(f.state.Snapshot, initial); assert.equal(f.busyRef.current, '');
  await f.run('switch', async () => switched, result => { f.state.Snapshot = result; f.state.Networks = []; });
  finishList(); await pending;
  assert.equal(f.state.Snapshot, switched); assert.deepEqual(f.state.Networks, []);
});

test('a first transient status failure recovers inside the same open dialog without replaying a write', async () => {
  let calls = 0;
  const final = { ...initial, networks: [] };
  const f = harness(async () => ++calls === 1 ? transient() : final);
  await f.loadView();
  assert.equal(calls, 2);
  assert.equal(f.state.Snapshot, final);
  assert.equal(f.state.StatusFresh, true);
  assert.equal(f.state.Error, '');
});

test('an interrupted refresh preserves past status for display only; no spin or unbounded retries', async () => {
  let calls = 0;
  const f = harness(async () => { calls++; return transient(); });
  f.state.Snapshot = initial;
  await f.loadView();
  assert.equal(calls, 2);
  assert.equal(f.state.Snapshot, initial);
  assert.equal(f.state.StatusFresh, false);
  assert.equal(f.state.Pending, '');
  assert.equal(f.state.Error, 'STATUS_FAILED');
});

test('a dialog closed before the retry never invokes the bridge a second time', async () => {
  let retry, calls = 0;
  const f = harness(async () => { calls++; return transient(); }, cb => { retry = cb; });
  const loading = f.loadView();
  await flush(); assert.equal(typeof retry, 'function');
  f.current.active = false;
  retry(); await loading;
  assert.equal(calls, 1);
});

test('confirmed offline and authorization failures clear old status without retry', async () => {
  for (const code of ['DEVICE_UNAVAILABLE', 'NOT_AUTHORIZED', 'UNSUPPORTED']) {
    let calls = 0;
    const f = harness(async () => { calls++; return { ok: false, code }; });
    f.state.Snapshot = initial;
    await f.loadView();
    assert.equal(calls, 1);
    assert.equal(f.state.StatusFresh, false);
    assert.equal(f.state.Snapshot, null);
    assert.equal(f.state.Error, code);
  }
});

test('partial nearby rows render before saved profiles without opening a premature password form', async () => {
  const rows = [{ ssid: 'known', security: 'wpa2' }];
  let finish;
  const f = harness(async (_device, publish) => {
    publish(initial); publish({ ...initial, networks: rows });
    await new Promise(r => { finish = r; });
    return { ...initial, networks: [{ ...rows[0], saved: true }] };
  });
  const loading = f.loadView();
  assert.deepEqual(f.state.Networks, rows); assert.equal(f.state.ListReady, false);
  finish(); await loading;
  assert.equal(f.state.ListReady, true); assert.equal(f.state.Networks[0].saved, true);
});

test('a list-only failure retains the fresh switch and current SSID; unfinished rows cannot initiate a connection', async () => {
  const f = harness(async (_device, publish) => {
    publish(initial);
    return { ...initial, scanError: 'SCAN_FAILED' };
  });
  await f.loadView();
  assert.equal(f.state.Snapshot.ssid, initial.ssid); assert.equal(f.state.StatusFresh, true);
  assert.equal(f.state.ListReady, false); assert.equal(f.state.Error, ''); assert.equal(f.state.ListError, 'SCAN_FAILED');
});

test('when a mutation cannot verify the transport, it is not retried and prior status becomes read-only', async () => {
  let writes = 0;
  const f = harness(async () => initial);
  await f.loadView();
  await f.run('connect', async () => { writes++; return transient(); }, () => assert.fail('should not accept'));
  assert.equal(writes, 1);
  assert.equal(f.state.Snapshot, initial); assert.equal(f.state.StatusFresh, false); assert.equal(f.state.ListReady, false);
});

test('an unconfirmed or stale device is never writable; the last switch value is not presented as live', () => {
  const derived = source.slice(source.indexOf('  const enabled ='), source.indexOf('  const closeLocked'));
  const labels = source.slice(source.indexOf('  const stateLabel ='), source.indexOf('  const duplicateCurrent'));
  const evaluate = (online, connectionUnconfirmed, statusFresh) => vm.runInNewContext(
    `(() => { ${derived} ${labels}; return { writable, unavailable, connectionLabel }; })()`,
    { online, connectionUnconfirmed, statusFresh, snapshot: initial, pending: '', tr: v => v }
  );
  const last = evaluate(true, false, false), probing = evaluate(false, true, true), offline = evaluate(false, false, false);
  for (const row of [last, probing, offline]) { assert.equal(row.writable, false); assert.equal(row.unavailable, true); }
  assert.equal(last.connectionLabel, '上次读取的状态');
  assert.equal(probing.connectionLabel, '正在确认设备连接…');
  assert.equal(offline.connectionLabel, '设备未连接');
  assert.equal(evaluate(true, false, true).writable, true);
});
