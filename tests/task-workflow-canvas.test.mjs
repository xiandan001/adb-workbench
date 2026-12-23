import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  footer, frameView, joinPoint, limitView, nearestSlot, revealNode, scrollView, taskLayout, zoomView,
  loopHeader, loopSlot, selectedByBox, contiguousSelection,
} from '../src/shared/taskCanvasLayout.js';

const steps = ['a', 'b', 'c', 'd'].map(id => ({id,type:'delay'}));
const size = { w: 490, h: 600 };

test('parallel pairs fork in one row; library drops insert before or after the pair, never inside it', () => {
  const pair = steps.map(step => step.id === 'b' ? {...step,flow:{parallel:true}} : step);
  const { lanes, byId } = taskLayout(pair);
  assert.deepEqual(lanes.map(row=>row.map(n=>n.id)), [[null],['a'],['b','c'],['d'],[undefined]]);
  const b = byId.get('b'), c = byId.get('c');
  assert.equal(b.y,c.y);
  assert.ok(b.x + b.w/2 < c.x - c.w/2);
  assert.equal(nearestSlot(lanes,joinPoint(lanes[0],lanes[1])),null);
  assert.equal(nearestSlot(lanes,joinPoint(lanes[1],lanes[2])),'a');
  assert.equal(nearestSlot(lanes,joinPoint(lanes[2],lanes[3])),'c');
  assert.equal(nearestSlot(lanes,joinPoint(lanes[3],lanes[4])),'d');
  assert.equal(nearestSlot(taskLayout([]).lanes,{x:0,y:200}),null);
});

test('node offsets follow stable IDs across insertion/reorder without changing step data or covering another card', () => {
  const copy = structuredClone(steps);
  const offsets = new Map([['b',{x:80,y:5}],['c',{x:0,y:-136}]]);
  const initial = taskLayout(steps,offsets);
  assert.equal(initial.byId.get('b').x,80);
  assert.equal(initial.byId.get('c').x,0);
  assert.equal(initial.byId.get('c').y,initial.byId.get('c').baseY);
  const rearranged = taskLayout([{id:'new'},steps[1],steps[0],steps[3],steps[2]],offsets);
  assert.equal(rearranged.byId.get('b').x,80);
  assert.equal(rearranged.byId.get('a').x,0);
  for(const node of rearranged.nodes){
    for(const other of rearranged.nodes){
      if (other!==node && Math.abs(node.x-other.x)<(node.w+other.w)/2) {
        assert.ok(node.y+node.h<other.y || other.y+other.h<node.y);
      }
    }
  }
  assert.deepEqual(steps,copy);
  assert.equal(taskLayout(steps).byId.get('b').x,0);
});

test('backward joins wrap around their endpoint cards', () => {
  const {lanes} = taskLayout(steps, new Map([['b',{x:400,y:-150}]]));
  const join = joinPoint(lanes[1],lanes[2]);
  assert.equal(join.reverse,true);
  assert.ok(join.x>lanes[2][0].x+lanes[2][0].w/2);
});

test('zoom keeps the cursor anchor fixed and layout bounds include manual positions', () => {
  const {bounds} = taskLayout(steps, new Map([['c',{x:360,y:-440}]]));
  assert.equal(bounds.right,504);
  assert.ok(bounds.top<0);
  const view = frameView(size,bounds,true), point={x:154,y:193};
  assert.ok(view.y+view.scale*bounds.bottom<=size.h-footer);
  assert.ok(view.x+view.scale*bounds.right<=size.w);
  for (const requested of [.01,.45,1,4]) {
    const result = zoomView(view,point,requested);
    assert.ok(result.scale>=.2 && result.scale<=1.75);
    for (const axis of ['x','y']) assert.ok(Math.abs((point[axis]-result[axis])/result.scale -
      (point[axis]-view[axis])/view.scale)<1e-6);
  }
});

test('long sequences stay at readable zoom; a requested offscreen step is entirely above the toolbar', () => {
  const { nodes, bounds } = taskLayout(Array.from({length:500},(_,id)=>({id:String(id)})));
  const view = frameView(size,bounds,false);
  assert.ok(view.scale>=.87);
  const last = nodes.at(-2);
  const target = revealNode(view,size,last);
  assert.ok(target.y+(last.y+last.h)*view.scale <= size.h-footer);
  assert.ok(target.y+last.y*view.scale>0);
  const clamped=limitView({...view,y:-1e8},size,bounds);
  assert.ok(clamped.y+bounds.bottom>0);
});

