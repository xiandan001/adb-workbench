import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { compareTaskRuns, runDuration, recommendTaskComparison } from '../src/shared/taskRunComparison.js';

const require = createRequire(import.meta.url);
const { createRunComparisonIdentity, deviceComparisonIdentity } = require('../electron/lib/task-run-manifest.cjs');
const script = {
  id: 'script-one', name: '录制打开应用', mode: 'replay', continueOnError: true,
  steps: [{ id: 'tap', label: '点击图标', type: 'tap', x: 10, y: 20 }, { id: 'check', label: '验证页面', type: 'assertText', text: '首页' }]
};
const identity = deviceComparisonIdentity({ androidId: 'a1b2c3d4e5f67890', roSerialno: 'unique-device-a' });
const makeStep = (index, status) => ({
  ...script.steps[index], index, status,
  startedAt: '2026-10-21T00:00:00.000Z', endedAt: '2026-10-21T00:00:01.000Z', artifact: `evidence-${index}.png`
});
const makeRun = (id, statuses = ['success', 'failed']) => ({
  id, mode: 'replay', status: 'failed', ...createRunComparisonIdentity(script),
  startedAt: '2026-10-21T00:00:00.000Z', endedAt: '2026-10-21T00:00:03.000Z',
  deviceRuns: [{ deviceId: '192.168.1.8:5555', comparisonIdentity: identity, steps: statuses.map((status, index) => makeStep(index, status)) }]
});

test('canonical script hash ignores object insertion order and metadata, but includes behavior and run options', () => {
  const expected = createRunComparisonIdentity(script);
  const reordered = { ...script, name: '改名', updatedAt: 'later', steps: script.steps.map(step => Object.fromEntries(Object.entries(step).reverse())) };
  assert.equal(createRunComparisonIdentity(reordered).scriptHash, expected.scriptHash);
  assert.notEqual(createRunComparisonIdentity({ ...script, steps: [{ ...script.steps[0], x: 30 }, script.steps[1]] }).scriptHash, expected.scriptHash);
  assert.notEqual(createRunComparisonIdentity(script, { continueOnError: false }).scriptHash, expected.scriptHash);
  assert.notEqual(createRunComparisonIdentity(script, { concurrency: 2 }).scriptHash, expected.scriptHash);
  assert.equal(createRunComparisonIdentity(script, { concurrency: 8 }).scriptHash, createRunComparisonIdentity(script, { concurrency: 4 }).scriptHash);
});

test('device identity stores only digests and ignores address, model, and common placeholder values', () => {
  assert.deepEqual(deviceComparisonIdentity({ adbId: 'same-ip', model: 'Same Model', roSerialno: '0123456789ABCDEF', androidId: '9774d56d682e549c', wifiMac: '02:00:00:00:00:00' }), {});
  assert.equal(identity.roSerialno.length, 64);
  assert.ok(!JSON.stringify(identity).includes('unique-device-a'));
});

test('comparison matches step identity and devices across ADB address changes, retaining both evidence paths', () => {
  const before = makeRun('old');
  const after = makeRun('new', ['failed', 'success']);
  after.deviceRuns[0].deviceId = 'new-usb-address';
  after.deviceRuns[0].steps[0].endedAt = '2026-10-21T00:00:02.000Z';
  const result = compareTaskRuns(before, after);
  assert.equal(result.comparable, true);
  assert.equal(result.newFailures, 1);
  assert.equal(result.recovered, 1);
  assert.equal(result.steps[0].deltaMs, 1000);
  assert.equal(result.steps[0].before.artifact, 'evidence-0.png');
  assert.equal(result.steps[0].after.artifact, 'evidence-0.png');
});

