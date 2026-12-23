import { tr, useLocale } from '../shared/i18n';
import { changeFlow, parallelPair, repeatable } from '../shared/taskVisualFlow.js';
import { tests, untils, errors } from '../shared/taskFlowSummary.js';
import ChoiceMenu from './ChoiceMenu.jsx';

function RuleChoice({ label, value, choices, onChange }) {
  return <div className="grid min-w-0 gap-1">
    <span>{label}</span>
    <ChoiceMenu aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {Object.entries(choices).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </ChoiceMenu>
  </div>;
}

export default function TaskCenterFlowRules({draft, index, apply, summary, eligible}) {
  useLocale();
  const { steps } = draft;
  const step = steps[index];
  const flow = step.flow || {}, condition = flow.when;
  const change = patch => apply(changeFlow(steps, index, patch));
  const clear = step.flow && <button type="button" className="wb-btn wb-compact wb-ghost justify-self-start"
    onClick={() => change(Object.fromEntries(Object.keys(flow).map(key => [key,undefined])))}>
    {tr('清除本步规则')}
  </button>;
  if (!eligible) return <div className="grid gap-1 leading-5 text-[var(--control-muted)]">
    <span>{tr('分支和并行仅支持普通设备回放，不含命令、安装或外部脚本。')}</span>
    {clear}
  </div>;
  const origin = condition ? steps.findIndex(item => item.id === condition.id) : -1;
  const upstream = steps[origin];
  const unreachable = origin < 0 || origin >= index || (origin === index - 1 && upstream?.flow?.parallel);
  const stops = upstream?.critical || upstream?.flow?.onError === 'stop' ||
    (!draft.continueOnError && !upstream?.continueOnError && !upstream?.flow?.onError);
  const elapsed = condition?.test === 'elapsed';
  const warning = 'leading-5 text-[var(--control-danger)]';
  return <div role="group" aria-label={tr('分支、循环和并行')} className="grid min-w-0 gap-3">
    {(index > 0 || condition) && <div className="grid min-w-0 gap-1">
      <span>{tr('条件来源')}</span>
      <ChoiceMenu aria-label={tr('条件来源')} value={condition?.id || ''}
        onChange={event => change({when: event.target.value
          ? {test:'success', ...condition, id:event.target.value} : undefined})}>
        <option value="">{tr('无条件执行')}</option>
        {steps.slice(0,index).map((item,i) => <option key={item.id} value={item.id} disabled={i===index-1 && !!item.flow?.parallel}>
          {i+1} · {summary(item).title}
        </option>)}
      </ChoiceMenu>
      {condition && unreachable && <p role="alert" className={warning}>{tr('条件来源已移动或删除，请重新选择。')}</p>}
    </div>}
    {condition && <>
      <RuleChoice label={tr('执行条件')} value={condition.test} choices={tests()} onChange={test => {
        const when = {id:condition.id, test};
        if (test === 'elapsed') when.value = 1000;
        if (test === 'contains' || test === 'notContains') when.value = '';
        change({when});
      }}/>
      {condition.value !== undefined && <label className="grid min-w-0 gap-1">
        {tr('对照值')}
        <input className="wb-field wb-compact w-full" value={condition.value} type={elapsed ? 'number' : 'text'}
          maxLength={200} min={elapsed ? 1 : undefined} max={elapsed ? 3600000 : undefined}
          onChange={event => change({when:{...condition, value:elapsed ? Number(event.target.value) : event.target.value}})}/>
      </label>}
      {condition.test==='failed' && upstream && stops && <p className={warning}>{tr('来源失败时会终止，请核对其失败策略。')}</p>}
    </>}
    <RuleChoice label={tr('失败策略')} value={flow.onError || 'inherit'} choices={errors()}
      onChange={policy => change({onError:policy === 'inherit' ? undefined : policy})}/>
    {repeatable.has(step.type) && <div className="flex flex-wrap items-end gap-2">
      <label className="grid w-20 gap-1">{tr('次数')}
        <input type="number" className="wb-field wb-compact w-full" min={1} max={20} value={flow.repeat ?? 1}
          onChange={event => {
            const n = Number(event.target.value);
            change(n === 1 ? {repeat:undefined, until:undefined} : {repeat:n});
          }}/>
      </label>
      {flow.repeat>1 && <div className="min-w-0 flex-[1_1_8rem]">
        <RuleChoice label={tr('循环结束条件')} value={flow.until || 'count'} choices={untils()}
          onChange={until => change({until})}/>
      </div>}
    </div>}
    {(parallelPair(steps,index) || flow.parallel) && <label className="flex items-center gap-2">
      <input type="checkbox" className="accent-emerald-500" checked={!!flow.parallel}
        onChange={event => change({parallel:event.target.checked || undefined})}/>
      {tr('与下一步并行')}
    </label>}
    {clear}
    {repeatable.has(step.type) && <p className="leading-5 text-[var(--control-muted)]">{tr('检查最多重复 20 次，等待和断言文本中的 {{index}} 表示当前次数。并行仅适用于相邻的等待、日志与性能采样。')}</p>}
  </div>;
}
