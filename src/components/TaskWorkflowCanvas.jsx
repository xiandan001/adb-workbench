import { createElement, memo, useCallback, useEffect, useEffectEvent, useId, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, Flag, GitBranch, GitFork, GripVertical, Maximize,
  Minus, Play, Plus, Rows3, Square, X,
} from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { flowSummary, tests } from '../shared/taskFlowSummary.js';
import { footer, frameView, joinPoint, limitView, selectedByBox, contiguousSelection, loopSlot, revealNode, scrollView, taskLayout, zoomView } from '../shared/taskCanvasLayout.js';
import { LoopFrame, LoopMenu, LoopTools } from './TaskCanvasLoops.jsx';
import './TaskWorkflowCanvas.css';

const mime = 'application/x-task-step-type';
const tone = {
  delay:'amber', waitText:'amber', waitLog:'amber',
  tap:'blue', longPress:'blue', swipe:'blue', input:'blue', keyevent:'blue', launchApp:'blue',
  screenshot:'violet', imageCompare:'violet', inspection:'violet', perfSnapshot:'violet',
};

const moveTo = (x,y) => ({transform:'translate('+x+'px,'+y+'px)'});
const box = node => ({ ...moveTo(node.x - node.w / 2, node.y), width:node.w, height:node.h });
const worldAt = (view, x, y) => ({ x:(x-view.x)/view.scale, y:(y-view.y)/view.scale });
const outPoint = node => ({ x:node.x, y:node.y+node.h });
const curve = (from,to) => {
  const dy = Math.max(10, Math.abs(to.y - from.y)*.55);
  return 'M'+from.x+','+from.y+' C'+from.x+','+(from.y+dy)+' '+to.x+','+(to.y-dy)+' '+to.x+','+to.y;
};

function edgePath(from, to, join) {
  const incoming = from.map(n => {
    const p = outPoint(n);
    if (!join.reverse) return curve(p,join);
    const y = p.y + 23;
    return 'M'+p.x+' '+p.y+' Q'+p.x+' '+y+' '+(p.x+20)+' '+y+' H'+(join.x-12)+' Q'+join.x+' '+y+' '+join.x+' '+(y-12)+' V'+join.y;
  }).join(' ');
  const outgoing = to.map(n => {
    const y = n.y-24;
    if (!join.reverse) return curve(join,{ x:n.x, y:n.y-6 });
    return 'M'+join.x+' '+join.y+' V'+(y+12)+' Q'+join.x+' '+y+' '+(join.x-12)+' '+y+' H'+(n.x+20)+' Q'+n.x+' '+y+' '+n.x+' '+(n.y-6);
  }).join(' ');
  return incoming+' '+outgoing;
}

function ConnectPoint({node, out, disabled, source, onWire}) {
  const isOrigin = out && source === node.id;
  const label = out ? tr('从此处连线') : tr('连接到此步骤');
  return <button type="button" data-workflow-out={out ? node.id ?? '' : undefined}
    data-workflow-in={out ? undefined : node.id}
    className={'twc-port '+(out?'twc-out':'twc-in')} title={label}
    aria-label={label+' · '+(node.id == null ? tr('开始') : String(node.index+1))}
    aria-pressed={out?isOrigin:undefined}
    disabled={disabled || !out && (source === undefined || source === node.id)}
    onClick={()=>onWire(node.id,out)} />;
}

const StepContent = memo(function StepContent({step, steps, summary, issue, parallel}) {
  useLocale();
  const item = summary(step);
  const when = step.flow?.when;
  const from = when ? steps.findIndex(s=>s.id===when.id) : -1;
  const flow = step.flow && flowSummary(step,steps);
  const detail = item.detail === item.title ? '' : item.detail;
  return <>
    <span className="twc-icon" data-tone={tone[step.type]}>{createElement(item.icon,{size:18})}</span>
    <span className="twc-copy">
      <strong title={item.title}>{item.title}</strong>
      <span className="twc-caption" title={[detail,flow].filter(Boolean).join(' · ')}>
        {issue && <span className="twc-issue"><AlertCircle size={12}/>{tr('待配置')}</span>}
        {parallel && <span><GitFork size={12}/>{tr('并行')}</span>}
        {when && <span className="twc-condition"><GitBranch size={12}/>{from<0?'?':from+1} · {tests()[when.test]}</span>}
        {step.critical && <span><Flag size={12}/>{tr('验收点')}</span>}
        {step.flow?.repeat>1 && <span>× {step.flow.repeat}</span>}
        <small>{detail || (!when && !parallel && flow)}</small>
      </span>
    </span>
    <GripVertical size={15} className="twc-grip" aria-hidden="true"/>
  </>;
});

