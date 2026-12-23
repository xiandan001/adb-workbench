const fieldNames = ['text', 'textContains', 'contentDesc', 'resourceId', 'packageName'];
const token = /\{\{([\p{L}\p{N}_-]{1,40})\}\}/gu;

// Parameter binding applies to selector values, never to commands, paths or script arguments.
function mapValues(steps, replacement) {
  return steps.map(step => {
    if (!['waitText', 'assertText'].includes(step.type)) return step;
    const updated = { ...step };
    for (const field of fieldNames) {
      if (typeof step[field] === 'string') updated[field] = step[field].replace(token, replacement);
    }
    return updated;
  });
}

export function parameterKeys(steps) {
  const keys = new Set();
  mapValues(steps, (raw, key) => { keys.add(key); return raw; });
  keys.delete('index');
  return [...keys];
}

export function bindParameters(steps, values) {
  return mapValues(steps, (raw, key) => Object.hasOwn(values, key) && values[key].trim() ? values[key] : raw);
}

export function compatibleFragment(draft, fragment) {
  return fragment?.id !== draft.id && fragment?.mode !== 'stress' && !fragment?.aiTargetDeviceId &&
    (draft.targetPlatform || 'android') === (fragment?.targetPlatform || 'android') &&
    fragment?.steps?.length > 0 && fragment.steps.every(step => flowSupported(step)) &&
    (!fragment.steps.some(step=>step.flow)||draft.mode!=='stress'&&(!draft.steps||draft.steps.every(flowSupported)));
}

export const repeatable = new Set(['delay','waitLog','waitText','assertText','perfSnapshot','imageCompare']);
const parallelTypes = new Set(['delay','waitLog','perfSnapshot']);
export const flowSupported = step => repeatable.has(step?.type) ||
  ['screenshot','tap','longPress','swipe','input','keyevent','launchApp'].includes(step?.type);
export const parallelPair = (steps,index) => {
  const first=steps[index],second=steps[index+1];
  return parallelTypes.has(first?.type)&&parallelTypes.has(second?.type)&&!steps[index-1]?.flow?.parallel&&
    !second.flow?.parallel&&second.flow?.when?.id!==first.id&&(first.type==='delay'||first.type!==second.type);
};

// A parallel flag points to the adjacent step, not to an ID. Structural edits
// must therefore preserve that exact pair, even if a new neighbor is eligible.
export const afterParallelGroup = (steps, index) => steps[index]?.flow?.parallel && steps[index+1] ? index + 1 : index;
const groupStart = (steps, index) => steps[index - 1]?.flow?.parallel ? index - 1 : index;

export function validFlowOrder(steps, previous = []) {
  const positions = new Map();
  for (const [index, step] of steps.entries()) {
    if (typeof step?.id !== 'string' || !step.id || positions.has(step.id)) return false;
    const { when, parallel } = step.flow || {};
    if (when !== undefined && !positions.has(when?.id)) return false;
    if (parallel !== undefined && (parallel !== true || !parallelPair(steps, index))) return false;
    positions.set(step.id, index);
  }
  for (const [index, step] of previous.entries()) {
    if (!step.flow?.parallel || !previous[index + 1]) continue;
    const head = positions.get(step.id), partner = positions.get(previous[index + 1].id);
    if ((head === undefined) !== (partner === undefined)) return false;
    if (steps[head]?.flow?.parallel && partner !== head + 1) return false;
  }
  return true;
}

function moveGroupAfter(steps, index, after) {
  const first = groupStart(steps, index);
  const last = afterParallelGroup(steps, first);
  if (after >= first - 1 && after <= last) return steps;
  const next = steps.slice();
  const group = next.splice(first, last - first + 1);
  next.splice(after + 1 - (after > last ? group.length : 0), 0, ...group);
  return validFlowOrder(next, steps) ? next : steps;
}

// Connecting A → B moves B immediately after A. The remaining chain stays
// connected; null denotes the start port, never an arbitrary disconnected node.
export function connectSteps(steps, fromId, toId) {
  const from = fromId === null ? -1 : steps.findIndex(step => step.id === fromId);
  const to = steps.findIndex(step => step.id === toId);
  if (to < 0 || (from < 0 && fromId !== null)) return steps;
  return moveGroupAfter(steps, to, afterParallelGroup(steps, from));
}

export function insertSteps(steps, after, fragment, copies = 1, source) {
  if (!Number.isInteger(copies) || copies < 1 || copies > 20 || !fragment.length ||
      fragment.length * copies > 200 || after < -1 || after >= steps.length) return steps;
  const added = [];
  for (let i = 0; i < copies; i++) {
    const identities=new Map(fragment.map(step=>[step.id,'step-'+crypto.randomUUID()]));
    // A reused script gets independent groups; a range within this draft
    // stays inside its enclosing group, not a new nested copy of the parent.
    const ownGroups = new Set(steps.flatMap(step=>(step.loops||[]).map(loop=>loop.id)));
    const groups = new Map();
    const subflow=source&&{scriptId:source.id,name:source.name,key:crypto.randomUUID()};
    for (const step of fragment) {
      const copy={...structuredClone(step),id:identities.get(step.id)};
      if(copy.flow?.when&&identities.has(copy.flow.when.id))copy.flow.when.id=identities.get(copy.flow.when.id);
      for (const loop of copy.loops || []) {
        if (!source && ownGroups.has(loop.id)) continue;
        if (!groups.has(loop.id)) groups.set(loop.id,'loop-'+crypto.randomUUID());
        loop.id=groups.get(loop.id);
        if (loop.condition && identities.has(loop.condition.id)) loop.condition.id=identities.get(loop.condition.id);
      }
      if(subflow)copy.flow={...copy.flow,subflow};
      added.push(copy);
    }
  }
  return [...steps.slice(0, after + 1), ...added, ...steps.slice(after + 1)];
}

export function changeFlow(steps,index,patch) {
  return steps.map((step,i)=>{
    if(i!==index)return step;
    const next={...step},flow={...step.flow,...patch};
    for(const key of Object.keys(flow))if(flow[key]===undefined)delete flow[key];
    if(Object.keys(flow).length)next.flow=flow;else delete next.flow;
    return next;
  });
}

export function shiftStep(steps, index, next) {
  if (index === next || !steps[index] || !steps[next]) return steps;
  const after = next < index ? groupStart(steps, next) - 1 : afterParallelGroup(steps, next);
  return moveGroupAfter(steps, index, after);
}
