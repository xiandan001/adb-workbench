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

export function insertSteps(steps, after, fragment, copies = 1, source) {
  if (!Number.isInteger(copies) || copies < 1 || copies > 20 || !fragment.length ||
      fragment.length * copies > 200 || after < -1 || after >= steps.length) return steps;
  const added = [];
  for (let i = 0; i < copies; i++) {
    const identities=new Map(fragment.map(step=>[step.id,'step-'+crypto.randomUUID()]));
    const subflow=source&&{scriptId:source.id,name:source.name,key:crypto.randomUUID()};
    for (const step of fragment) {
      const copy={...structuredClone(step),id:identities.get(step.id)};
      if(copy.flow?.when&&identities.has(copy.flow.when.id))copy.flow.when.id=identities.get(copy.flow.when.id);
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
  const copy = steps.slice();
  copy.splice(next, 0, ...copy.splice(index, 1));
  return copy;
}
