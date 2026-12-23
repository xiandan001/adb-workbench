import test from 'node:test';
import assert from 'node:assert/strict';
import { runFlow, validateFlow } from '../electron/lib/task-visual-flow.cjs';
import { afterParallelGroup, changeFlow, connectSteps, insertSteps, shiftStep, validFlowOrder } from '../src/shared/taskVisualFlow.js';

const step = (id, flow, type = 'delay') => ({ id, type, flow });
const ids = steps => steps.map(item => item.id);
const after = id => ({ when: { id, test: 'success' } });

test('a connection resplices a single chain, including the start port, with no cloned or dropped steps', () => {
  const steps = Object.freeze(['a', 'b', 'c', 'd'].map(id => Object.freeze(step(id))));
  for (const [from, to, order] of [['a','d','adbc'], ['d','a','bcda'], [null,'c','cabd'], ['c','b','acbd']]) {
    const edited = connectSteps(steps, from, to);
    assert.equal(ids(edited).join(''), order);
    assert.equal(edited.length, steps.length);
    assert.ok(steps.every(item => edited.includes(item)));
  }
  for (const [from, to] of [['b','b'], ['a','b'], [null,'a'], ['missing','b'], ['a','missing'], [undefined,'b']]) {
    assert.equal(connectSteps(steps, from, to), steps);
  }
  const protocol = [step('cmd', undefined, 'rs232Query'), step('sleep'), step('ip', undefined, 'ipControlQuery')];
  const reordered = connectSteps(protocol, null, 'ip');
  assert.deepEqual(ids(reordered), ['ip','cmd','sleep']);
  assert.doesNotThrow(() => validateFlow(reordered, 'stress'));
});

test('parallel pairs move together and cannot become coupled with a different adjacent probe', () => {
  const steps = [step('a', {parallel:true}), step('b'), step('c'), step('d',{parallel:true}),step('e')];
  assert.equal(afterParallelGroup(steps,0),1);
  assert.equal(afterParallelGroup(steps,1),1);
  assert.equal(afterParallelGroup(steps,-1),-1);
  for (const [from,to,order] of [[null,'e','deabc'], ['a','e','abdec'], ['d','a','cdeab'], ['c','b','cabde']]) {
    const next = connectSteps(steps, from, to);
    assert.equal(ids(next).join(''), order);
    assert.doesNotThrow(() => validateFlow(next, 'replay'));
  }
  assert.equal(connectSteps(steps,'a','b'),steps);
  assert.equal(connectSteps(steps,'b','a'),steps);
  assert.equal(ids(shiftStep(steps,2,1)).join(''),'cabde');
  assert.equal(ids(shiftStep(steps,1,2)).join(''),'cabde');
  const [a,b,c] = steps;
  assert.equal(validFlowOrder([a,c,b]),true);
  assert.equal(validFlowOrder([a,c,b],steps),false);
  assert.equal(validFlowOrder([a,c],steps),false);
  assert.equal(validFlowOrder([b,c],steps),false);
  assert.equal(validFlowOrder([c],steps),true);
  assert.equal(validFlowOrder(insertSteps(steps,0,[c]),steps),false);
  assert.equal(validFlowOrder(insertSteps(steps,afterParallelGroup(steps,0),[c]),steps),true);
  assert.equal(validFlowOrder(changeFlow(steps,0,{parallel:undefined}),steps),true);
});

test('forward references, dangling predicates and non-independent parallel checks are rejected', () => {
  const steps = [step('a'), step('b', after('a')), step('c')];
  assert.equal(connectSteps(steps,null,'b'),steps);
  assert.equal(connectSteps(steps,'c','a'),steps);
  assert.equal(shiftStep(steps,0,2),steps);
  assert.equal(validFlowOrder(steps.slice(1),steps),false);
  assert.equal(validFlowOrder([step('a'),step('a')]),false);
  assert.equal(validFlowOrder([]),true);
  for (const pair of [
    [step('a',{parallel:true})],
    [step('a',{parallel:true}),step('b',after('a'))],
    [step('a',{parallel:true}),step('b',undefined,'tap')],
    [step('a',{parallel:true},'waitLog'),step('b',undefined,'waitLog')],
    [step('a',{parallel:true}),step('b',{parallel:true}),step('c')],
  ]) {
    assert.equal(validFlowOrder(pair),false);
    assert.throws(() => validateFlow(pair,'replay'),{code:'TASK_FLOW_INVALID'});
  }
});

test('the runner observes the connected order, previous conditions and repeat counts', async () => {
  const original = [step('first'), step('last',after('first')), step('middle',{repeat:2})];
  const steps = connectSteps(original, 'first', 'middle');
  const calls = [];
  await runFlow({
    task:{ script:{steps,mode:'replay'},completedSteps:0 }, run:{steps:[]},
    stepRecord:()=>({}),invoke:async item => {calls.push(item.id); return {ok:true};},
    publish(){},log(){},trim:text=>text,
  });
  assert.deepEqual(calls,['first','middle','middle','last']);
  assert.deepEqual(ids(original),['first','last','middle']);
});
