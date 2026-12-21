import { tr,useLocale } from '../shared/i18n';
import { changeFlow, flowSupported, parallelPair, repeatable } from '../shared/taskVisualFlow.js';
import ChoiceMenu from './ChoiceMenu.jsx';

import { tests, untils, errors } from '../shared/taskFlowSummary.js';

export default function TaskCenterFlowRules({draft,index,apply,input,action,summary}) {
  useLocale();
  const {steps}=draft;
  const step=steps[index];
  const flow=step.flow||{},condition=flow.when;
  const change=patch=>apply(changeFlow(steps,index,patch));
  const origin=condition&&steps.findIndex(item=>item.id===condition.id);
  const upstream=steps[origin];
  const eligible=draft.mode!=='stress'&&steps.every(flowSupported);
  const options=table=>Object.entries(table).map(([key,label])=><option key={key} value={key}>{label}</option>);
  const dependent=condition&&['failed','notContains'].includes(condition.test);
  const stops=upstream?.critical||upstream?.flow?.onError==='stop'||
    (!draft.continueOnError&&!upstream?.continueOnError&&!upstream?.flow?.onError);
  if(!eligible)return <div className="flex flex-wrap items-center gap-2">
    <span>{tr('分支和并行仅支持普通设备回放，不含命令、安装或外部脚本。')}</span>
    {step.flow&&<button type="button" className={action} onClick={()=>change(Object.fromEntries(Object.keys(flow).map(key=>[key,undefined])))}>
      {tr('清除本步规则')}</button>}
  </div>;
  return <details className="rounded-lg bg-current/5 px-3 py-2">
    <summary className="cursor-pointer font-medium">{tr('分支、循环和并行')} · {index+1}</summary>
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {(index>0||condition)&&<>
        <ChoiceMenu className={input+' max-w-64'} aria-label={tr('条件来源')} value={condition?.id||''}
          onChange={event=>change({when:event.target.value?{id:event.target.value,test:condition?.test||'success',
            ...(condition?.value!==undefined&&{value:condition.value})}:undefined})}>
          <option value="">{tr('无条件执行')}</option>
          {steps.slice(0,index).map((item,i)=><option key={item.id} value={item.id} disabled={i===index-1&&!!item.flow?.parallel}>
            {i+1} · {summary(item).title}</option>)}
        </ChoiceMenu>
        {condition&&<ChoiceMenu className={input} aria-label={tr('执行条件')} value={condition.test}
          onChange={event=>{
            const test=event.target.value;
            change({when:{id:condition.id,test,...(test==='elapsed'?{value:1000}:test.toLowerCase().includes('contains')?{value:''}:{})}});
          }}>{options(tests())}</ChoiceMenu>}
        {condition?.value!==undefined&&<input aria-label={tr('对照值')} className={input+' w-32'}
          value={condition.value} type={condition.test==='elapsed'?'number':'text'} maxLength={200}
          onChange={event=>change({when:{...condition,value:condition.test==='elapsed'?Number(event.target.value):event.target.value}})}/>}
      </>}
      <ChoiceMenu className={input} aria-label={tr('失败策略')} value={flow.onError||'inherit'}
        onChange={event=>change({onError:event.target.value==='inherit'?undefined:event.target.value})}>{options(errors())}</ChoiceMenu>
      {repeatable.has(step.type)&&<>
        <label className="flex items-center gap-2">{tr('次数')}
          <input type="number" className={input+' w-16'} min={1} max={20} value={flow.repeat??1}
            onChange={event=>{
              const n=Number(event.target.value);
              change(n===1?{repeat:undefined,until:undefined}:{repeat:n});
            }}/>
        </label>
        {flow.repeat>1&&<ChoiceMenu className={input} value={flow.until||'count'} aria-label={tr('循环结束条件')}
          onChange={event=>change({until:event.target.value})}>{options(untils())}</ChoiceMenu>}
      </>}
      {(parallelPair(steps,index)||flow.parallel)&&<label className="flex items-center gap-1">
        <input type="checkbox" checked={!!flow.parallel} onChange={event=>change({parallel:event.target.checked||undefined})}/>
        {tr('与下一步并行')}
      </label>}
      {step.flow&&<button type="button" className={action} onClick={()=>change(Object.fromEntries(Object.keys(flow).map(key=>[key,undefined])))}>
        {tr('清除本步规则')}</button>}
    </div>
    {condition&&(origin<0||origin>=index)&&<p className="mt-2 text-amber-600">{tr('条件来源已移动或删除，请重新选择。')}</p>}
    {dependent&&upstream&&stops&&<p className="mt-2 text-amber-600">{tr('来源失败时会终止，请核对其失败策略。')}</p>}
    <p className="mt-2 opacity-75">{tr('检查最多重复 20 次，等待和断言文本中的 {{index}} 表示当前次数。并行仅适用于相邻的等待、日志与性能采样。')}</p>
  </details>;
}