test('same name or address never bypasses missing versions, changed script/settings, or conflicting device identity', () => {
  const before = makeRun('old');
  for (const patch of [{ comparisonVersion: undefined }, { scriptId: 'other' }, { scriptHash: 'changed' }, { mode: 'stress' }, { status: 'running' }]) {
    assert.equal(compareTaskRuns(before, { ...makeRun('new'), ...patch }).comparable, false);
  }
  const unknown = makeRun('new');
  unknown.deviceRuns[0].comparisonIdentity = {};
  assert.equal(compareTaskRuns(before, unknown).comparable, false);
  unknown.deviceRuns[0].comparisonIdentity = { ...identity, roSerialno: 'conflict' };
  assert.equal(compareTaskRuns(before, unknown).comparable, false);
});

test('duplicate device identities and missing or changed step identities are rejected', () => {
  const before = makeRun('old');
  const after = makeRun('new');
  before.deviceRuns.push({ ...before.deviceRuns[0], deviceId: 'another' });
  after.deviceRuns.push({ ...after.deviceRuns[0], deviceId: 'another' });
  assert.equal(compareTaskRuns(before, after).comparable, false);
  const malformed = makeRun('new');
  malformed.deviceRuns[0].steps[0].id = 'wrong-step';
  assert.equal(compareTaskRuns(makeRun('old'), malformed).comparable, false);
  malformed.deviceRuns[0].steps = [makeStep(0, 'success'), makeStep(0, 'failed')];
  assert.equal(compareTaskRuns(makeRun('old'), malformed).comparable, false);
});

test('cancelled, missing, queued, and running steps never become recovered/new failures', () => {
  for (const status of ['cancelled', 'queued', 'running']) {
    const before = makeRun('old');
    const after = makeRun('new', ['failed', status]);
    after.status = 'cancelled';
    const result = compareTaskRuns(before, after);
    assert.equal(result.recovered, 0);
    assert.equal(result.unobserved, 1);
    assert.equal(result.steps[1].deltaMs, null);
  }
  const before = makeRun('old', ['success']);
  const after = makeRun('new');
  const result = compareTaskRuns(before, after);
  assert.equal(result.newFailures, 0);
  assert.equal(result.steps[1].change, 'unobserved');
});

test('duration handles missing or reversed timestamps without inventing zero time', () => {
  assert.equal(runDuration({}), null);
  assert.equal(runDuration({ startedAt: '2026-10-21T00:01:00Z', endedAt: '2026-10-21T00:00:00Z' }), null);
  assert.equal(runDuration({ startedAt: '2026-10-21T00:00:00Z', endedAt: '2026-10-21T00:00:00Z' }), 0);
});

test('Harmony run identity is separate while explicit Android retains the legacy script hash', () => {
  const legacy = createRunComparisonIdentity(script);
  assert.equal(createRunComparisonIdentity({ ...script, targetPlatform: 'android' }).scriptHash, legacy.scriptHash);
  const harmonyScript = { ...script, targetPlatform: 'harmony' }, harmony = createRunComparisonIdentity(harmonyScript);
  assert.notEqual(harmony.scriptHash, legacy.scriptHash);
  const nativeIdentity = deviceComparisonIdentity({ transport: 'hdc', harmonyUdid: '23cade0c' });
  assert.equal(nativeIdentity.transport, 'hdc'); assert.match(nativeIdentity.harmonyUdid, /^[a-f\d]{64}$/);
  const before = { ...makeRun('h-old'), ...harmony };
  before.deviceRuns[0].deviceId = 'hdc:original'; before.deviceRuns[0].comparisonIdentity = nativeIdentity;
  const after = { ...makeRun('h-new', ['success', 'success']), ...harmony };
  after.deviceRuns[0].deviceId = 'hdc:new-address'; after.deviceRuns[0].comparisonIdentity = nativeIdentity;
  assert.equal(compareTaskRuns(before, after).recovered, 1);
  assert.equal(compareTaskRuns(before, { ...after, targetPlatform: undefined }).comparable, false);
  after.deviceRuns[0].comparisonIdentity = deviceComparisonIdentity({ roSerialno: '23cade0c' });
  assert.equal(compareTaskRuns(before, after).comparable, false);
  assert.deepEqual(deviceComparisonIdentity({ transport: 'hdc', harmonyUdid: '' }), { transport: 'hdc' });
});

