import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { validateStepLoops } from '../electron/lib/task-loop-model.mjs';
import { connectSteps, validFlowOrder, flowSupported } from '../src/shared/taskVisualFlow.js';
import { groupSteps, updateLoop } from '../src/shared/taskLoopEditing.js';

const source = readFileSync(new URL('../src/shared/useTaskSequence.js', import.meta.url),'utf8')
  .replace(/^import .+;\r?\n/gm, '').replace('export default function','function');

function editor() {
  let steps = ['a','b','c'].map(id=>({id,type:'delay'}));
  let selectedId='a', selectedLoopId, cursor=0;
  const slots=[], writes=[], updates=[];
  const useTaskSequence=runInNewContext(source+'\nuseTaskSequence;',{
    validateStepLoops, connectSteps, validFlowOrder, flowSupported, tr:message=>message,
    loadOffsets:()=>new Map(), saveOffsets:(key,offsets)=>writes.push([key,offsets]),
    useState(initial) {
      const i=cursor++;
      if (!(i in slots)) slots[i]=typeof initial==='function'?initial():initial;
      return [slots[i], value=>{ slots[i]=value; }];
    },
  });
  function render(disabled=false) {
    cursor=0;
    return useTaskSequence({steps,layoutKey:'task',selectedId,selectedLoopId,disabled,
      select(id){selectedId=id;selectedLoopId=undefined;},
      selectLoop(id){selectedLoopId=id;},
      update(next){updates.push(next);steps=next;},
    });
  }
  return { render, writes, updates, steps:()=>steps, order:()=>steps.map(s=>s.id).join(''),
    loop:()=>selectedLoopId, selectLoop:id=>{selectedLoopId=id;} };
}

test('layout and links share one history; moving and arranging never rewrite the script',()=>{
  const e=editor(), offsets=new Map([['b',{x:80,y:5}]]);
  e.render().layout(offsets);
  assert.equal(e.updates.length,0);
  e.render().connect('a','c');
  e.render().layout(new Map());
  assert.equal(e.order(),'acb');
  e.render().undo();
  assert.equal(e.render().offsets,offsets);
  assert.equal(e.order(),'acb');
  e.render().undo();
  assert.equal(e.order(),'abc');
  e.render().undo();
  assert.equal(e.render().offsets.size,0);
  assert.equal(e.render().undo,null);
  for(let i=0;i<3;i++) e.render().redo();
  assert.equal(e.render().redo,null);
  assert.equal(e.order(),'acb');
  assert.equal(e.render().offsets.size,0);
  assert.equal(e.updates.length,3);
  assert.equal(e.writes.length,6);
  assert.ok(e.writes.every(([id])=>id==='task'));
});

test('restoring a loop restores the inspector; a new move invalidates redo, a no-op does not',()=>{
  const e=editor();
  const grouped=groupSteps(e.steps(),['a','b'],'loop');
  e.render().apply(grouped,0);
  e.selectLoop('loop');
  e.render().apply(updateLoop(grouped,'loop',null),0);
  e.render().undo();
  assert.equal(e.loop(),'loop');
  assert.equal(e.steps(),grouped);
  e.render().layout(new Map());
  assert.ok(e.render().redo);
  e.render().layout(new Map([['a',{x:30,y:0}]]));
  assert.equal(e.render().redo,null);
  e.render(true).undo();
  assert.equal(e.render().offsets.size,1);
});

test('a long drag history retains only the latest thirty committed changes',()=>{
  const e=editor();
  for(let x=1;x<=42;x++) e.render().layout(new Map([['b',{x,y:0}]]));
  for(let i=0;i<30;i++) e.render().undo();
  assert.equal(e.render().offsets.get('b').x,12);
  assert.equal(e.render().undo,null);
  assert.equal(e.updates.length,0);
});
