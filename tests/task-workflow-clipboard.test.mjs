import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTaskClip, pasteTaskClip } from '../src/shared/taskWorkflowClipboard.js';
import { groupSteps, updateLoop } from '../src/shared/taskLoopEditing.js';
import { validateStepLoops } from '../electron/lib/task-loop-model.mjs';
import { validateFlow } from '../electron/lib/task-visual-flow.cjs';

const rows = (...ids) => ids.map(id=>({id, label:id, type:'delay',durationMs:100}));
const path = item => item.loops?.map(loop=>loop.id) || [];
const labels = items => items.map(row=>row.label).join('');
const valid = steps => {
  assert.equal(new Set(steps.map(step=>step.id)).size,steps.length);
  validateStepLoops(steps);
  validateFlow(steps,'replay');
};
const copyAfter = (steps,clip,afterId,loopId) => {
  const result=pasteTaskClip(steps,clip,afterId,loopId);
  assert.equal(result.ok,true,JSON.stringify(result.code));
  valid(result.steps);
  assert.deepEqual(result.ids,result.steps.slice(result.index,result.index+clip.steps.length).map(step=>step.id));
  return result;
};

test('single gestures and protocol settings are snapshots, not references to the original or a previous paste',()=>{
  const a={id:'a',type:'swipe',gestureSource:{width:1920,height:1080},points:[[10,20],[50,60]],timeoutMs:999};
  const b={id:'b',type:'rs232Query',rs232CommandId:'lango-005',rs232Command:{id:'lango-005',hex:'FE08'},rs232Readback:{rows:[{expected:'00'}]}};
  const c={id:'c',type:'ipControlQuery',ipCommandId:'lango-005'};
  const steps=[a,b,c];
  const clip=buildTaskClip(steps,['a']);
  const expected=structuredClone(a);
  a.points[0][0]=999;
  const first=copyAfter(steps,clip,'a');
  assert.deepEqual(first.steps[1],{...expected,id:first.ids[0]});
  first.steps[1].gestureSource.width=42;
  assert.equal(a.gestureSource.width,1920);
  const again=copyAfter(first.steps,clip,first.ids[0]);
  assert.deepEqual(again.steps[2],{...expected,id:again.ids[0]});
  const protocol=copyAfter(again.steps,buildTaskClip(steps,['b','c']),null);
  assert.deepEqual(protocol.steps[0],{...b,id:protocol.ids[0]});
  assert.deepEqual(protocol.steps[1],{...c,id:protocol.ids[1]});
  protocol.steps[0].rs232Readback.rows[0].expected='FF';
  assert.equal(b.rs232Readback.rows[0].expected,'00');
});

test('non-contiguous selection follows execution order and rebinds both local conditions and shared subflow identity',()=>{
  const steps=rows('a','b','c','d');
  const subflow={key:'run',name:'series',scriptId:'source'};
  steps[0].flow={subflow,repeat:2,until:'count'};
  steps[2].flow={subflow,when:{id:'a',test:'contains',value:'ready'}};
  const clip=buildTaskClip(steps,['c','a']);
  assert.equal(clip.lastId,'c');
  const pasted=copyAfter(steps,clip,clip.lastId);
  assert.equal(labels(pasted.steps),'abcacd');
  const [a,c]=pasted.steps.slice(3,5);
  assert.deepEqual(c.flow.when,{id:a.id,test:'contains',value:'ready'});
  assert.notEqual(a.flow.subflow.key,'run');
  assert.deepEqual(a.flow.subflow,c.flow.subflow);
  assert.equal(a.flow.subflow.scriptId,'source');
  assert.equal(a.flow.repeat,2);
  assert.equal(steps[2].flow.when.id,'a');
  assert.equal(subflow.key,'run');
});

test('an external dependency must still exist and precede the paste, never an unconditional fallback',()=>{
  const steps=rows('a','b','c');
  steps[2].flow={when:{id:'b',test:'failed'}};
  const clip=buildTaskClip(steps,['c']);
  assert.deepEqual(copyAfter(steps,clip,'b').steps[2].flow.when,steps[2].flow.when);
  assert.equal(pasteTaskClip(steps,clip,'a').code,'flow');
  assert.equal(pasteTaskClip(steps.slice(0,1),clip,'a').code,'flow');
  assert.deepEqual(steps[2].flow.when,{id:'b',test:'failed'});
});

test('parallel probes are atomic on either side of selection and insertion',()=>{
  const steps=rows('a','b','c');
  steps[0].flow={parallel:true};
  for (const selected of [['a'],['b'],['a','b']]) {
    const clip=buildTaskClip(steps,selected);
    const pasted=copyAfter(steps,clip,'a');
    assert.equal(pasted.index,2);
    assert.equal(labels(pasted.steps),'ababc');
    assert.equal(pasted.steps[2].flow.parallel,true);
  }
});

