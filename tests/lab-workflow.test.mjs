import test from 'node:test';
import assert from 'node:assert/strict';
import { compatibleFragment, insertSteps, shiftStep, bindParameters, parameterKeys } from '../src/shared/taskVisualFlow.js';

test('flow insertion is flattened, IDs remain unique and nested settings are independent', () => {
  const original = [{id:'a',type:'waitText',selector:{text:'hello'}},{id:'b',type:'delay'}];
  const updated = insertSteps(original,1,original,2);
  assert.equal(updated.length,6);
  assert.equal(new Set(updated.map(step=>step.id)).size,6);
  updated[2].selector.text = 'changed';
  assert.equal(updated[4].selector.text,'hello');
  assert.equal(original[0].selector.text,'hello');
  assert.equal(insertSteps(original,1,original,21),original);
  assert.deepEqual(shiftStep(original,1,0),[original[1],original[0]]);
  assert.equal(shiftStep(original,0,9),original);
});

test('only compatible same-platform, unrestricted scripts can supply steps', () => {
  const draft = {id:'base'};
  const next = {id:'next',steps:[{type:'waitText'}]};
  assert.ok(compatibleFragment(draft,next));
  for (const patch of [{id:'base'},{targetPlatform:'harmony'},{aiTargetDeviceId:'fixed'},{mode:'stress'},
    ...['shell','externalScript','rs232Query','ipControlQuery'].map(type=>({steps:[{type}]}))]) {
    assert.ok(!compatibleFragment(draft,{...next,...patch}));
  }
});

test('parameters bind only editable wait and assertion selectors and preserve literal replacement', () => {
  const steps = [{type:'assertText',text:'{{标题}}',textContains:'{{标题}}',resourceId:'{{target}}',xpath:'{{标题}}'},
    {type:'shell',command:'{{标题}}'},{type:'waitText',packageName:'{{__proto__}}'}];
  assert.deepEqual(parameterKeys(steps),['标题','target','__proto__']);
  const [assertion, shell, wait] = bindParameters(steps,{'标题':'$&'});
  assert.equal(assertion.text,'$&');
  assert.equal(assertion.resourceId,'{{target}}');
  assert.equal(assertion.xpath,'{{标题}}');
  assert.equal(shell.command,'{{标题}}');
  assert.equal(wait.packageName,'{{__proto__}}');
});
