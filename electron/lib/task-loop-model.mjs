// Loop paths are attached to real steps so existing editors, exports and review
// fingerprints carry the range without materializing an execution per round.
export const MAX_DEPTH = 4;
export const MAX_ROUNDS = 10000;
export const MAX_DURATION = 86400000;
export const MAX_RETRIES = 5;
export const MAX_INTERVAL = 600000;
const modes = ['count','duration','condition'];
const outcomes = ['stop','break','continue'];
const tests = ['success','failed','contains','notContains','elapsed'];
const validId = id => typeof id==='string' && !!id.trim() && id.length<=200 && !/[\p{C}]/u.test(id);
const exact = (o,keys) => o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).every(k=>keys.includes(k));
const range = (n,min,max) => Number.isSafeInteger(n) && n>=min && n<=max;

function invalid(stepIndex) {
  throw Object.assign(new Error('TASK_FLOW_INVALID'),{code:'TASK_FLOW_INVALID',stepIndex});
}

function validCondition(rule) {
  if (!exact(rule,['id','test','value']) || !validId(rule.id) || !tests.includes(rule.test)) return false;
  if (rule.test==='elapsed') return range(rule.value,1,MAX_DURATION);
  if (rule.test==='contains'||rule.test==='notContains') return validId(rule.value);
  return rule.value===undefined;
}

function validLoop(loop) {
  if (!exact(loop,['id','mode','count','durationMs','intervalMs','retries','onError','condition']) ||
      !validId(loop.id) || !modes.includes(loop.mode) || !outcomes.includes(loop.onError) ||
      !range(loop.retries,0,MAX_RETRIES) || !range(loop.intervalMs,0,MAX_INTERVAL)) return false;
  if (loop.mode==='duration' ? !range(loop.durationMs,1,MAX_DURATION) : !range(loop.count,1,MAX_ROUNDS)) return false;
  if (loop.mode!=='duration' && loop.durationMs!==undefined && !range(loop.durationMs,0,MAX_DURATION)) return false;
  if (loop.mode==='duration' && loop.count!==undefined && !range(loop.count,0,MAX_ROUNDS)) return false;
  return loop.mode==='condition' ? validCondition(loop.condition) : loop.condition===undefined;
}

export function loopKey(loop) {
  const c=loop.condition;
  return JSON.stringify([loop.id,loop.mode,loop.count,loop.durationMs,loop.intervalMs,loop.retries,loop.onError,c?.id,c?.test,c?.value]);
}

export function samePath(a,b) {
  const left=a?.loops||[],right=b?.loops||[];
  return left.length===right.length && left.every((loop,i)=>loop.id===right[i].id);
}

export function validateStepLoops(steps) {
  if (!steps.some(step=>step?.loops!==undefined)) return;
  const groups=new Map(), indices=new Map();
  for (const [i,step] of steps.entries()) {
    if (!validId(step?.id)||indices.has(step.id)) invalid(i);
    indices.set(step.id,i);
    const path=step.loops===undefined?[]:step.loops;
    if (!Array.isArray(path)||path.length>MAX_DEPTH) invalid(i);
    for (const [level,loop] of path.entries()) {
      if (!validLoop(loop)) invalid(i);
      const parent=path[level-1]?.id;
      const known=groups.get(loop.id);
      if (!known) groups.set(loop.id,{first:i,last:i,key:loopKey(loop),parent,loop});
      else {
        if(known.last!==i-1||known.parent!==parent||known.key!==loopKey(loop)) invalid(i);
        known.last=i;
      }
    }
    if (path.reduce((count,loop)=>count*(loop.mode==='duration'?1:loop.count),1)>MAX_ROUNDS) invalid(i);
    if (steps[i-1]?.flow?.parallel && !samePath(steps[i-1],step)) invalid(i);
  }
  for (const {first,last,loop} of groups.values()) {
    if (loop.mode!=='condition') continue;
    const position=indices.get(loop.condition.id);
    if(position===undefined||position<first||position>last) invalid(first);
  }
}

export function stepLoopAttempts(step,baseAttempts=1) {
  if (!step?.loops?.length || baseAttempts==null) return baseAttempts;
  let n=baseAttempts;
  for (const loop of step.loops) {
    if (loop.mode==='duration') return null;
    n*=loop.count;
  }
  n*=1+step.loops.at(-1).retries;
  return Number.isSafeInteger(n) ? n : Number.MAX_SAFE_INTEGER;
}
