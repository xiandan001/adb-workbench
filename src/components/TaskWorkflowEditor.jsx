import { Activity, createElement, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, ArrowDown, Blocks, Cable, CheckCircle2, CircleAlert, Copy, Download,
  Layers, PanelLeft, PanelRight, Pencil, Play, Plus, Redo2, Save, Settings2, Smartphone,
  Trash2, Undo2, Workflow, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import { protocolTargetLabel } from '../shared/taskQuickRun.js';
import useTaskSequence from '../shared/useTaskSequence.js';
import { groupSteps, loopHas, loopPathFor, moveIntoLoop, updateLoop } from '../shared/taskLoopEditing.js';
import { buildTaskClip, pasteTaskClip } from '../shared/taskWorkflowClipboard.js';
import TaskLoopEditor from './TaskLoopEditor.jsx';
import TaskStepLibrary from './TaskStepLibrary.jsx';
import TaskCenterFlow from './TaskCenterFlow.jsx';
import TaskWorkflowCanvas from './TaskWorkflowCanvas.jsx';
import './TaskWorkflowEditor.css';

function Tool({icon: Icon, label, onClick, disabled, ...props}) {
  return <button type="button" className="wb-icon-btn wb-ghost wb-compact" title={label}
    aria-label={label} disabled={disabled} onClick={onClick} {...props}>{createElement(Icon,{size:15})}</button>;
}

function stepIndex(key) {
  return Number(/^(?:edit-)?step-(\d+)(?:-|$)/.exec(key)?.[1] ?? -1);
}

function requestedView(steps, request, advanced) {
  const key = request?.key;
  const current = steps[stepIndex(key)] || steps[0];
  const tab = key==='stress' || (!request && advanced) ? 'settings'
    : key==='targets' || !current ? 'targets' : 'step';
  return {request, tab, failure:request?.failure, id:current?.id, reveal:Boolean(key && key!=='steps'),
    focus:current ? {id:current.id} : null};
}

export default function TaskWorkflowEditor({draft, theme, scripts, types, summary, createStep, renderStep,
  readiness, request, loopProgress, advanced, onAdvanced, targets, targetLabel, targetCount, settings, onPatch, notify,
  onBack, onSave, onRun, onRecord, onExport, onDelete, saving, starting, dirty}) {
  useLocale();
  const root=useRef(null), inspector=useRef(null);
  const selectionRef=useRef(null), clipboard=useRef(null);
  const isDark=isDarkTheme(theme), {steps}=draft;
  const disabled=Boolean(saving || starting);
  const [navigation, navigate]=useState(()=>requestedView(steps,request,advanced));
  const view = navigation.request===request ? navigation : requestedView(steps,request,advanced);
  const [compact, setCompact]=useState(false);
  const [collapsed, collapse]=useState(false);
  const [inserting, insert]=useState(null);
  const [dragging, drag]=useState(false);
  const current = steps.find(step=>step.id===view.id) || steps[0];
  const index = steps.indexOf(current);
  const group=loopPathFor(steps,view.loopId)?.at(-1);
  const issue=readiness.issue;
  const issueId=steps[stepIndex(issue?.key)]?.id;
  const tab=view.tab==='step'&&!current ? 'targets' : view.tab;
  const serialLabel=protocolTargetLabel(draft);
  const serialOnly=!!serialLabel;
  const drawer=compact || collapsed;
  const chooseTab=(tab,id=current?.id,reveal=true,focus=null)=>{
    navigate({request,tab,id,reveal,focus});
    insert(null);
    onAdvanced(tab==='settings');
  };
  const select=id=>chooseTab(id?'step':'targets',id,!!id,id?{id}:null);
  const sequence=useTaskSequence({steps, layoutKey:draft.id, selectedId:current?.id,
    selectedLoopId:group?.id, select, selectLoop, notify, disabled,
    readSelection, restoreSelection,
    update:next=>onPatch({steps:next})});

  if (navigation.request!==request) navigate(view);
  function selectLoop(loopId,items=steps) {
    const first=items.find(step=>loopHas(step,loopId));
    if (!first) return;
    navigate({request,loopId,id:first.id,tab:'step',reveal:true,focus:{loopId}});
    insert(null);
    onAdvanced(false);
  }
  const createLoop=ids=>{
    const id='loop-'+crypto.randomUUID();
    const next=groupSteps(steps,ids,id);
    if (next===steps) {
      notify?.(tr('请连续选择完整步骤，循环最多嵌套 4 层。'));
      return false;
    }
    const at=next.findIndex(step=>loopHas(step,id));
    if(!sequence.apply(next,at))return false;
    selectLoop(id,next);
    return true;
  };
  const dropLoop=(id,loopId,afterId)=>{
    const next=moveIntoLoop(steps,id,loopId,afterId);
    return sequence.apply(next,next.findIndex(step=>step.id===id));
  };
  const add=(type,afterId=inserting ? inserting.afterId : current?.id ?? null,loopId=inserting?.loopId)=>{
    if (!types.some(item=>item.value===type)) return;
    drag(false);
    sequence.add(createStep(type,draft.targetPlatform),afterId,loopId);
  };
  const openLibrary=(afterId,_button,loopId)=>{
    insert({afterId,loopId});
    navigate({...view,reveal:false});
    requestAnimationFrame(()=>root.current?.querySelector('.wf-library input')?.select());
  };
  // Keep commands and device parameters inside this keyed editor, never on the OS clipboard.
  function readSelection() {
    const selection=selectionRef.current?.read();
    if (!selection || selection.ids.length<2) return selection;
    const same=view.focus?.ids?.length===selection.ids.length && selection.ids.every((id,i)=>id===view.focus.ids[i]);
    return {...selection,parent:same ? view.focus.parent : undefined};
  }
  function restoreSelection({ids,loopId,parent},items) {
    if (loopId) return selectLoop(loopId,items);
    if (ids.length<2) return select(ids[0]);
    navigate({request,tab:'step',id:ids[0],reveal:false,focus:{id:ids[0],ids,parent}});
    insert(null);
  }
  function copySelection(selection) {
    const clip=buildTaskClip(steps,selection.ids,selection.loopId);
    clipboard.current=null;
    if (!clip.ok) { notify?.(tr('请选择要复制的步骤或循环。')); return; }
    clipboard.current={clip, platform:draft.targetPlatform, positions:clip.steps.map(row=>sequence.offsets.get(row.id))};
    notify?.(tr('已复制 {0} 个步骤',{0:clip.steps.length}));
  }
  function pasteSelection(selection) {
    const {clip,platform,positions}=clipboard.current;
    if (platform!==draft.targetPlatform) return;
    const {ids,loopId}=selection;
    const afterId=loopId ? steps.findLast(step=>loopHas(step,loopId))?.id : ids.at(-1) ?? steps.at(-1)?.id;
    const parent=loopId ? loopPathFor(steps,loopId)?.at(-2)?.id ?? null :
      selection.parent;
    const result=pasteTaskClip(steps,clip,afterId,parent);
    if (!result.ok) {
      notify?.(result.code==='loop' ? tr('请保持循环步骤连续，保留退出条件来源，并检查次数和嵌套上限。')
        : tr('无法在此处保留原有连线，请检查条件来源和并行关系。'));
      return;
    }
    const offsets=positions.some(Boolean) ? new Map(sequence.offsets) : null;
    positions.forEach((point,i)=>{ if (point) offsets.set(result.ids[i],point); });
    if (!sequence.apply(result.steps,result.index,undefined,offsets)) return;
    const id=result.ids[0];
    navigate({request,tab:'step',id,loopId:result.loopId,reveal:false,
      focus:{id,loopId:result.loopId,ids:result.ids,parent:result.nextParentId}});
  }
  function keyDown(event) {
    if (event.defaultPrevented || event.target.closest('dialog')) return;
    if (event.key==='Escape') {
      if (inserting) insert(null);
      else if (view.reveal) navigate({...view,reveal:false});
      return;
    }
    if (!(event.ctrlKey||event.metaKey) || event.altKey || disabled) return;
    if (event.key.toLowerCase()==='s') { event.preventDefault(); if (steps.length) onSave(); return; }
  }

  // A removed node or a newly disabled toolbar button can leave focus on body.
  const editorShortcut = useEffectEvent(event=>{
    if (disabled || event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
    const key=event.key.toLowerCase();
    if (!['z','y','c','v'].includes(key)) return;
    const el=root.current, target=event.target;
    if (!el || !el.getClientRects().length || el.closest('[hidden],[inert]')) return;
    if (target!==document.body && target!==document.documentElement && !el.contains(target)) return;
    if (target.isContentEditable || target.closest('textarea,select,input:not([type="checkbox"]):not([type="radio"]),[role="textbox"]')) return;
    if (document.querySelector('dialog[open],[aria-modal="true"],.wb-select-menu')) return;
    if (key==='c' || key==='v') {
      if (event.shiftKey || (key==='c' && !window.getSelection()?.isCollapsed) || (key==='v' && !clipboard.current)) return;
      const selected=readSelection();
      if (!selected) return;
      event.preventDefault();
      if (!event.repeat) (key==='c'?copySelection:pasteSelection)(selected);
      return;
    }
    const action=key==='y' || event.shiftKey ? sequence.redo : sequence.undo;
    if (!action) return;
    event.preventDefault();
    action();
  });
  useEffect(()=>{
    const listener=event=>editorShortcut(event);
    document.addEventListener('keydown',listener);
    return ()=>document.removeEventListener('keydown',listener);
  },[]);

  useLayoutEffect(()=>{
    const el=root.current;
    const size=()=>{
      const box=el.getBoundingClientRect();
      if (!box.width) return;
      setCompact(box.width<1000);
      const remaining=window.innerHeight - box.top - 20;
      el.style.setProperty('--wf-height',Math.max(460,remaining)+'px');
    };
    size();
    const observer=new ResizeObserver(size);
    observer.observe(el.parentElement);
    window.addEventListener('resize',size);
    return ()=>{ observer.disconnect(); window.removeEventListener('resize',size); };
  },[]);
  useLayoutEffect(()=>{
    if (!request?.key) return;
    const toFocus = request.key==='steps' ? root.current.querySelector('[data-wf-add],.twc-empty') :
      inspector.current?.querySelector('[data-task-config="'+request.key+'"]') ||
      inspector.current?.querySelector('[data-task-rs232-picker-trigger],.wf-fields input,.wf-fields button');
    toFocus?.focus({preventScroll:true});
    toFocus?.scrollIntoView({block:'nearest'});
  },[request]);
  const TargetIcon=serialOnly?Cable:Smartphone;

  const warning=issue?.name?tr('请填写：{0}', {0:issue.label}):issue?.label;
  const slot = inserting && steps.length ? steps.findIndex(step=>step.id===inserting.afterId)+1 : null;
  const position = slot===null ? '' : (slot||tr('开始'))+' → '+(slot===steps.length ? tr('结束') : slot+1);

  return <section ref={root} className="wf-editor" data-task-workflow="" data-dark={isDark} onKeyDown={keyDown}
    onDragStart={event=>{ if (event.target.closest('[data-step-type]')) drag(true); }}
    onDragEnd={()=>drag(false)}>
    <header className="wf-top wf-line">
      <Tool label={tr('返回任务库')} icon={ArrowLeft} onClick={onBack} disabled={disabled}/>
      <label className="wf-name">
        <input aria-label={tr('任务名称')} placeholder={tr('任务名称')} value={draft.name} disabled={disabled}
          onChange={e=>onPatch({name:e.target.value})}/>
        <Pencil size={13}/>
      </label>
      {dirty && <span className="wf-dirty" title={tr('未保存')} aria-label={tr('未保存')}/>}
      <div className="wf-line wf-actions">
        <Tool icon={Undo2} label={tr('撤销')} title={tr('撤销')+' · Ctrl+Z'} aria-keyshortcuts="Control+Z" disabled={disabled||!sequence.undo} onClick={sequence.undo}/>
        <Tool icon={Redo2} label={tr('重做')} title={tr('重做')+' · Ctrl+Y'} aria-keyshortcuts="Control+Y Control+Shift+Z" disabled={disabled||!sequence.redo} onClick={sequence.redo}/>
        <span className="wf-divider"/>
        <button type="button" className="wb-btn" title={tr('保存')+' · Ctrl+S'}
          onClick={onSave} disabled={disabled||!steps.length}><Save/>{tr('保存')}</button>
        <button type="button" className="wb-btn wb-primary" disabled={disabled||!steps.length} onClick={onRun}>
          {!steps.length||readiness.ready?<Play/>:<Settings2/>}
          {!steps.length||readiness.ready?tr('检查并运行'):tr('定位缺项')}
        </button>
      </div>
    </header>
    <div className="wf-body" data-floating={drawer} data-dragging={dragging}>
      {inserting && <button type="button" className="wf-dismiss-library" aria-label={tr('关闭')} onClick={()=>insert(null)}/>}
      {(!drawer||inserting) && <TaskStepLibrary types={types} onAdd={type=>add(type)}
        position={position} cancelInsert={()=>insert(null)} floating={drawer} disabled={disabled} onClose={()=>{ insert(null); collapse(true); }}/>}
      <div className="wf-middle">
        <div className="wf-bar wf-line">
          {!compact&&collapsed&&<Tool icon={PanelLeft} label={tr('展开步骤库')} onClick={()=>collapse(false)}/>}
          {drawer && steps.length>0 ? <button type="button" className="wb-btn wb-compact wf-add" data-wf-add="" disabled={disabled}
            onClick={()=>openLibrary(current?.id??null)}><Plus/>{tr('添加步骤')}</button>
            : <span className="wf-line wf-caption"><Workflow size={16}/>{tr('流程画布')}</span>}
          <span className="wf-count">{tr('{0} 个步骤',{0:steps.length})}</span>
          <div className="wf-line wf-actions">
            <button type="button" className="wb-btn wb-ghost wb-compact wf-record" disabled={disabled} onClick={onRecord}
              title={tr('录制补充步骤')} aria-label={tr('录制补充步骤')}><Smartphone/><span>{tr('录制补充步骤')}</span></button>
            <Tool icon={PanelRight} label={tr('步骤配置')} className="wf-narrow-tool wb-icon-btn wb-ghost wb-compact"
              onClick={()=>chooseTab(current?'step':'targets')}/>
          </div>
        </div>
        <TaskWorkflowCanvas selectionRef={selectionRef} loopProgress={loopProgress} failure={view.failure}
          selectedLoopId={group?.id} onSelectLoop={selectLoop} onLoopDrop={dropLoop} onCreateLoop={createLoop}
          offsets={sequence.offsets} onLayout={sequence.layout}
          steps={steps} summary={summary} selectedId={current?.id} onSelect={select}
          onConnect={sequence.connect} onInsert={openLibrary} onDropType={add}
          onRemove={sequence.remove} onDuplicate={sequence.duplicate} onMove={sequence.move}
          issueId={issueId} layoutKey={draft.id} isDark={isDark} disabled={disabled} focusRequest={view.focus}/>
      </div>
      {view.reveal && <button type="button" className="wf-dismiss-panel" aria-label={tr('关闭')} onClick={()=>navigate({...view,reveal:false})}/>}
      <aside ref={inspector} className="wf-panel" data-wf-inspector="" data-reveal={view.reveal} inert={disabled}>
        <div className="wf-tabs">
          {[['step',tr('步骤配置'),Blocks],['targets',tr('运行目标'),TargetIcon],['settings',tr('任务设置'),Settings2]].map(([id,label,Icon])=>
            <button type="button" key={id} data-wf-tab={id} aria-pressed={tab===id} title={label}
              disabled={id==='step'&&!current} onClick={()=>chooseTab(id)}>
              {createElement(Icon,{size:14})}<span>{label}</span>
            </button>)}
          <Tool className="wf-narrow-tool wb-icon-btn wb-compact wb-ghost" icon={X} label={tr('关闭')}
            onClick={()=>navigate({...view,reveal:false})}/>
        </div>
        <Activity mode={tab==='targets'?'visible':'hidden'}>
          <div className="wf-panel-body">{targets}</div>
        </Activity>
        {tab!=='targets' && <div className="wf-panel-body" key={tab+':'+(tab==='step'?current?.id:'')}>
          {tab==='step' && group ? <TaskLoopEditor key={group.id} group={group} steps={steps} summary={summary}
            change={config=>sequence.apply(updateLoop(steps,group.id,config),index,'loop:'+group.id)}
            ungroup={()=>sequence.apply(updateLoop(steps,group.id,null),index)}/>
          : tab==='step' && current ? <>
            <div className="wf-line wf-node-title">
              <strong>{tr('步骤 {0}',{0:index+1})}</strong>
              <div className="wf-line wf-actions">
                <Tool icon={ArrowUp} label={tr('上移')} disabled={disabled||!index||(index===1 && steps[0].flow?.parallel)} onClick={()=>sequence.move(current.id,-1)}/>
                <Tool icon={ArrowDown} label={tr('下移')} disabled={disabled||index===steps.length-1||(index===steps.length-2 && current.flow?.parallel)} onClick={()=>sequence.move(current.id,1)}/>
                <Tool icon={Copy} label={tr('复制步骤')} disabled={disabled} onClick={()=>sequence.duplicate(current.id)}/>
                <Tool icon={Trash2} label={tr('删除步骤')} disabled={disabled} onClick={()=>sequence.remove(current.id)}/>
              </div>
            </div>
            {view.failure && <div className="tl-failure" role="status">
              <strong>{[view.failure.outerRound&&tr('压测轮次 ')+view.failure.outerRound,
                ...view.failure.path.map(part=>tr('第 {0} 轮',{0:part.round})),
                tr('第 {0} 次尝试',{0:view.failure.attempt||1})].filter(Boolean).join(' › ')}</strong>
              <p>{view.failure.error}</p>
            </div>}
            {renderStep(current,index,patch=>sequence.change(current.id,patch),recorded=>sequence.recordGesture(current.id,recorded))}
            <details className="wf-rules" open={current.flow?true:undefined}>
              <summary><Workflow size={15}/>{tr('流程规则与复用')}</summary>
              <TaskCenterFlow {...{draft,scripts,theme,summary,index}} update={sequence.apply}/>
            </details>
          </> : <>
            {settings}
            {(onDelete || onExport) && <div className="wf-line wf-manage">
              {onExport && <button type="button" className="wb-btn" onClick={onExport}><Download/>{tr('导出')}</button>}
              {onDelete && <button type="button" className="wb-btn wb-danger" onClick={onDelete}><Trash2/>{tr('删除脚本')}</button>}
            </div>}
          </>}
        </div>}
      </aside>
    </div>
    <footer className="wf-line wf-status">
      <button type="button" onClick={()=>chooseTab('targets')} className="wf-line" title={tr('运行目标')}>
        <TargetIcon size={15}/><span>{serialOnly ? serialLabel : targetLabel}</span>
      </button>
      <button type="button" className="wf-line" onClick={()=>chooseTab('settings')} title={tr('任务设置')}>
        <Settings2 size={15}/>{draft.mode==='stress'?tr('自动化压测'):tr('普通回放')}
      </button>
      <span className="wf-status-info wf-line" data-warn={!!warning}>
        {warning?<CircleAlert size={14}/>:<CheckCircle2 size={14}/>}
        <span title={warning}>{warning|| (serialOnly?tr('运行前将核对协议连接与对端。'):tr('已选择 {0} 台设备，默认串行运行。',{0:targetCount}))}</span>
      </span>
    </footer>
  </section>;
}
