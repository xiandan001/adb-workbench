import { useMemo } from 'react';
import { X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { eligibleScenario, insertScenario } from '../shared/logRetest.js';
import SelectMenu from './SelectMenu';

export default function LogRetestBar({draft,scripts,isDark,disabled,close,update}){
  useLocale();
  const choices=useMemo(()=>scripts.filter(s=>eligibleScenario(draft,s)),[scripts,draft]);
  return <div className="wb-actions wb-compact text-xs">
    <strong>{tr('日志复测')}</strong>
    <span className="flex-1 min-w-44">{tr('仅创建草稿。每轮检查崩溃、ANR 和性能；运行前请核对目标与操作。')}</span>
    {choices.length>0&&<SelectMenu className="w-56 max-w-full" disabled={disabled}
      placeholder={tr('复用录制或协议步骤')} ariaLabel={tr('复用录制或协议步骤')} value="" isDark={isDark}
      options={choices.map(row=>({value:row.id,label:row.name+' · '+row.steps.length}))}
      onChange={id=>{
        const script=choices.find(item=>item.id===id);
        if(script)update({steps:insertScenario(draft,script)});
      }}/>}
    <label className="inline-flex items-center gap-2">{tr('循环次数')}
      <input type="number" className="wb-field w-24" min={1} max={10000} step={1} disabled={disabled}
        value={draft.loop.count} onChange={event=>{
          const count=event.target.valueAsNumber;
          if(Number.isInteger(count)&&count>=1&&count<=10000)update({loop:{...draft.loop,count}});
        }}/>
    </label>
    <button type="button" className="wb-icon-btn wb-ghost" aria-label={tr('收起')} onClick={close}><X size={14}/></button>
  </div>;
}
