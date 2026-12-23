import { validateStepLoops } from '../../electron/lib/task-loop-model.mjs';
import { loopHas, loopPathFor } from './taskLoopEditing.js';
import { afterParallelGroup, flowSupported, validFlowOrder } from './taskVisualFlow.js';

const reject = code => ({ ok:false, code });

function check(steps, previous) {
  if (!validFlowOrder(steps, previous) || (steps.some(s=>s.flow) && !steps.every(flowSupported))) return 'flow';
  try { validateStepLoops(steps); }
  catch { return 'loop'; }
}

// Steps carry the entire ancestor path. A selected group includes its children,
// not its parents, even when both groups happen to span the very same steps.
export function buildTaskClip(steps, ids, loopId) {
  const error = check(steps);
  if (error) return reject(error);
  const selection = new Set(loopId ? steps.filter(s=>loopHas(s,loopId)).map(s=>s.id) : ids);
  if (!selection.size) return reject('selection');
  // An implicit parallel edge always binds two adjacent probes. Never let a
  // partial copy make the last probe pair up with an unrelated neighbour.
  for (const [i,step] of steps.entries()) {
    if (!step.flow?.parallel) continue;
    const partner = steps[i+1];
    if (selection.has(step.id) || selection.has(partner.id)) {
      selection.add(step.id);
      selection.add(partner.id);
    }
  }
  const rows = steps.filter(s=>selection.has(s.id));
  if (rows.length!==selection.size) return reject('selection');
  const outside = new Set();
  for (const step of steps) {
    if (!selection.has(step.id)) for (const group of step.loops || []) outside.add(group.id);
  }
  const copies = rows.map(step=>{
    const copy = structuredClone(step);
    if (copy.loops) {
      const path = loopId ? copy.loops.slice(copy.loops.findIndex(item=>item.id===loopId))
        : copy.loops.filter(item=>rows.length>1 && !outside.has(item.id));
      if (path.length) copy.loops=path;
      else delete copy.loops;
    }
    return copy;
  });
  const root = copies[0].loops?.[0]?.id;
  return { ok:true, steps:copies, lastId:copies.at(-1).id, loopId:root && loopHas(copies.at(-1),root) ? root : null };
}

// The default target is the anchor's innermost group. If the clipboard ends
// in an entire loop, keep it beside that loop rather than multiplying rounds.
function destination(steps, clip, afterId, loopId) {
  const anchor = afterId==null ? -1 : steps.findIndex(step=>step.id===afterId);
  if (afterId!=null && anchor<0) return null;
  let index = afterParallelGroup(steps,anchor)+1;
  const before = steps[index-1]?.loops || [];
  let path = loopPathFor(steps,loopId);
  if (!path) return null;
  if (loopId===undefined) {
    path = before;
    const own = new Set(clip.steps.flatMap(step=>(step.loops || []).map(group=>group.id)));
    const first = path.findIndex(group=>own.has(group.id));
    if (first>=0) path=path.slice(0,first);
    else {
      // Repeating Paste on a newly cloned group sees fresh IDs. Exit only
      // the copied levels, not a parent that ends on the same step.
      const depth = clip.steps.at(-1).loops?.length || 0;
      path=path.filter((group,i)=>i<before.length-depth || loopHas(steps[index],group.id));
    }
  }
  // At an explicit outer insertion point, advance past a child as a unit.
  const child = before[path.length];
  while (child && loopHas(steps[index],child.id)) index++;
  const parent = path.at(-1)?.id;
  if (parent && !loopHas(steps[index-1],parent) && !loopHas(steps[index],parent)) return null;
  return {index,path};
}

export function pasteTaskClip(steps, clip, afterId, loopId) {
  if (!clip?.ok || !clip.steps?.length) return reject('selection');
  const point = destination(steps,clip,afterId,loopId);
  if (!point) return reject('selection');
  const {index,path} = point;
  const nodes = new Map(clip.steps.map(step=>[step.id,'step-'+crypto.randomUUID()]));
  const loops = new Map(), subflows = new Map();
  const added = clip.steps.map(step=>{
    const copy = structuredClone(step);
    copy.id=nodes.get(step.id);
    const when = copy.flow?.when;
    if (when && nodes.has(when.id)) when.id=nodes.get(when.id);
    const sub = copy.flow?.subflow;
    if (sub) {
      if (!subflows.has(sub.key)) subflows.set(sub.key,crypto.randomUUID());
      sub.key=subflows.get(sub.key);
    }
    for (const loop of copy.loops || []) {
      if (!loops.has(loop.id)) loops.set(loop.id,'loop-'+crypto.randomUUID());
      loop.id=loops.get(loop.id);
      if (loop.condition) loop.condition.id=nodes.get(loop.condition.id);
    }
    if (path.length) copy.loops=[...structuredClone(path),...copy.loops||[]];
    return copy;
  });
  const next = [...steps.slice(0,index),...added,...steps.slice(index)];
  // External conditions still refer to the original task. If their source was
  // deleted or is now too late, reject the whole paste without weakening them.
  const error = check(next,steps);
  if (error) return reject(error);
  return { ok:true, steps:next, index, ids:[...nodes.values()],
    loopId:loops.get(clip.loopId) ?? null, nextParentId:path.at(-1)?.id ?? null };
}
