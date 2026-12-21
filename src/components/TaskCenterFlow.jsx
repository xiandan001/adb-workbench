import ChoiceMenu from './ChoiceMenu.jsx';
import { useMemo, useRef, useState } from 'react';
import { ArrowRight, ArrowLeft, Workflow, Undo2, Redo2 } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { bindParameters, compatibleFragment, insertSteps, parameterKeys, shiftStep, flowSupported } from '../shared/taskVisualFlow';
import TaskCenterFlowRules from './TaskCenterFlowRules.jsx';
import { flowSummary } from '../shared/taskFlowSummary.js';

export default function TaskCenterFlow({ draft, scripts, theme, update, edit, summary }) {
  useLocale();
  const [expanded, open] = useState(false);
  return <details className="mt-3 rounded-xl border border-current/10" onToggle={event => open(event.currentTarget.open)}>
    <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-medium">
      <Workflow size={16}/>{tr('流程编排')}
      <span className={'ml-auto text-xs '+theme.textMuted}>{expanded ? tr('收起') : tr('排序、重复与复用')}</span>
    </summary>
    {expanded && <FlowControls draft={draft} scripts={scripts} theme={theme} update={update} edit={edit} summary={summary}/>}
  </details>;
}

function FlowControls({ draft, scripts, theme, update, edit, summary }) {
  const [focus, select] = useState(0), [end, selectEnd] = useState(0);
  const [rounds, setRounds] = useState(2), [values, setValues] = useState({});
  const [history, remember] = useState(null);
  const dragging = useRef(null);
  const steps = draft.steps;
  const index = Math.min(focus, steps.length - 1);
  const last = Math.min(steps.length - 1, Math.max(index, end));
  const current = steps[index];
  const keys = useMemo(() => parameterKeys(steps), [steps]);
  const fragments = scripts.filter(script => compatibleFragment(draft, script) && script.steps.length <= 200);
  const input = 'min-w-0 rounded-lg border px-2 py-1.5 ' + theme.input;
  const action = 'inline-flex items-center gap-1 rounded-lg border border-current/15 px-2.5 py-1.5 hover:bg-current/5 disabled:opacity-40';
  const active = history?.after === steps ? history : null;
  const choose = i => { select(i); selectEnd(i); };
  function apply(next, position = index) {
    if (next === steps) return;
    remember({ before: steps, after: next, redo: false });
    update(next);
    choose(Math.max(0,position));
  }
  function move(from, to) { apply(shiftStep(steps, from, to), to); }
  return <div className="space-y-3 px-3 pb-3 text-xs">
    {current && <div className="flex max-h-56 flex-wrap items-center gap-2 overflow-auto">
      {steps.map((step, i) => {
        const node = summary(step);
        return <div className="flex items-center gap-2" key={step.id}>
          {i > 0 && (steps[i-1]?.flow?.parallel?<span className="text-emerald-600">∥</span>:<ArrowRight size={13} className={theme.textMuted}/>)}
          <button type="button" draggable aria-pressed={index === i} title={node.detail}
            onClick={() => choose(i)} onDoubleClick={() => edit(i)}
            onDragStart={event => { dragging.current = i; event.dataTransfer.effectAllowed='move'; event.dataTransfer.setData('text/plain', String(i + 1)); }}
            onDragEnd={() => { dragging.current = null; }}
            onDragOver={event => { if (dragging.current !== null) event.preventDefault(); }}
            onDrop={event => { if (dragging.current !== null) { event.preventDefault(); move(dragging.current, i); dragging.current = null; } }}
            className={'flex max-w-52 cursor-grab items-center gap-2 rounded-lg border px-3 py-2 text-left ' +
              (index === i ? 'border-emerald-500 bg-emerald-500/10' : 'border-current/15')}>
            <span className={theme.textMuted}>{i+1}</span>
            <span className="min-w-0"><span className="block truncate">{node.title}</span>
              {step.flow&&<span className={'block truncate '+theme.textMuted}>{flowSummary(step,steps)}</span>}</span>
          </button>
        </div>;
      })}
    </div>}
    <div className="flex flex-wrap items-center gap-2">
      {current && <>
        <button type="button" className={action} onClick={() => edit(index)}>{tr('编辑步骤')} {index+1}</button>
        <button type="button" className={action} disabled={!index} aria-label={tr('上移')} onClick={() => move(index,index-1)}><ArrowLeft size={14}/></button>
        <button type="button" className={action} disabled={index === steps.length-1} aria-label={tr('下移')} onClick={() => move(index,index+1)}><ArrowRight size={14}/></button>
        {draft.mode !== 'stress' && !draft.continueOnError && !steps.every(flowSupported) && !current.flow?.onError && <label className="flex items-center gap-1.5">
          <input type="checkbox" className="accent-emerald-500" checked={Boolean(current.continueOnError)}
            onChange={event => apply(steps.map((step,i) => index === i ? { ...step, continueOnError: event.target.checked } : step))}/>
          {tr('此步失败仍继续')}
        </label>}
      </>}
      {fragments.length > 0 && <ChoiceMenu className={input+' max-w-64'} value="" aria-label={tr('插入已保存步骤')}
        onChange={event => { const fragment = fragments.find(item => item.id === event.target.value); if (fragment) apply(insertSteps(steps,index,fragment.steps,1,
          draft.mode!=='stress'&&steps.every(flowSupported)?fragment:null),index+1); }}>
        <option value="" disabled>{tr('插入已保存步骤')}</option>
        {fragments.map(script => <option value={script.id} key={script.id}>{script.name} · {script.steps.length}</option>)}
      </ChoiceMenu>}
      {active && <button type="button" className={action+' ml-auto'} onClick={() => {
        remember({ before: active.after, after: active.before, redo: !active.redo }); update(active.before);
      }}>{active.redo ? <Redo2 size={14}/> : <Undo2 size={14}/>}{active.redo ? tr('重做') : tr('撤销')}</button>}
    </div>
    {current && <TaskCenterFlowRules {...{draft,index,apply,input,action,summary}}/>}
    {current && <details>
      <summary className={'cursor-pointer '+theme.textMuted}>{tr('重复步骤与文本变量')}</summary>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {tr('从第 {0} 步到', {0:index+1})}
        <ChoiceMenu className={input} aria-label={tr('结束步骤')} value={last} onChange={event => selectEnd(Number(event.target.value))}>
          {steps.slice(index).map((step,i) => <option value={i+index} key={step.id}>{index+i+1}</option>)}
        </ChoiceMenu>
        <label className="flex items-center gap-2">{tr('总次数')}<input className={input+' w-16'} value={rounds} type="number" min={2} max={21} onChange={event => setRounds(event.target.value)}/></label>
        <button type="button" className={action}
          disabled={!Number.isInteger(Number(rounds)) || rounds < 2 || rounds > 21 || (rounds-1)*(last-index+1)>200}
          onClick={() => apply(insertSteps(steps,last,steps.slice(index,last+1),rounds-1),last+1)}>{tr('展开为独立步骤')}</button>
      </div>
      <p className={'mt-2 '+theme.textMuted}>{tr('每次最多新增 200 步。等待和断言的控件字段可用双花括号标记变量，如 {{标题}}。')}</p>
      {keys.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-2">
        {keys.map(key => <label key={key} className="flex items-center gap-1">{key}
          <input className={input+' w-36'} value={Object.hasOwn(values,key) ? values[key] : ''} onChange={event => setValues({...values,[key]:event.target.value})}/>
        </label>)}
        <button type="button" className={action} disabled={keys.some(key => !Object.hasOwn(values,key) || !values[key].trim())}
          onClick={() => apply(bindParameters(steps,values))}>{tr('替换变量')}</button>
      </div>}
    </details>}
  </div>;
}
