import { validateStepLoops } from '../../electron/lib/task-loop-model.mjs';
import { loopPathFor } from './taskLoopEditing.js';
import { loadOffsets, saveOffsets } from './taskCanvasLayout.js';
import { useState } from 'react';
import { tr } from './i18n.js';
import { afterParallelGroup, connectSteps, flowSupported, shiftStep, validFlowOrder } from './taskVisualFlow.js';
import { mergeRecordedStepPatch, replaceRecordedGesture } from './taskRecorderGesture.js';

const empty = { past: [], future: [] };

// Keep immutable steps, not screenshots, component state or selection credentials.
export default function useTaskSequence({ steps, layoutKey, selectedId, selectedLoopId, select, selectLoop, readSelection, restoreSelection, update, disabled, notify }) {
  const [offsets,setOffsets] = useState(()=>loadOffsets(layoutKey));
  const [edits, setEdits] = useState(empty);
  const history = edits.current === steps ? edits : empty;
  const indexOf = id => steps.findIndex(step => step.id === id);
  const warn = () => {
    notify?.(tr('请先解除相关条件或并行关系，再调整步骤。'));
    return false;
  };
  // Maps are replaced only at pointer-up. A drag and a step edit share the
  // same bounded timeline; moving a node never dirties the executable script.
  const snapshot = () => ({ steps, offsets, id:selectedId, loopId:selectedLoopId, selection:readSelection?.() });
  function remember(next,group) {
    const past = group && group===history.group ? history.past :
      [...history.past.slice(-29),snapshot()];
    setEdits({current:next, past, future:[], group});
  }
  function setLayout(next) {
    setOffsets(next);
    saveOffsets(layoutKey,next);
  }
  function layout(next) {
    if (disabled || (next.size===offsets.size && [...next].every(([id,p])=>{
      const prior=offsets.get(id);
      return prior?.x===p.x && prior?.y===p.y;
    }))) return;
    remember(steps);
    setLayout(next);
  }
  function apply(next, index, field, nextOffsets) {
    if (disabled || steps === next) return false;
    try { validateStepLoops(next); }
    catch {
      notify?.(tr('请保持循环步骤连续，保留退出条件来源，并检查次数和嵌套上限。'));
      return false;
    }
    if (!validFlowOrder(next,steps)) return warn();
    if (next.some(step=>step.flow) && !next.every(flowSupported)) {
      notify?.(tr('当前包含流程规则，不能混入不支持规则的步骤。'));
      return false;
    }
    const group = field && steps[index]?.id + ':' + field;
    remember(next,group);
    if (nextOffsets) setLayout(nextOffsets);
    update(next);
    if (!field) select(next[index]?.id ?? next.at(-1)?.id ?? null);
    return true;
  }
  function restore(redo) {
    const list = redo ? history.future : history.past;
    const target = list.at(-1);
    if (!target || disabled) return;
    const previous = list.slice(0,-1);
    const other = [...(redo ? history.past : history.future), snapshot()];
    setEdits({current:target.steps, past:redo ? other : previous, future:redo ? previous : other});
    if (target.steps!==steps) update(target.steps);
    if (target.offsets!==offsets) setLayout(target.offsets);
    if (target.selection) restoreSelection(target.selection,target.steps);
    else if (target.loopId) selectLoop(target.loopId,target.steps);
    else select(target.id);
  }
  function add(step,afterId,loopId) {
    const index = afterId==null ? -1 : indexOf(afterId);
    if (afterId!=null && index<0) return false;
    const at = afterParallelGroup(steps,index)+1;
    const path=loopId===undefined ? steps[at-1]?.loops : loopPathFor(steps,loopId);
    if (loopId && !path) return false;
    if (path?.length) step={...step,loops:path};
    return apply([...steps.slice(0,at),step,...steps.slice(at)],at);
  }
  function remove(id) {
    const at = indexOf(id);
    if (at>=0) apply(steps.filter(row=>row.id!==id),at);
  }
  function move(id,delta) {
    const index = indexOf(id);
    if (index<0) return;
    const start = steps[index-1]?.flow?.parallel ? index-1 : index;
    const to = (delta<0 ? start : afterParallelGroup(steps,start)) + delta;
    if (!steps[to]) return;
    const next = shiftStep(steps,index,to);
    if (next === steps) return warn();
    return apply(next,next.indexOf(steps[index]));
  }
  function connect(fromId,toId) {
    const next = connectSteps(steps,fromId,toId);
    if (next === steps) {
      const from = fromId===null ? -1 : indexOf(fromId);
      const at = indexOf(toId);
      if (at>=0 && (fromId===null || from>=0) && afterParallelGroup(steps,from)+1===at) return true;
      return warn();
    }
    return apply(next,next.findIndex(step=>step.id===toId));
  }
  function duplicate(id) {
    const original = steps[indexOf(id)];
    if (!original) return;
    const copy = { ...structuredClone(original), id:'step-'+crypto.randomUUID() };
    if (copy.flow?.parallel) {
      delete copy.flow.parallel;
      if (!Object.keys(copy.flow).length) delete copy.flow;
    }
    add(copy,id);
  }
  function recordGesture(id,recorded) {
    const index=indexOf(id);
    if (index<0) return false;
    const next=steps.slice();
    next[index]=replaceRecordedGesture(steps[index],recorded);
    return next[index]!==steps[index] && apply(next,index);
  }
  function change(id,patch) {
    const index = indexOf(id);
    if (index<0) return;
    const step=steps[index];
    const next = steps.slice();
    next[index] = patch.type && patch.type!==step.type
      ? {...patch, id, critical:step.critical, loops:step.loops, flow:step.flow, continueOnError:step.continueOnError}
      : mergeRecordedStepPatch(step,patch);
    apply(next,index,Object.keys(patch).join(','));
  }
  return { add, move, connect, duplicate, remove, change, recordGesture, apply, offsets, layout,
    undo:history.past.length ? ()=>restore(false) : null,
    redo:history.future.length ? ()=>restore(true) : null };
}