function CanvasTools({scale, zoom, fit, arrange, disabled}) {
  return <div className="twc-tools">
    <button type="button" data-workflow-tool="zoom-out" title={tr('缩小')} aria-label={tr('缩小')}
      disabled={scale<=.2} onClick={()=>zoom(scale-.1)}><Minus size={15}/></button>
    <button type="button" data-workflow-tool="reset" title={tr('重置缩放')}
      onClick={()=>zoom(1)}>{Math.round(scale*100)}%</button>
    <button type="button" data-workflow-tool="zoom-in" title={tr('放大')} aria-label={tr('放大')}
      disabled={scale>=1.75} onClick={()=>zoom(scale+.1)}><Plus size={15}/></button>
    <span/>
    <button type="button" data-workflow-tool="fit" aria-label={tr('适应画布')} title={tr('适应画布')}
      onClick={fit}><Maximize size={15}/></button>
    <button type="button" data-workflow-tool="arrange" title={tr('自动排列')} aria-label={tr('自动排列')}
      disabled={disabled} onClick={arrange}><Rows3 size={15}/><b>{tr('自动排列')}</b></button>
  </div>;
}

export default function TaskWorkflowCanvas(props) {
  return <WorkflowScene key={props.layoutKey} {...props}/>;
}

function WorkflowScene({steps, summary, selectedId, issueId, offsets, onLayout, disabled, isDark, focusRequest,
  onSelect, onConnect, onInsert, onDropType, onRemove, onDuplicate, onMove,
  selectionRef, selectedLoopId, onSelectLoop, onLoopDrop, onCreateLoop, loopProgress, failure}) {
  useLocale();
  const ref = useRef(null), gesture = useRef(null), moved = useRef(false), frame = useRef(null);
  const [size,setSize] = useState({ w:0, h:0 });
  const [camera,setCamera] = useState(null);
  const [drag,setDrag] = useState(null);
  const [wire,setWire] = useState(undefined);
  const [hover,setHover] = useState(undefined);
  const marker = useId().replace(/[^\w-]/g,'');
  const model = useMemo(()=>taskLayout(steps,offsets),[steps,offsets]);
  const view = camera || frameView(size,model.bounds,false);
  const source = disabled || !model.byId.has(wire) ? undefined : wire;
  const connecting = source !== undefined;

  const [multiple, setMultiple]=useState(null);
  const [menu,setMenu]=useState(null);
  const [pan,setPan]=useState(false);
  const [dropGroup,setDropGroup]=useState(null);
  const toolsEnabled=typeof onCreateLoop==='function';
  const markIds=drag?.kind==='box' ? drag.ids : multiple;
  const pickedIds=useMemo(()=>{
    if (!markIds) return !selectedLoopId && model.byId.has(selectedId) && selectedId!=null ? [selectedId] : [];
    const ids=new Set(markIds);
    return model.nodes.filter(n=>ids.has(n.id)&&n.index!==undefined).map(n=>n.id);
  },[markIds,selectedId,selectedLoopId,model]);
  useImperativeHandle(selectionRef,()=>({
    read:()=>gesture.current||connecting||menu?null:{ids:pickedIds,loopId:markIds?null:selectedLoopId}
  }),[pickedIds,selectedLoopId,markIds,connecting,menu]);
  const picked=new Set(pickedIds);
  const valid=contiguousSelection(model,pickedIds);
  const anchor=useRef(null);
  const closeMenu=useCallback(()=>setMenu(null),[]);
  function deselect() {
    setMenu(null);
    setMultiple(null);
    anchor.current=null;
  }
  function choose(id,event) {
    if (connecting) return link(source,id);
    if (toolsEnabled && event?.shiftKey) {
      const origin=model.byId.get(anchor.current || selectedId)?.index;
      const finish=model.byId.get(id).index;
      const first=origin??finish;
      setMultiple(steps.slice(Math.min(first,finish),Math.max(first,finish)+1).map(step=>step.id));
    } else if(toolsEnabled && (event?.ctrlKey || event?.metaKey)) {
      setMultiple(picked.has(id)?pickedIds.filter(item=>item!==id):pickedIds.concat(id));
      anchor.current=id;
    } else {
      deselect();
      onSelect(id);
    }
  }
  function create() {
    if (disabled || !toolsEnabled || !valid || !pickedIds.length) return;
    onCreateLoop(pickedIds);
    deselect();
    cancel();
  }
  function context(event) {
    if(disabled || !toolsEnabled || connecting) return;
    const button=event.target.closest('button');
    const id=event.target.closest('[data-workflow-node]')?.dataset.workflowNode;
    if ((!id && (button || !pickedIds.length)) || menu && event.target.closest('.twc-context')) return;
    event.preventDefault();
    event.stopPropagation();
    if (id && !picked.has(id)) {
      setMultiple([id]);
      anchor.current=id;
    }
    const area=ref.current.getBoundingClientRect();
    const origin=button?.getBoundingClientRect();
    const x=event.clientX || origin?.left || area.left, y=event.clientY || origin?.bottom || area.top;
    setMenu({x:Math.max(6,Math.min(area.width-191,x-area.left)),
      y:Math.max(6,Math.min(area.height-95-footer,y-area.top))});
  }

  function reveal(id,loopId) {
    const loop = loopId && model.loops.find(group=>group.id===loopId);
    const node = loop ? {...loop,h:100} : model.byId.get(id);
    if (node && size.w && size.h) setCamera(revealNode(view,size,node));
  }
  const focus = useEffectEvent((id,loopId)=>{
    deselect();
    if (focusRequest?.ids?.length>1 && !loopId) setMultiple(focusRequest.ids);
    reveal(id,loopId);
  });
  useEffect(()=>{
    if (focusRequest?.id != null || focusRequest?.loopId) {
      focus(focusRequest.id,focusRequest.loopId);
    }
  },[focusRequest, size.w, size.h]);

  const wheel = useEffectEvent(event=>{
    if (gesture.current) return;
    setMenu(null);
    const bounds = ref.current.getBoundingClientRect();
    event.preventDefault();
    if (event.ctrlKey||event.metaKey) {
      const anchor={x:event.clientX-bounds.left,y:event.clientY-bounds.top};
      setCamera(zoomView(view,anchor,view.scale*Math.exp(-event.deltaY*.002)));
    } else {
      const delta = event.deltaMode === 1 ? 16 : 1;
      const dx = event.shiftKey ? event.deltaY || event.deltaX : event.deltaX;
      const dy = event.shiftKey ? 0 : event.deltaY;
      setCamera(current=>scrollView(current||view,size,model.bounds,dx*delta,dy*delta));
    }
  });
  useEffect(()=>{
    const el=ref.current;
    const observer=new ResizeObserver(([entry])=>{
      const {width:w,height:h}=entry.contentRect;
      if (w>0&&h>0) setSize({w,h});
    });
    observer.observe(el);
    const listener=e=>wheel(e);
    el.addEventListener('wheel',listener,{passive:false});
    return ()=>{
      observer.disconnect();
      el.removeEventListener('wheel',listener);
      cancelAnimationFrame(frame.current);
    };
  },[]);

  function cancel() {
    gesture.current=null;
    cancelAnimationFrame(frame.current);
    frame.current=null;
    setDrag(null);
    setWire(undefined);
  }
  function link(from,to) {
    if (!disabled && from!==to && model.byId.has(from) && model.byId.has(to)) onConnect(from,to);
    cancel();
  }
  function port(id,out) {
    deselect();
    if (out) setWire(id===source?undefined:id);
    else if (connecting) link(source,id);
  }
  function start(event) {
    if (event.button>1 || gesture.current) return;
    moved.current=false;
    if (!event.target.closest('.twc-viewport')) return;
    const button = event.target.closest('button');
    const output = button?.dataset.workflowOut;
    const id = button?.dataset.workflowSelect;
    if (event.button===0 && button && (disabled || output===undefined && (!id || connecting))) return;
    const kind=event.button===1 ? 'pan' : button ? id ? 'node' : 'wire'
      : toolsEnabled && !pan && !connecting && !disabled ? 'box' : 'pan';
    if (!button) ref.current.focus({preventScroll:true});
    const target=button||ref.current;
    target.setPointerCapture(event.pointerId);
    gesture.current={kind,id:id||output||null,pointer:event.pointerId,
      x:event.clientX,y:event.clientY,view,rect:ref.current.getBoundingClientRect()};
  }
  function preview(g, event) {
    const dx=event.clientX-g.x, dy=event.clientY-g.y;
    if (g.kind==='pan') {
      setCamera(limitView({...g.view,x:g.view.x+dx,y:g.view.y+dy},size,model.bounds));
      return null;
    }
    const point=worldAt(g.view,event.clientX-g.rect.left,event.clientY-g.rect.top);
    if (g.kind==='box') {
      const start=worldAt(g.view,g.x-g.rect.left,g.y-g.rect.top);
      const rect={x:Math.min(start.x,point.x),y:Math.min(start.y,point.y),
        w:Math.abs(point.x-start.x),h:Math.abs(point.y-start.y)};
      return {kind:'box',rect,ids:selectedByBox(model,rect)};
    }
    const node=model.byId.get(g.id);
    if (!node || disabled) return null;
    if (g.kind==='wire') {
      const target=document.elementFromPoint(event.clientX,event.clientY)?.closest('[data-workflow-node]');
      return {kind:g.kind,id:g.id,target:target && ref.current.contains(target)?target.dataset.workflowNode:null,
        ...worldAt(view,event.clientX-g.rect.left,event.clientY-g.rect.top)};
    }
    const leaving=!!node.loops.length && event.clientY>=g.rect.bottom-footer;
    const target=onLoopDrop && model.loops.length ? loopSlot(model,point,g.id,leaving) : null;
    return {kind:g.kind,id:g.id,target,leaving,
      x:Math.round(node.x+dx/view.scale),y:Math.round(node.y+dy/view.scale)};
  }
  function move(event) {
    const g=gesture.current;
    if (!g || event.pointerId!==g.pointer) return;
    if (!moved.current && Math.hypot(event.clientX-g.x,event.clientY-g.y)<4) return;
    moved.current=true;
    g.event=event;
    if (frame.current!==null) return;
    frame.current=requestAnimationFrame(()=>{
      frame.current=null;
      if (g.kind==='wire') setWire(g.id);
      setDrag(preview(g,g.event));
    });
  }
  function finish(event) {
    const g=gesture.current;
    if (!g || event.pointerId!==g.pointer) return;
    gesture.current=null;
    if (!moved.current) {
      if (g.kind==='pan'||g.kind==='box') { deselect(); cancel(); }
      return;
    }
    const last=preview(g,event);
    if (last?.kind==='wire' && last.target) return link(g.id,last.target);
    if (last?.kind==='box') {
      setMultiple(last.ids.length?last.ids:null);
      anchor.current=last.ids[0];
    }
    if (last?.kind==='node') {
      deselect();
      if (last.target) {
        onLoopDrop(g.id,last.target.loopId,last.target.afterId);
        cancel();
        return;
      }
      const node=model.byId.get(g.id);
      const next=new Map([...offsets].filter(([id])=>model.byId.has(id)));
      next.set(g.id,{x:last.x-node.baseX,y:last.y-node.baseY});
      setCamera(view);
      onLayout(next);
      onSelect(g.id);
    }
    cancel();
  }
  function key(event) {
    if (event.key==='Escape') {
      if (gesture.current || connecting || multiple || menu) {
        event.preventDefault();
        event.stopPropagation();
      }
      deselect();
      cancel();
      return;
    }
    if (toolsEnabled && !disabled && (event.ctrlKey||event.metaKey) && ['a','g'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key.toLowerCase()==='g') create();
      else setMultiple(steps.map(step=>step.id));
      return;
    }
    const id=event.target.dataset.workflowSelect;
    const index=model.byId.get(id)?.index;
    if (index===undefined) return;
    const delta=event.key==='ArrowUp'?-1:event.key==='ArrowDown'?1:0;
    if (delta) {
      const next=steps[index+delta];
      if (!next) return;
      if (event.altKey&&!disabled) onMove(id,delta);
      else {
        reveal(next.id);
        if (!connecting) choose(next.id,event);
        requestAnimationFrame(()=>ref.current?.querySelector('[data-workflow-select="'+CSS.escape(next.id)+'"]')?.focus({preventScroll:true}));
      }
    } else if (!disabled && event.key==='Delete') onRemove(id);
    else if (!disabled && (event.ctrlKey||event.metaKey) && event.key.toLowerCase()==='d') onDuplicate(id);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function drop(event,done) {
    if (disabled || !onDropType || !event.dataTransfer.types.includes(mime)) return;
    event.preventDefault(); event.stopPropagation();
    const rect=ref.current.getBoundingClientRect();
    const point=worldAt(view,event.clientX-rect.left,event.clientY-rect.top);
    const {loopId,afterId:after}=loopSlot(model,point);
    if (done) {
      setHover(undefined);
      setDropGroup(null);
      deselect();
      onDropType(event.dataTransfer.getData(mime),after,loopId);
    } else {
      event.dataTransfer.dropEffect='copy';
      setHover(after);
      setDropGroup(loopId);
    }
  }
  const moving=drag?.kind==='node';
  const moveTarget=moving && drag.target;
  const inside=moving&&model.byId.get(drag.id)?.loops.length;
  const frames=model.loops;
  const placed=node=>moving && drag.id===node.id ? {...node,x:drag.x,y:drag.y} : node;
  const visible=(y,h)=>(y+h)*view.scale+view.y>=-160 && y*view.scale+view.y<=size.h+160;
  const edges=[];
  for(let i=1;i<model.lanes.length;i++) {
    const previous=model.lanes[i-1], next=model.lanes[i];
    if (!visible(previous[0].baseY??previous[0].y,next[0].y-previous[0].y+100) &&
      !previous.some(n=>offsets.has(n.id)||drag?.id===n.id) && !next.some(n=>offsets.has(n.id)||drag?.id===n.id)) continue;
    const from=previous.map(placed), to=next.map(placed);
    const join=joinPoint(from,to);
    const y1=Math.min(join.y,...from.map(n=>n.y),...to.map(n=>n.y));
    const y2=Math.max(join.y,...from.map(n=>n.y+n.h),...to.map(n=>n.y+n.h));
    if(visible(y1,y2-y1))edges.push({from,to,join,id:from.at(-1).id});
  }
  const nodePorts={disabled,source,onWire:port};
  const scale=view.scale;
  return <div className="twc" data-dark={isDark} data-connecting={connecting} data-workflow-canvas=""
    data-selecting={toolsEnabled&&!pan&&!disabled&&!connecting} onContextMenu={context}
    ref={ref} tabIndex={-1} aria-label={tr('流程画布')} role="region"
    style={{'--twc-footer':footer+'px'}}
    onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel}
    onClickCapture={e=>{if(e.detail && moved.current){e.stopPropagation();moved.current=false;}}}
    onKeyDown={key} onDragOver={e=>drop(e,false)} onDrop={e=>drop(e,true)}
    onDragLeave={e=>{if (!e.currentTarget.contains(e.relatedTarget)){setHover(undefined);setDropGroup(null);}}}>
    <div className="twc-viewport" style={{backgroundSize:Math.max(10,20*scale)+'px '+Math.max(10,20*scale)+'px',
      backgroundPosition:view.x+'px '+view.y+'px'}}>
    {size.w>0&&<div className="twc-scene" style={{transform:'translate('+view.x+'px,'+view.y+'px) scale('+scale+')'}}>
      {frames.filter(group=>visible(group.y,group.h)).map(group=><LoopFrame key={group.id}
        group={group} selected={selectedLoopId===group.id}
        target={group.id===(moveTarget?.loopId||dropGroup)}
        stepId={steps[group.last]?.id} loopProgress={loopProgress} failure={failure}
        disabled={disabled||connecting} onSelect={id=>{ deselect(); onSelectLoop?.(id); }}
        onInsert={(...args)=>{ deselect(); onInsert(...args); }}/>)}
      <svg className="twc-links" width="1" height="1" aria-hidden="true">
        <defs><marker id={marker} markerWidth="8" markerHeight="8" refX="4" refY="5" orient="auto" markerUnits="userSpaceOnUse">
          <path d="M0 0 L6 4 L0 8Z" fill="currentColor"/>
        </marker></defs>
        {edges.map(({from,to,join,id})=><path key={id??''} className="twc-path"
          data-lit={hover===id||to.some(n=>n.id===selectedId)||from.some(n=>n.id===selectedId)}
          d={edgePath(from,to,join)} markerEnd={'url(#'+marker+')'}/>)}
        {drag?.kind==='wire' && connecting && <path className="twc-draft"
          d={curve(outPoint(model.byId.get(source)),drag)}/>}
      </svg>
      {edges.map(({id,join,to})=><button type="button" key={id??''} className={steps.length?'twc-insert':'twc-insert twc-empty'}
        data-workflow-insert={id??''} data-hover={id===hover||id===moveTarget?.afterId} style={moveTo(join.x,join.y)}
        aria-label={steps.length?tr('插入步骤'):tr('添加步骤')} title={tr('插入步骤')}
        disabled={disabled||connecting} onClick={e=>{ deselect(); onInsert(id,e.currentTarget,to[0].joinParent); }}>
        <Plus size={14}/>{!steps.length&&tr('拖入步骤或点击添加')}
      </button>)}
      <div style={box(model.start)} className="twc-cap twc-start">
        <Play size={13} fill="currentColor"/>{tr('开始')}
        <ConnectPoint {...nodePorts} node={model.start} out disabled={disabled||!steps.length}/>
      </div>
      {model.nodes.map(raw=>{
        if (raw.index===undefined) return null;
        const node=placed(raw), {id,index}=node;
        if(!visible(node.y,node.h)&&id!==drag?.id&&source!==id)return null;
        const step=steps[index];
        return <div className="twc-node" key={id} data-workflow-node={id} style={box(node)}
          data-active={picked.has(id)} data-issue={issueId===id} data-parallel={node.parallel} data-dragging={moving&&id===drag.id}
          data-multi={!!markIds&&picked.has(id)}
          data-failure={failure && (failure.stepId!=null ? failure.stepId===id : failure.stepIndex===index)}
          data-running={loopProgress?.stepId===id} data-target={drag?.target===id&&source!==id}>
          <button type="button" className="twc-select" data-workflow-select={id} aria-pressed={picked.has(id)}
            disabled={disabled} onClick={e=>choose(id,e)}>
            <span className="twc-index">{String(index+1).padStart(2,'0')}</span>
            <StepContent {...{step,steps,summary}} issue={issueId===id} parallel={node.parallel}/>
          </button>
          {moving && drag.id===id && moveTarget && <span className="twc-drop-hint" data-loop-drop={moveTarget.loopId??''}>
            {moveTarget.loopId ? tr('拖入循环')+' · '+moveTarget.number : tr('移出当前循环')}
          </span>}
          <ConnectPoint {...nodePorts} node={node}/>
          <ConnectPoint {...nodePorts} node={node} out/>
        </div>;
      })}
      <div style={box(model.end)} className="twc-cap"><Square size={11} fill="currentColor"/>{tr('结束')}</div>
      {drag?.kind==='box' && <div className="twc-marquee" style={{...moveTo(drag.rect.x,drag.rect.y),width:drag.rect.w,height:drag.rect.h}}/>}
    </div>}
    </div>
    {menu&&<LoopMenu menu={menu} count={picked.size} valid={valid&&!disabled} close={closeMenu} create={create}/>}
    <div className="twc-footer">
      <CanvasTools scale={scale} disabled={disabled}
        zoom={value=>setCamera(zoomView(view,{x:size.w/2,y:(size.h-footer)/2},value))}
        fit={()=>setCamera(frameView(size,model.bounds,true))}
        arrange={()=>{cancel();onLayout(new Map());setCamera(null);}}/>
      {connecting?<button type="button" className="twc-cancel" onClick={cancel}>
        <span>{tr('选择下一步 · Esc 取消')}</span><X size={14}/>
      </button>:steps.length>0&&<>
        <span className="twc-hint">{markIds&&!valid ? tr('请连续选择步骤') :
          toolsEnabled ? tr('框选或 Ctrl 多选，右键创建循环') : tr('拖动节点布局，连接圆点调整顺序')}</span>
        {toolsEnabled && <LoopTools pan={pan} toggle={()=>setPan(!pan)} count={picked.size}
          multiple={!!markIds} clear={deselect} create={create} disabled={disabled||!valid}/>}
      </>}
      {!!inside&&<span className="twc-exit" data-active={drag.leaving}>{tr('拖至此处移出当前循环')}</span>}
    </div>
  </div>;
}