test('compact first view reveals two full nodes and reserves a separate toolbar row',()=>{
  const narrow={w:475,h:350};
  const {nodes,bounds} = taskLayout(steps);
  const view = frameView(narrow,bounds,false);
  assert.ok(view.scale>=.87);
  const second=nodes[2];
  assert.ok(view.y+(second.y+second.h)*view.scale+10<=narrow.h-footer);
});

test('scrolling to either end retains the first or last step and keeps the opposite axis fixed',()=>{
  for(const count of [3,500]){
    const {nodes,bounds}=taskLayout(Array.from({length:count},(_,i)=>({id:'item'+i})));
    const compact={w:480,h:350}, view=frameView(compact,bounds,false);
    const end=scrollView(view,compact,bounds,0,1e6);
    const start=scrollView(end,compact,bounds,0,-1e6);
    assert.equal(end.x,view.x);
    assert.ok(end.y+end.scale*nodes.at(-2).y>0);
    assert.equal(end.y+end.scale*bounds.bottom,compact.h-footer-14);
    assert.equal(start.y,14);
  }
});

function nested() {
  const outer={id:'outer',mode:'duration',durationMs:30000};
  const inner={id:'inner',mode:'count',count:5};
  return steps.map((step,i)=>({...step,loops:i===3?[]:i===0?[outer]:[outer,inner]}));
}

test('loop frames nest without overlapping headers, step cards or edge actions',()=>{
  const model=taskLayout(nested());
  const [outer,inner]=model.loops;
  const bottom=n=>n.y+n.h;
  assert.deepEqual(model.loops.map(g=>[g.id,g.first,g.last,g.depth]),[['outer',0,2,0],['inner',1,2,1]]);
  assert.ok(outer.y<inner.y && bottom(outer)>bottom(inner) && outer.w>inner.w);
  for(const node of model.nodes)for(const group of model.loops){
    if (node.loops?.includes(group)) {
      assert.ok(group.y+loopHeader<node.y && bottom(group)>bottom(node));
      assert.ok(Math.abs(node.x)+node.w/2<group.w/2);
    } else assert.ok(node.y>bottom(group) || bottom(node)<group.y);
  }
  for(let i=1;i<model.lanes.length;i++){
    const p=joinPoint(model.lanes[i-1],model.lanes[i]);
    assert.ok(!model.loops.some(g=>p.y>=g.y-12 && p.y<=g.y+loopHeader+12));
  }
});

test('box selection follows workflow order, Ctrl gaps rejected; moving into or out of a loop uses its direct parent',()=>{
  const model=taskLayout(nested());
  const [,inner]=model.loops;
  const a=model.byId.get('a'), c=model.byId.get('c');
  const area=selectedByBox(model,{x:-90,y:a.y,w:160,h:c.y-a.y+50});
  assert.deepEqual(area,['a','b','c']);
  assert.ok(contiguousSelection(model,area));
  assert.ok(!contiguousSelection(model,['a','c']));
  const entry=loopSlot(model,{x:15,y:inner.y+20},'d');
  assert.deepEqual(entry,{loopId:'inner',afterId:'a',number:2});
  assert.deepEqual(loopSlot(model,{x:20,y:c.y},'c'),null);
  assert.equal(loopSlot(model,{x:0,y:a.y},'c').loopId,'outer');
  assert.deepEqual(loopSlot(model,{x:0,y:900},'c',true),{loopId:'outer',afterId:'b',number:1});
  assert.equal(loopSlot(model,{x:0,y:900},'a',true).loopId,null);
  assert.equal(loopSlot(model,{x:200,y:c.y+20},'b').loopId,null);
});

test('restoring offsets never visually moves a step across a newly created loop',()=>{
  const model=taskLayout(nested(),new Map([['d',{x:0,y:-400}],['a',{x:500,y:0}],['b',{x:0,y:-40}]]));
  for (const id of ['a','b','d']) {
    const node=model.byId.get(id);
    assert.equal(node.y,node.baseY);
    assert.equal(node.x,node.baseX);
  }
});
