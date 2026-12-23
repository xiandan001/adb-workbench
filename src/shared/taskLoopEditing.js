import { MAX_DEPTH } from '../../electron/lib/task-loop-model.mjs';

export const loopHas = (step,id) => step?.loops?.some(group=>group.id===id) === true;

function withPath(step,loops) {
  const copy={...step};
  if (loops.length) copy.loops=loops;
  else delete copy.loops;
  return copy;
}

export function loopPathFor(steps,id) {
  if (id==null) return [];
  const path=steps.find(step=>loopHas(step,id))?.loops;
  return path?.slice(0,path.findIndex(item=>item.id===id)+1);
}

export function groupSteps(steps, ids, loopId) {
  const selected=new Set(ids);
  const indices=steps.flatMap((step,i)=>selected.has(step.id)?[i]:[]);
  if (!indices.length || indices.length!==selected.size) return steps;
  let first=indices[0], last=indices.at(-1);
  if (last-first+1!==indices.length) return steps;
  if (steps[first-1]?.flow?.parallel) first--;
  if (steps[last].flow?.parallel) last++;
  const a=steps[first].loops || [], b=steps[last]?.loops || [];
  let depth=0;
  while (depth<a.length && a[depth].id===b[depth]?.id) depth++;
  // A range may contain whole child loops, but it cannot cut through one.
  if (loopHas(steps[first-1],a[depth]?.id)||loopHas(steps[last+1],b[depth]?.id)) return steps;
  const group={id:loopId,mode:'count',count:3,durationMs:30000,intervalMs:0,retries:0,onError:'stop'};
  if (steps.slice(first,last+1).some(step=>step.loops?.length>=MAX_DEPTH)) return steps;
  return steps.map((step,i)=>{
    if (i<first||i>last) return step;
    const path=[...step.loops||[]];
    path.splice(depth,0,group);
    return withPath(step,path);
  });
}

export function updateLoop(steps,id,config) {
  return steps.map(step=>!loopHas(step,id)?step:withPath(step,
    step.loops.flatMap(item=>item.id===id?(config?[config]:[]):[item])));
}

export function moveIntoLoop(steps,id,loopId,afterId) {
  const path=loopPathFor(steps,loopId);
  const index=steps.findIndex(step=>step.id===id);
  const anchor=afterId===null?-1:steps.findIndex(step=>step.id===afterId);
  if (!path||index<0||(afterId!==null&&anchor<0)) return steps;
  const first=steps[index-1]?.flow?.parallel?index-1:index;
  const count=steps[first].flow?.parallel?2:1;
  const next=steps.slice();
  const moving=next.splice(first,count).map(step=>withPath(step,path));
  const slot=anchor<first?anchor+1:Math.max(first,anchor+1-count);
  const shared=(a,b)=>a?.loops?.some(item=>loopHas(b,item.id)&&!path.some(x=>x.id===item.id));
  // A drop outside a group snaps to its nearest boundary, never splitting a nested group.
  const empty=loopId==null || !next.some(step=>loopHas(step,loopId));
  const legal=pos=>!shared(next[pos-1],next[pos])&&!next[pos-1]?.flow?.parallel&&
    (empty||loopHas(next[pos-1],loopId)||loopHas(next[pos],loopId));
  let at=slot;
  for (let gap=0;gap<=next.length;gap++) {
    if (slot+gap<=next.length&&legal(slot+gap)) {at=slot+gap;break;}
    if (slot>=gap&&legal(slot-gap)) {at=slot-gap;break;}
  }
  next.splice(at,0,...moving);
  return next;
}
