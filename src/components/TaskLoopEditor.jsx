import { useState } from 'react';
import { Repeat2, Ungroup } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { tests } from '../shared/taskFlowSummary.js';
import { loopHas } from '../shared/taskLoopEditing.js';
import { MAX_DURATION, MAX_INTERVAL, MAX_RETRIES, MAX_ROUNDS } from '../../electron/lib/task-loop-model.mjs';
import ChoiceMenu from './ChoiceMenu.jsx';
import './TaskLoopEditor.css';

function Value({field,label,value,onValue,min=0,max,factor=1,text=false}) {
  const [buffer,edit]=useState(null);
  const display=text ? value : value/factor;
  return <label className="tl-field">{label}
    <input data-loop-field={field} className="wb-field" type={text?'text':'number'}
      value={buffer??display} min={text?undefined:min/factor} max={text?undefined:max/factor}
      maxLength={text?200:undefined} step={text?undefined:1/factor}
      onBlur={()=>edit(null)} onChange={event=>{
        const raw=event.target.value;
        edit(raw);
        const n=Math.round(Number(raw)*factor);
        if (text ? raw.trim() : raw && Number.isFinite(n) && n>=min && n<=max) onValue(text ? raw : n);
      }}/>
  </label>;
}

export default function TaskLoopEditor({group, steps, summary, change, ungroup}) {
  useLocale();
  const members=steps.filter(step=>loopHas(step,group.id));
  const start=steps.indexOf(members[0]);
  const condition=group.condition;
  const protocol=members.some(step=>['rs232Query','ipControlQuery'].includes(step.type));
  function setMode(mode) {
    if (mode===group.mode) return;
    const next={...group,mode};
    if (mode==='condition') next.condition={id:members.at(-1).id,test:'success'};
    else delete next.condition;
    change(next);
  }
  const patch = values=>change({...group,...values});
  const field = (key,label,max,min=0,factor=1)=>
    <Value key={key} field={key} label={label} value={group[key]} onValue={value=>patch({[key]:value})}
      max={max} min={min} factor={factor}/>;
  function setTest(test) {
    const next={id:condition.id,test};
    if(test==='elapsed') next.value=1000;
    if(['contains','notContains'].includes(test)) next.value='OK';
    patch({condition:next});
  }
  return <div data-loop-editor={group.id} className="tl-config">
    <header className="wf-line">
      <Repeat2 size={17}/><strong>{tr('循环设置')}</strong>
      <span>{tr('{0} 个步骤',{0:members.length})}</span>
      <button type="button" data-loop-ungroup="" className="wb-btn wb-ghost wb-compact" onClick={ungroup}>
        <Ungroup/>{tr('解除循环')}
      </button>
    </header>
    <div className="tl-modes" role="group" aria-label={tr('循环方式')}>
      {[['count',tr('固定次数')],['duration',tr('固定时长')],['condition',tr('条件退出')]].map(([mode,label])=>
        <button key={mode} type="button" data-loop-mode={mode} aria-pressed={group.mode===mode}
          onClick={()=>setMode(mode)}>{label}</button>)}
    </div>
    {condition&&<>
      <div className="tl-field">{tr('条件来源')}
        <ChoiceMenu aria-label={tr('条件来源')} value={condition.id} onChange={e=>patch({condition:{...condition,id:e.target.value}})}>
          {members.map((step,offset)=><option key={step.id} value={step.id}>{summary(step).title} · {start+offset+1}</option>)}
        </ChoiceMenu>
      </div>
      <ChoiceMenu aria-label={tr('循环结束条件')} value={condition.test} onChange={e=>setTest(e.target.value)}>
        {Object.entries(tests()).map(([key,label])=><option value={key} key={key}>{label}</option>)}
      </ChoiceMenu>
      {condition.value!==undefined&&<Value key={condition.test} field="condition" label={condition.test==='elapsed'?tr('耗时达到（毫秒）'):tr('匹配文本')}
        value={condition.value} onValue={value=>patch({condition:{...condition,value}})}
        min={1} max={MAX_DURATION} text={condition.test!=='elapsed'}/>}
    </>}
    <div className="tl-pair">
      {group.mode==='duration' ? field('durationMs',tr('持续时长（秒）'),MAX_DURATION,1,1000)
        : field('count',condition?tr('最大轮数'):tr('循环次数'),MAX_ROUNDS,1)}
      {field('intervalMs',tr('轮次间隔(ms)'),MAX_INTERVAL)}
    </div>
    {condition && <small>{tr('每轮结束时检查，达到上限仍未命中则标记失败。')}</small>}
    <div className="tl-pair">
      {field('retries',tr('失败重试次数'),MAX_RETRIES)}
      <div className="tl-field">{tr('失败策略')}
        <ChoiceMenu aria-label={tr('失败策略')} value={group.onError} onChange={e=>patch({onError:e.target.value})}>
          <option value="stop">{tr('停止任务')}</option>
          <option value="break">{tr('跳出本层循环')}</option>
          <option value="continue">{tr('继续下一步')}</option>
        </ChoiceMenu>
      </div>
    </div>
    <small>{tr('仅重试本层失败步骤，0 表示不重试。验收点失败会停止。')}</small>
    {protocol&&<small>{tr('RS232 写入和读回循环必须限定次数，不能自动重试。')}</small>}
  </div>;
}
