import { useMemo, useState } from 'react';
import { Copy, Repeat2 } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import {
  afterParallelGroup, bindParameters, compatibleFragment, flowSupported, insertSteps, parameterKeys
} from '../shared/taskVisualFlow';
import ChoiceMenu from './ChoiceMenu.jsx';
import TaskCenterFlowRules from './TaskCenterFlowRules.jsx';

export default function TaskCenterFlow({ draft, scripts, theme, summary, index, update }) {
  useLocale();
  const [showRepeat, setShowRepeat] = useState(false);
  const { steps } = draft;
  const step = steps[index];
  if (!step) return null;
  const eligible = draft.mode !== 'stress' && steps.every(flowSupported);
  const apply = (next, position = index) => { if (next !== steps) update(next, position); };
  const fragments = scripts.filter(script => compatibleFragment(draft, script) && script.steps.length <= 200);
  const insertAfter = afterParallelGroup(steps, index);
  return <div className="grid min-w-0 gap-3 text-xs">
    <TaskCenterFlowRules {...{draft, index, apply, summary, eligible}}/>
    {draft.mode !== 'stress' && !eligible && !draft.continueOnError && !step.flow?.onError && (
      <label className="flex items-center gap-2">
        <input type="checkbox" className="accent-emerald-500" checked={Boolean(step.continueOnError)}
          onChange={event => apply(steps.map((item,i) => i === index ? { ...item, continueOnError: event.target.checked } : item))}/>
        {tr('此步失败仍继续')}
      </label>
    )}
    {fragments.length > 0 && <ChoiceMenu value="" aria-label={tr('插入已保存步骤')} onChange={event => {
      const fragment = fragments.find(item => item.id === event.target.value);
      if (fragment) apply(insertSteps(steps, insertAfter, fragment.steps, 1, eligible ? fragment : null), insertAfter + 1);
    }}>
      <option value="" disabled>{tr('插入已保存步骤')}</option>
      {fragments.map(script => <option value={script.id} key={script.id}>{script.name} · {script.steps.length}</option>)}
    </ChoiceMenu>}
    <details className="min-w-0" onToggle={event => setShowRepeat(event.currentTarget.open)}>
      <summary className="cursor-pointer py-1 font-medium">
        <Repeat2 size={14} aria-hidden="true" className="mx-1 inline-block"/>{tr('重复步骤与文本变量')}
      </summary>
      {showRepeat && <RepeatRange key={step.id} {...{steps, index, apply, theme, summary}}/>}
    </details>
  </div>;
}

function RepeatRange({ steps, index, apply, theme, summary }) {
  const [endId, selectEnd] = useState('');
  const [rounds, setRounds] = useState(2);
  const [values, setValues] = useState({});
  const keys = useMemo(() => parameterKeys(steps), [steps]);
  // Include complete parallel pairs at either end of the selected range.
  const first = steps[index - 1]?.flow?.parallel ? index - 1 : index;
  const last = afterParallelGroup(steps, Math.max(index, steps.findIndex(step => step.id === endId)));
  const copies = Number(rounds) - 1;
  const count = copies * (last - first + 1);
  const canCopy = Number.isInteger(copies) && copies >= 1 && copies <= 20 && count <= 200;
  return <div className="mt-2 grid min-w-0 gap-2">
    <div className="grid grid-cols-[minmax(0,1fr)_5rem] items-end gap-2">
      <div className="grid min-w-0 gap-1">
        <span>{tr('从第 {0} 步到', {0:first+1})}</span>
        <ChoiceMenu aria-label={tr('结束步骤')} value={steps[last].id} onChange={event => selectEnd(event.target.value)}>
          {steps.slice(index).map((step,i) => !step.flow?.parallel && <option value={step.id} key={step.id}>
            {index+i+1} · {summary(step).title}
          </option>)}
        </ChoiceMenu>
      </div>
      <label className="grid gap-1">{tr('总次数')}
        <input className="wb-field wb-compact w-full" value={rounds} type="number" min={2} max={21}
          aria-invalid={!canCopy} onChange={event => setRounds(event.target.value)}/>
      </label>
    </div>
    <button type="button" className="wb-btn wb-compact" disabled={!canCopy}
      onClick={() => apply(insertSteps(steps, last, steps.slice(first,last+1), copies), last+1)}>
      <Copy aria-hidden="true"/>{tr('展开为独立步骤')}{canCopy && ' · +' + count}
    </button>
    <p className={'leading-5 '+theme.textMuted}>{tr('每次最多新增 200 步。等待和断言的控件字段可用双花括号标记变量，如 {{标题}}。')}</p>
    {keys.map(key => <label key={key} className="grid min-w-0 gap-1 break-all">{key}
      <input className="wb-field wb-compact w-full" value={Object.hasOwn(values,key) ? values[key] : ''}
        onChange={event => setValues({...values,[key]:event.target.value})}/>
    </label>)}
    {keys.length > 0 && <button type="button" className="wb-btn wb-compact"
      disabled={keys.some(key => !Object.hasOwn(values,key) || !values[key].trim())}
      onClick={() => apply(bindParameters(steps,values))}>{tr('替换变量')}</button>}
  </div>;
}
