import { useEffect, useRef } from 'react';
import { CircleAlert, Hand, Plus, Repeat2, Scan, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

function loopRule(loop) {
  if (loop.mode==='condition') return tr('满足条件退出');
  if (loop.mode==='duration') {
    const ms=loop.durationMs;
    return ms%60000===0 ? ms/60000+' min' : ms%1000===0 ? ms/1000+' s' : ms+' ms';
  }
  return '× '+loop.count;
}

export function LoopFrame({group, selected, target, disabled, onSelect, onInsert, stepId, loopProgress, failure}) {
  useLocale();
  const {id, config, depth, number, x, y, w, h}=group;
  const active=loopProgress?.path?.find(part=>part.id===id);
  const failed=failure?.path?.find(part=>part.id===id);
  const position=failed || active;
  const status=position ? position.count
    ? tr('第 {0}/{1} 轮',{0:position.round,1:position.count})
    : tr('第 {0} 轮',{0:position.round}) : loopRule(config);
  const policy=[
    config.retries>0 && tr('失败重试 {0} 次',{0:config.retries}),
    config.onError==='break' && tr('失败跳出'),
  ].filter(Boolean).join(' · ');
  return <div className="twc-loop" data-workflow-loop={id} data-depth={depth} data-active={selected}
    data-drop={target} data-failure={!!failed} data-running={!!active}
    style={{left:x-w/2,top:y,width:w,height:h}}>
    <div className="twc-loop-bar">
      <button type="button" data-loop-select={id} disabled={disabled} aria-pressed={selected}
        className="twc-loop-title" onClick={()=>onSelect(id)}
        title={[tr('循环 {0}',{0:number}),status,policy].filter(Boolean).join(' · ')}>
        {failed?<CircleAlert size={16}/>:<Repeat2 size={16}/>}
        <strong>{tr('循环 {0}',{0:number})}</strong>
        <span className="twc-rule" data-loop-progress={position?id:undefined}>{status}</span>
        {policy && <small>{policy}</small>}
      </button>
      <button type="button" className="twc-loop-add" aria-label={tr('插入步骤')} title={tr('插入步骤')}
        disabled={disabled} data-loop-add={id} onClick={event=>onInsert(stepId,event.currentTarget,id)}>
        <Plus size={16}/>
      </button>
    </div>
  </div>;
}

export function LoopTools({pan, toggle, count, multiple, clear, create, disabled}) {
  useLocale();
  const text = count===0 ? tr('将选中步骤创建为循环') : !disabled ? tr('创建循环') : tr('请连续选择步骤');
  return <div className="twc-loop-tools">
    <button type="button" data-workflow-tool="pan" aria-pressed={pan}
      title={pan?tr('框选'):tr('平移画布')} aria-label={pan?tr('框选'):tr('平移画布')}
      onClick={toggle}>{pan?<Scan size={15}/>:<Hand size={15}/>}</button>
    <button type="button" className="twc-create" data-workflow-tool="loop" onClick={create}
      disabled={disabled||!count} title={text}>
      <Repeat2 size={15}/>{tr('创建循环')}{multiple && <span>{count}</span>}
    </button>
    {multiple && <button type="button" onClick={clear} aria-label={tr('取消选择')} title={tr('取消选择')}><X size={14}/></button>}
  </div>;
}

export function LoopMenu({menu, count, valid, close, create}) {
  useLocale();
  const ref=useRef(null);
  useEffect(()=>{
    const hide=event=>{if (!ref.current?.contains(event.target)) close();};
    const escape=event=>{if(event.key==='Escape') close();};
    document.addEventListener('pointerdown',hide,true);
    document.addEventListener('keydown',escape);
    window.addEventListener('blur',close);
    return ()=>{
      document.removeEventListener('pointerdown',hide,true);
      document.removeEventListener('keydown',escape);
      window.removeEventListener('blur',close);
    };
  },[close]);
  return <div ref={ref} className="twc-context" style={{left:menu.x,top:menu.y}}>
    <small>{valid?tr('已选 {0} 步',{0:count}):tr('请连续选择步骤')}</small>
    <button type="button" data-loop-create="" disabled={!valid} onClick={create} autoFocus>
      <Repeat2 size={15}/>{tr('创建循环')}
    </button>
  </div>;
}
