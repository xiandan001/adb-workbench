import test from 'node:test';
import assert from 'node:assert/strict';
import {groupSteps, updateLoop, moveIntoLoop} from '../src/shared/taskLoopEditing.js';
import {insertSteps} from '../src/shared/taskVisualFlow.js';
import {validateStepLoops, stepLoopAttempts} from '../electron/lib/task-loop-model.mjs';

const original = ['A','B','C','D','E'].map(id=>({id,type:'delay',durationMs:100}));
const ids = rows => rows.map(row=>row.id);
const looped = groupSteps(original,['B','C','D'],'outer');

test('group, nest, drag across boundaries and ungroup preserve order, identity and other scopes',()=>{
  const nested=groupSteps(looped,['B','C'],'inner');
  assert.equal(stepLoopAttempts(nested[1]),9);
  const next=moveIntoLoop(nested,'E','inner','C');
  assert.deepEqual(ids(next),['A','B','C','E','D']);
  assert.equal(stepLoopAttempts(next[3]),9);
  validateStepLoops(next);
  const out=moveIntoLoop(next,'E',null,'D');
  validateStepLoops(out);
  assert.deepEqual(ids(out),ids(original));
  assert.equal(out.at(-1).loops,undefined);
  assert.deepEqual(updateLoop(updateLoop(out,'outer',null),'inner',null),original);
  assert.equal(groupSteps(nested,['C','D'],'cross'),nested);
  assert.equal(groupSteps(original,['A','C'],'gap'),original);
});

test('a condition must reference a member and cannot leak between copies',()=>{
  const group = {...looped[1].loops[0],mode:'condition',condition:{id:'C',test:'contains',value:'done'}};
  const guarded=updateLoop(looped,'outer',group);
  validateStepLoops(guarded);
  assert.throws(()=>validateStepLoops(moveIntoLoop(guarded,'C',null,'D')), {code:'TASK_FLOW_INVALID'});
  const copies=insertSteps([], -1, guarded,2,{id:'source',name:'demo'});
  assert.notEqual(copies[1].loops[0].id,copies[6].loops[0].id);
  assert.equal(copies[6].loops[0].condition.id,copies[7].id);
  validateStepLoops(copies);
});

test('invalid loop rules, crossed boundaries, split parallel pairs and unsafe multipliers are refused',()=>{
  const rule=looped[1].loops[0];
  for (const patch of [{count:0},{count:2.5},{retries:20},{intervalMs:-10},{mode:'duration',durationMs:0},
    {mode:'condition',condition:{id:'A',test:'success'}},{onError:'ignore'},{extra:1}]) {
    assert.throws(()=>validateStepLoops(updateLoop(looped,'outer',{...rule,...patch})),{code:'TASK_FLOW_INVALID'});
  }
  const tooMany=groupSteps(updateLoop(looped,'outer',{...rule,count:4000}),['B'],'inner');
  assert.throws(()=>validateStepLoops(tooMany),{code:'TASK_FLOW_INVALID'});
  const split=[{...original[0],flow:{parallel:true}},...looped.slice(1)];
  assert.throws(()=>validateStepLoops(split),{code:'TASK_FLOW_INVALID'});
  const pair=groupSteps([{...original[0],flow:{parallel:true}},...original.slice(1)],['B'],'both');
  assert.equal(pair[0].loops[0].id,'both');
  validateStepLoops(pair);
});
