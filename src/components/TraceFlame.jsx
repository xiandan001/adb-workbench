import {useState,useMemo,useEffect,useRef} from 'react';
import {tr,useLocale} from '../shared/i18n.js';
import {flameTree,flameBars} from '../shared/traceFlame.js';
import {sectionNames,guidance} from '../shared/traceLabels.js';
import {measurement} from '../shared/traceLabels.js';

function FlameCanvas({bars,focus,search,metric}){
  const ref=useRef(null);
  const height=24*(1+Math.max(0,...bars.map(b=>b.depth)));
  useEffect(()=>{
    const canvas=ref.current;
    const paint=()=>{
      const w=canvas.clientWidth;
      const r=Math.min(2,window.devicePixelRatio||1);
      canvas.width=w*r;canvas.height=height*r;
      const ctx=canvas.getContext('2d');
      ctx.scale(r,r);ctx.font='11px system-ui';ctx.textBaseline='middle';
      const query=search.trim().toLowerCase();
      for(const {left,width,child,depth} of bars){
        const x=left*w/1024,y=height-(depth+1)*24,size=width*w/1024;
        ctx.globalAlpha=child.label.toLowerCase().includes(query)?1:.18;
        ctx.fillStyle='hsl('+(12+(depth*9+child.label.length*3)%35)+' 70% 74%)';
        ctx.fillRect(x,y,Math.max(1,size-1),23);
        if(size>28){
          ctx.fillStyle='#201712';
          ctx.fillText(child.label.slice(0,Math.floor((size-8)/6)),x+4,y+12,size-8);
        }
      }
    };
    const observer=new ResizeObserver(paint);
    observer.observe(canvas);
    const box=canvas.parentElement;
    box.scrollTop=box.scrollHeight;
    return ()=>observer.disconnect();
  },[bars,height,search]);
  function hit(e){
    const x=e.nativeEvent.offsetX*1024/e.currentTarget.clientWidth;
    const depth=Math.floor((height-e.nativeEvent.offsetY)/24);
    return bars.find(b=>b.depth===depth&&x>=b.left&&x<b.left+b.width);
  }
  return <div className="tp-flame">
    <canvas ref={ref} style={{height}} onPointerMove={e=>{
      const box=hit(e);
      e.currentTarget.title=box?box.child.label+' · '+metric(box.child.value):'';
    }} onClick={e=>{const box=hit(e);if(box)focus(box.path);}}/>
  </div>;
}

export default function TraceFlame({analysis,isDark}){
  useLocale();
  const items=analysis.sections.filter(s=>['cpuSamples','heap'].includes(s.id));
  const [mode,setMode]=useState(()=>items.find(s=>s.rows.some(r=>r.stack?.length))?.id||'cpuSamples');
  const [zoom,focus]=useState([]),[search,filter]=useState('');
  const rows=items.find(s=>s.id===mode)?.rows;
  const tree=useMemo(()=>flameTree(rows||[]),[rows]);
  const node=zoom.at(-1)||tree;
  const bars=useMemo(()=>flameBars(node,1024),[node]);
  const metric=v=>measurement(mode==='heap'?'allocatedBytes':'samples',v);
  const match=name=>name.toLowerCase().includes(search.trim().toLowerCase());
  const hotspots=useMemo(()=>{
    const total=new Map();
    function visit(node,path,ancestors){
      for(const child of node.children.values()){
        const key=child.label;
        const next=[...path,child];
        const old=total.get(key)||{name:key,self:0,value:0,path:next};
        old.self+=child.self;
        if(!ancestors.has(key))old.value+=child.value;
        total.set(key,old);visit(child,next,new Set([...ancestors,key]));
      }
    }
    visit(node,[],new Set());
    return [...total.values()].sort((a,b)=>b.self-a.self||b.value-a.value);
  },[node]);
  return <div className="tp-list">
    <div className="tp-flex">
      <div className="workbench-tabs" data-dark={isDark}>{items.map(s=><button key={s.id} aria-pressed={s.id===mode}
        onClick={()=>{setMode(s.id);focus([]);}}>{sectionNames()[s.id]}</button>)}</div>
      <input className="tp-search" type="search" placeholder={tr('搜索方法')} value={search} onChange={e=>filter(e.target.value)}/>
      <button disabled={!zoom.length} onClick={()=>focus([])}>{tr('重置')}</button>
    </div>
    {!tree.value?<p>{guidance()[mode]}</p>:<>
      <p>{zoom.map(s=>s.label).join(' → ')||sectionNames()[mode]} · {metric(node.value)} / {metric(tree.value)}</p>
      <FlameCanvas {...{bars,search,metric}} focus={path=>focus([...zoom,...path])}/>
      <div className="tp-hot"><strong>{tr('方法热点')}</strong><span>{tr('自身')}</span><span>{tr('累计')}</span></div>
      {hotspots.filter(item=>match(item.name)).slice(0,40).map(item=>
        <button className="tp-hot" key={item.name} onClick={()=>focus([...zoom,...item.path])}>
          <span>{item.name}</span><span>{metric(item.self)}</span><span>{metric(item.value)}</span>
        </button>)}
    </>}
  </div>;
}