test('a failed-device child compares only verified devices and marks untouched parent devices unobserved', () => {
  const before = makeRun('parent');
  const secondIdentity = deviceComparisonIdentity({ roSerialno: 'unique-device-b' });
  before.deviceRuns.push({ ...structuredClone(before.deviceRuns[0]), deviceId: 'device-B', comparisonIdentity: secondIdentity });
  const child = { ...makeRun('child', ['success', 'success']), parentTaskId: 'parent', status: 'success', inputHash: 'original-input',
    startedAt:'2026-10-21T00:01:00.000Z',endedAt:'2026-10-21T00:01:03.000Z' };
  child.deviceRuns[0].deviceId = 'B-new-address';
  child.deviceRuns[0].comparisonIdentity = secondIdentity;
  before.inputHash = 'original-input';
  const result = compareTaskRuns(before, child);
  assert.equal(result.comparable, true);
  assert.equal(result.recovered, 1);
  assert.equal(result.unobserved, 2);
  assert.deepEqual(result.unobservedDeviceIds, [before.deviceRuns[0].deviceId]);
  assert.ok(result.steps.filter(step => step.deviceId === before.deviceRuns[0].deviceId).every(step => step.change === 'unobserved' && step.after === null));
  assert.equal(result.inputCompatibility, 'same');
  assert.equal(compareTaskRuns(before,{...child,inputHash:'changed-input'}).comparable,false);
  assert.equal(recommendTaskComparison([{...child,startedAt:before.startedAt},before]).beforeId,'');
  assert.equal(compareTaskRuns(before, { ...child, parentTaskId: 'unrelated' }).comparable, false);
  assert.equal(compareTaskRuns(before, { ...child, scriptHash: 'changed-script' }).comparable, false);
  assert.deepEqual(recommendTaskComparison([child, makeRun('unrelated'), before]), { beforeId: 'parent', afterId: 'child' });
});

test('subset matching rejects unknown/conflicting/duplicate identities and malformed step mapping', () => {
  const before = makeRun('parent');
  before.deviceRuns.push({ ...structuredClone(before.deviceRuns[0]), deviceId: 'B', comparisonIdentity: deviceComparisonIdentity({ roSerialno: 'device-B' }) });
  for (const change of [
    run => { run.comparisonIdentity = {}; },
    run => { run.comparisonIdentity = { ...identity, roSerialno: 'conflict' }; },
    run => { run.steps[0].index = 1; }
  ]) {
    const child = { ...makeRun('child'), parentTaskId: 'parent' };
    change(child.deviceRuns[0]);
    assert.equal(compareTaskRuns(before, child).comparable, false);
  }
  const duplicate = { ...makeRun('child'), parentTaskId: 'parent' };
  duplicate.deviceRuns.push(structuredClone(duplicate.deviceRuns[0]));
  assert.equal(compareTaskRuns(before, duplicate).comparable, false);
  const missingStep = { ...makeRun('child', ['success']), parentTaskId: 'parent' };
  assert.equal(compareTaskRuns(before, missingStep).recovered, 0);
  assert.equal(compareTaskRuns(before, missingStep).unobserved, 3);
});

test('subset comparison is independent of device ordering and preserves strict full-run matching', () => {
  const before = makeRun('parent');
  before.deviceRuns.push({ ...structuredClone(before.deviceRuns[0]), deviceId: 'B', comparisonIdentity: deviceComparisonIdentity({ roSerialno: 'device-B' }) });
  const after = { ...structuredClone(before), id: 'child', parentTaskId: 'parent', deviceRuns: [...before.deviceRuns].reverse() };
  assert.equal(compareTaskRuns(before, after).comparable, true);
  assert.deepEqual(compareTaskRuns(before, after).unobservedDeviceIds, []);
  assert.deepEqual(recommendTaskComparison([makeRun('other'), before], 'missing'), { beforeId: '', afterId: 'missing' });
});
