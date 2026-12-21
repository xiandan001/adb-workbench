import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getTaskRequiredFields, prefillTaskApplication, taskApplicationTarget, TASK_PACKAGE_PLACEHOLDER } from '../src/shared/taskLibrary.js';

const target = taskApplicationTarget(['D1'], 'com.demo.debug');
const shell = value => ({ type:'shell', command:'monkey -p ' + value + ' 1' });

test('one valid Android package and device are required for a test center handoff', () => {
  assert.deepEqual(target, { deviceId:'D1', packageName:'com.demo.debug' });
  for (const ids of [[], ['D1','D2'], ['hdc:D1']]) assert.equal(taskApplicationTarget(ids, 'com.demo'), null);
  for (const name of ['', undefined, 'com.wrong.app;id', 'com.app\necho', 'a'.repeat(241)+'.app', 'a.$(test)']) {
    assert.equal(taskApplicationTarget(['D1'], name), null);
  }
});

test('prefill only empty parsed package fields on an editable copy; no arbitrary shell substitutions', () => {
  const original = { steps:[
    {type:'installApk', localPath:''}, shell(TASK_PACKAGE_PLACEHOLDER), shell('com.other'),
    shell('not-a-valid-name'), {type:'shell', command:'echo ' + TASK_PACKAGE_PLACEHOLDER},
    {type:'imageCompare', baselinePath:''}, shell(TASK_PACKAGE_PLACEHOLDER),
  ] };
  const draft = prefillTaskApplication(original, target);
  assert.notEqual(draft, original);
  assert.deepEqual(getTaskRequiredFields(draft).map(field => field.value),
    ['', target.packageName, 'com.other', 'not-a-valid-name', '', target.packageName]);
  assert.deepEqual(original.steps[1], shell(TASK_PACKAGE_PLACEHOLDER));
  for (const index of [0,2,3,4,5]) assert.equal(draft.steps[index], original.steps[index]);
  assert.equal(prefillTaskApplication(draft, target), draft);
  assert.equal(prefillTaskApplication(original, null), original);
});

test('IDE retest never fills a Harmony template or a draft bound to another device', () => {
  for (const script of [
    {targetPlatform:'harmony', steps:[{type:'launchApp', packageName:''}]},
    {aiTargetDeviceId:'D2', steps:[shell(TASK_PACKAGE_PLACEHOLDER)]},
  ]) assert.equal(prefillTaskApplication(script, target), script);
});
