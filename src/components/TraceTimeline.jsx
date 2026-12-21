import {useState,useRef,useEffect,useMemo} from 'react';
import {Minus,Plus,Maximize2,Search,Pin,MousePointer2,Hand} from 'lucide-react';
import {formatNumber,tr,useLocale} from '../shared/i18n.js';
import {focusWindow,toLanes,viewport,zoomAt} from '../shared/traceViewport.js';

const pos=(time,view)=>(time-view.startMs)/(view.endMs-view.startMs);
const palette=['#168779','#587ad5','#9971cc','#cb793c','#2488ac','#7b9733'];
function Rail({lane,view,selection,pin,pan,move,onFocus}){
  const ref=useRef(null),gesture=useRef(null);
  const [hint,setHint]=useState('');
  useEffect(()=>{
    const c=ref.current;
    const paint=()=>{
      const w=c.clientWidth,r=Math.min(2,window.devicePixelRatio||1);
      c.width=w*r;c.height=34*r;
      const ctx=c.getContext('2d');ctx.scale(r,r);
      ctx.font='11px system-ui';ctx.textBaseline='middle';
      for(const row of lane.items){
        const x=Math.max(0,pos(row.startMs,view)*w),end=Math.min(w,pos(row.endMs,view)*w);
        const width=Math.max(1.5,end-x-1);
        ctx.fillStyle=palette[Math.abs(row.tid??row.id)%palette.length];
        ctx.fillRect(x,4,width,26);
        if(width>48){
          ctx.fillStyle='white';
          ctx.fillText((row.label||'').slice(0,Math.floor(width/7)),x+4,17,width-8);
        }
      }
      if(selection){
        const x=pos(selection.startMs,view)*w;
        ctx.fillStyle='#f4c15142';ctx.strokeStyle='#ebac26';
        const width=Math.max(2,pos(selection.endMs,view)*w-x);
        ctx.fillRect(x,0,width,34);ctx.strokeRect(x,0,width,34);
      }
    };
    const resize=new ResizeObserver(paint);resize.observe(c);paint();
    return ()=>resize.disconnect();
  },[lane,view,selection]);
  const time=x=>view.startMs+(view.endMs-view.startMs)*Math.max(0,Math.min(1,x/ref.current.clientWidth));
  function hit(x){
    const epsilon=(view.endMs-view.startMs)/ref.current.clientWidth*1.5;
    return lane.items.findLast(r=>r.startMs<=time(x)&&r.endMs+epsilon>=time(x));
  }
  return <div className="tp-rail">
    <button onClick={pin} aria-pressed={lane.pinned} title={lane.name}><Pin size={12}/><span>{lane.name}</span></button>
    <canvas ref={ref} title={hint} aria-label={lane.name} style={{cursor:pan?'grab':'crosshair'}}
      onPointerDown={e=>{
        if(e.button!==0)return;
        gesture.current={x:e.nativeEvent.offsetX,pan:pan||e.shiftKey};
        ref.current.setPointerCapture(e.pointerId);
      }} onPointerMove={e=>{
        const x=e.nativeEvent.offsetX;
        if(gesture.current){
          const start=gesture.current.x;
          ref.current.style.setProperty('transform',gesture.current.pan?'translateX('+(x-start)+'px)':'');
          if(!gesture.current.pan)ref.current.nextElementSibling.style.cssText='left:'+Math.max(0,Math.min(x,start))+'px;width:'+Math.abs(x-start)+'px';
        }else{
          const item=hit(x);
          setHint(item?[item.label,item.durationMs.toFixed(3)+' ms','PID '+(item.pid??'—')].join(' · '):'');
        }
      }} onLostPointerCapture={()=>{gesture.current=null;ref.current.style.transform='';ref.current.nextElementSibling.style.cssText='';}}
      onPointerUp={e=>{
        if(!gesture.current)return;
        const {x,pan:drag}=gesture.current,end=e.nativeEvent.offsetX;
        if(Math.abs(x-end)<4){
          const item=hit(end);if(item)onFocus(item);
        }else if(drag)move((x-end)/ref.current.clientWidth);
        else onFocus({startMs:time(Math.min(x,end)),endMs:time(Math.max(x,end))});
      }}/>
    <i aria-hidden="true"/>
  </div>;
}
export default function TraceTimeline({report,range,isDark,selection,onFocus,initialMode='slice'}){
  useLocale();
  const [mode,choose]=useState(initialMode),[view,setView]=useState(()=>focusWindow(range,selection));
  const [filter,search]=useState(''),[pan,setPan]=useState(false),[pins,pin]=useState([]),[count,more]=useState(16);
  const [data,display]=useState(null),[busy,setBusy]=useState(false);
  const [target,restrict]=useState(()=>selection?.pid!=null);
  const pid=target?selection?.pid:undefined;
  const tid=target&&mode==='state'?selection?.tid:undefined;
  const graph=useRef(null);
  useEffect(()=>{
    const node=graph.current;
    function zoom(e){
      if(!e.ctrlKey&&!e.altKey)return;
      e.preventDefault();
      const canvas=node.querySelector('canvas');
      const box=(canvas||node).getBoundingClientRect();
      const at=Math.max(0,Math.min(1,(e.clientX-box.x)/box.width));
      setView(v=>zoomAt(range,v,at,e.deltaY>0?1.32:.75));
    }
    node.closest('.tp-studio')?.querySelector('.tp-tabs')?.scrollIntoView({block:'start'});
    node.addEventListener('wheel',zoom,{passive:false});
    return ()=>node.removeEventListener('wheel',zoom);
  },[range]);
  useEffect(()=>{
    let live=true;
    const timer=setTimeout(async()=>{
      setBusy(true);
      const reply=await window.electronAPI.perfTrace({action:'timeline',id:report.id,...view,mode,filter,pid,tid}).catch(()=>null);
      if(live){display(reply?.ok?reply.result:{rows:[],error:true});more(16);setBusy(false);}
    },145);
    return ()=>{live=false;clearTimeout(timer);};
  },[report.id,view,mode,filter,pid,tid]);
  const lanes=useMemo(()=>toLanes(data?.rows||[],pins),[data,pins]);
  const span=view.endMs-view.startMs;
  function move(share){setView(viewport(range,view.startMs+span*(.5+share),span));}
  const btn=(icon,label,click,pressed)=><button title={label} aria-label={label} aria-pressed={pressed} onClick={click}>{icon}</button>;
  return <section className="tp-timeline">
    <div className="tp-flex">
      <div className="workbench-tabs" data-dark={isDark}>{[['slice',tr('任务切片')],['state',tr('线程状态')],['cpu','CPU']].map(([id,title])=>
        <button key={id} aria-pressed={mode===id} onClick={()=>choose(id)}>{title}</button>)}</div>
      <label className="tp-search"><Search size={15}/><input type="search" maxLength={128} value={filter}
        placeholder={tr('搜索轨道或事件')} onChange={e=>search(e.target.value)}/></label>
      {selection?.pid!=null&&<button aria-pressed={target} onClick={()=>restrict(!target)}>PID {selection.pid}</button>}
      <div className="tp-pills">
        {btn(<MousePointer2/>,tr('框选'),()=>setPan(false),!pan)}
        {btn(<Hand/>,tr('拖动'),()=>setPan(true),pan)}
        {btn(<Minus/>,tr('缩小'),()=>setView(zoomAt(range,view,.5,2)))}
        {btn(<Plus/>,tr('放大'),()=>setView(zoomAt(range,view,.5,.5)))}
        {btn(<Maximize2/>,tr('完整时间线'),()=>setView(range))}
      </div>
    </div>
    <div className="tp-ruler"><small>{busy?tr('读取中…'):tr('相对起点')}</small><div>{[0,.25,.5,.75,1].map(x=>
      <small key={x}>{formatNumber(+(view.startMs-range.startMs+span*x).toFixed(2))} ms</small>)}</div></div>
    <div className="tp-graph" ref={graph}>
      {lanes.slice(0,count).map(lane=><Rail key={lane.name} {...{lane,view,selection,onFocus,move,pan}}
        pin={()=>pin(old=>lane.pinned?old.filter(n=>n!==lane.name):[...old,lane.name])}/>)}
      {data&&!busy&&!lanes.length&&<p>{data.error?tr('读取失败'):tr('此区间没有匹配的事件。')}</p>}
      {lanes.length>count&&<button onClick={()=>more(count+16)}>{tr('更多轨道')}</button>}
    </div>
    <div className="tp-flex"><small>{tr('拖动框选，Shift 拖动平移，Ctrl 滚轮缩放。')}</small>
      {data?.limited&&<small className="trace-caution">{tr('密集区间优先绘制长事件，请放大查看。')}</small>}
      {selection&&<button onClick={()=>setView(focusWindow(range,selection))}>{tr('放大选区')}</button>}
    </div>
  </section>;
}