test('copying a complete outer group clones all nested loops and remaps exit checks per copy',()=>{
  let steps=groupSteps(rows('a','b','c','d','e'),['b','c','d'],'outer');
  steps=groupSteps(steps,['b','c'],'inner');
  steps=updateLoop(steps,'outer',{...steps[1].loops[0],mode:'condition',condition:{id:'d',test:'success'}});
  steps=updateLoop(steps,'inner',{...steps[1].loops[1],mode:'condition',condition:{id:'b',test:'elapsed',value:50}});
  const before=structuredClone(steps);
  for (const clip of [buildTaskClip(steps,[],'outer'),buildTaskClip(steps,['b','c','d'])]) {
    assert.equal(clip.loopId,'outer');
    const first=copyAfter(steps,clip,'b');
    assert.equal(labels(first.steps),'abcdbcde');
    assert.equal(first.nextParentId,null);
    const [b,c,d]=first.steps.slice(4,7);
    const [outer,inner]=b.loops;
    assert.equal(outer.id,first.loopId);
    assert.notEqual(inner.id,'inner');
    assert.notEqual(outer.id,'outer');
    assert.equal(outer.condition.id,d.id);
    assert.equal(inner.condition.id,b.id);
    assert.deepEqual(path(b),path(c));
    assert.deepEqual(path(d),[outer.id]);
    const next=copyAfter(first.steps,clip,d.id);
    assert.equal(next.nextParentId,null);
    assert.notEqual(next.loopId,first.loopId);
    assert.equal(next.steps[next.index].loops.length,2);
    inner.condition.value=12;
    assert.equal(clip.steps[0].loops[1].condition.value,50);
    assert.deepEqual(before,steps);
  }
});

test('selected inner group stays in its parent, even when the parent ends on the same node',()=>{
  const ids=['a','b'];
  const steps=groupSteps(groupSteps(rows(...ids),ids,'outer'),ids,'inner');
  const clip=buildTaskClip(steps,[],'inner');
  assert.equal(clip.loopId,'inner');
  assert.deepEqual(path(clip.steps[0]),['inner']);
  const first=copyAfter(steps,clip,'b');
  assert.deepEqual(path(first.steps[first.index]),['outer',first.loopId]);
  assert.equal(first.nextParentId,'outer');
  for (const parent of [undefined,first.nextParentId]) {
    const again=copyAfter(first.steps,clip,first.ids.at(-1),parent);
    assert.deepEqual(path(again.steps[again.index]),['outer',again.loopId]);
    assert.notEqual(again.loopId,first.loopId);
  }
});

test('partial selections inherit only their chosen destination and respect intact inner ranges',()=>{
  let steps=groupSteps(rows('a','b','c','d','e'),['b','c','d'],'outer');
  steps=groupSteps(steps,['c','d'],'inner');
  const clip=buildTaskClip(steps,['b','c']);
  assert.equal(clip.loopId,null);
  assert.ok(clip.steps.every(step=>!step.loops));
  const outside=copyAfter(steps,clip,'b',null);
  assert.equal(labels(outside.steps),'abcdbce');
  assert.deepEqual(path(outside.steps[outside.index]),[]);
  const inside=copyAfter(steps,clip,'c','outer');
  assert.equal(labels(inside.steps),'abcdbce');
  assert.deepEqual(path(inside.steps[inside.index]),['outer']);
  const deepest=copyAfter(steps,clip,'c','inner');
  assert.equal(labels(deepest.steps),'abcbcde');
  assert.deepEqual(path(deepest.steps[deepest.index]),['outer','inner']);
});

test('refuse missing anchors and over-depth copies without modifying the original or the clipboard',()=>{
  const steps=rows('a','b');
  assert.equal(buildTaskClip(steps,[]).code,'selection');
  assert.equal(buildTaskClip(steps,['a','gone']).code,'selection');
  assert.equal(buildTaskClip(steps,[],'gone').code,'selection');
  const clip=buildTaskClip(steps,['a']);
  assert.equal(pasteTaskClip(steps,clip,'gone').code,'selection');
  assert.equal(pasteTaskClip(steps,clip,'b','gone').code,'selection');
  const nested=['l1','l2','l3','l4'].reduce((a,id)=>groupSteps(a,['a'],id),steps);
  const group=buildTaskClip(nested,[],'l4');
  const snapshot=structuredClone([group,nested]);
  assert.equal(pasteTaskClip(nested,group,'a','l4').code,'loop');
  assert.deepEqual([group,nested],snapshot);
});
