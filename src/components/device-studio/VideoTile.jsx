import { useEffect, useRef, useState } from 'react';
import { Maximize2, Pin, ScreenShare } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';
import { requestReading, targetKey } from '../../shared/deviceStudio.js';

// Low-frequency fallback for unsupported codecs and devices. Do not send
// gestures or start screen recordings against a potentially stale preview.
function previewCanvas(canvas, binding, change) {
  let stopped=false,timer;
  const visible=()=>!stopped&&!document.hidden;
  async function sample(){
    if(!visible())return;
    try{
      const shot=await requestReading(binding,'frame',visible);
      if(!visible())return;
      if(!shot.ok)throw Error();
      const scale=Math.min(1,640/Math.max(shot.width,shot.height));
      const bitmap=await createImageBitmap(new Blob([shot.data],{type:'image/png'}),{
        resizeWidth:Math.max(1,Math.round(shot.width*scale)),resizeHeight:Math.max(1,Math.round(shot.height*scale)),
      });
      try{
        if(!visible())return;
        canvas.width=bitmap.width;canvas.height=bitmap.height;
        canvas.getContext('2d',{alpha:false}).drawImage(bitmap,0,0);
        change('preview');
      }finally{bitmap.close();}
      timer=setTimeout(sample,2000);
    }catch{if(visible())change('error');}
  }
  void sample();
  return ()=>{stopped=true;clearTimeout(timer);};
}

function streamCanvas(canvas, binding, focused, change) {
  const api=window.electronAPI;
  let session, worker, ended=false, lastFrame=performance.now();
  const watchdog=setInterval(()=>{
    if(performance.now()-lastFrame>10000)stop(true);
  },1500);
  function stop(failed=false) {
    if (ended)return;
    ended=true;
    clearInterval(watchdog);
    worker?.terminate();
    if(session)void api.studioVideo({method:'stop',id:session}).catch(()=>{});
    if (failed)change('error');
  }
  async function take() {
    if (ended)return;
    try {
      const response=await api.studioVideo({method:'next',id:session});
      if (ended)return;
      if(!response.ok)return stop(true);
      const chunk=response.data;
      worker.postMessage({chunk,focused},[chunk.buffer]);
    } catch { stop(true); }
  }
  async function start() {
    try {
      const result=await api.studioVideo({method:'start',binding,focused});
      if(!result.ok)return stop(true);
      if(ended){await api.studioVideo({method:'stop',id:result.id});return;}
      session=result.id;
      worker=new Worker(new URL('./video.worker.js', import.meta.url),{type:'module'});
      const ctx=canvas.getContext('2d',{alpha:false});
      worker.onerror=()=>stop(true);
      let playing=false;
      worker.onmessage=({data})=>{
        if (data.failed)return stop(true);
        if (data.ready)return void take();
        const frame=data.frame;
        try {
          if(canvas.width!==frame.displayWidth||canvas.height!==frame.displayHeight){
            canvas.width=frame.displayWidth;canvas.height=frame.displayHeight;
          }
          ctx.drawImage(frame,0,0);
          lastFrame=performance.now();
          if(!playing){playing=true;change('live');}
          worker.postMessage({drawn:true});
        } catch { stop(true); }
        finally {frame.close();}
      };
      await take();
    } catch {stop(true);}
  }
  void start();
  return ()=>stop();
}

export default function VideoTile({row,title,active,focused,pinned,onPin,onZoom,onGesture,mirrorSettings}) {
  useLocale();
  const canvas=useRef(null),root=useRef(null),start=useRef(null);
  const [visible,setVisible]=useState(false),[state,change]=useState('loading');
  const [attempt,retry]=useState(0);
  const key=targetKey(row);
  useEffect(()=>{
    const node=root.current;
    let shown=false;
    const refresh=()=>setVisible(shown&&!document.hidden);
    const watch=new IntersectionObserver(([e])=>{shown=e.isIntersecting;refresh();});
    watch.observe(node);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{watch.disconnect();document.removeEventListener('visibilitychange',refresh);};
  },[]);
  const play=visible&&active, transport=row.transport;
  useEffect(()=>{
    if(!play)return;
    const node=canvas.current;
    let finish;
    const timer=setTimeout(()=>{
      change('loading');
      const binding=JSON.parse(key);
      const fallback=()=>{finish=previewCanvas(node,{...binding,transport,status:'device'},change);};
      if(transport==='hdc')return fallback();
      finish=streamCanvas(node,binding,focused,next=>{
        if(next==='error'){change('loading');fallback();}
        else change(next);
      });
    },130);
    return ()=>{clearTimeout(timer);finish?.();};
  },[key,play,focused,attempt,transport]);
  const native=()=>window.electronAPI.startScrcpy(row.id,mirrorSettings,{binding:JSON.parse(key)}).then(res=>{
    if(res?.ok===false||res?.success===false)change('error');
  }).catch(()=>change('error'));
  const point=e=>{
    const rect=e.currentTarget.getBoundingClientRect();
    return [(e.clientX-rect.left)/rect.width,(e.clientY-rect.top)/rect.height];
  };
  return <div ref={root} className="ds-panel min-w-0">
    <div className="ds-row mb-2">
      <strong className="min-w-0 flex-1 truncate" title={title}>{title}</strong>
      <button className="wb-btn wb-ghost wb-icon-btn wb-compact" aria-label={tr('置顶')} aria-pressed={pinned} onClick={onPin}><Pin size={14} className={pinned?'ds-accent':''}/></button>
      <button className="wb-btn wb-ghost wb-icon-btn wb-compact" aria-label={tr('独立投屏')} onClick={native}><ScreenShare size={15}/></button>
      <button className="wb-btn wb-ghost wb-icon-btn wb-compact" aria-label={tr('切换大小')} onClick={onZoom}><Maximize2 size={15}/></button>
    </div>
    <div className="ds-video" onDoubleClick={onGesture?undefined:onZoom}>
      <canvas ref={canvas} hidden={!play||!['live','preview'].includes(state)} data-preview={state==='preview'} className={onGesture?'cursor-crosshair':''}
        onPointerDown={e=>{
          if(!onGesture||state!=='live'||e.button!==0)return;
          e.currentTarget.setPointerCapture(e.pointerId);start.current=point(e);
        }}
        onPointerCancel={()=>{start.current=null;}}
        onPointerUp={e=>{
          const from=start.current;start.current=null;
          if(!onGesture||state!=='live'||!from)return;
          const to=point(e);
          if(to.some(n=>n<0||n>1))return;
          const moved=Math.hypot(to[0]-from[0],to[1]-from[1])>0.02;
          onGesture(moved?{type:'swipe',points:[...from,...to]}:{type:'tap',points:to});
        }}/>
      {(!play||!['live','preview'].includes(state))&&<div className="space-y-2 p-4 text-center text-xs">
        <p>{!play?tr('已暂停'):state==='error'&&transport==='hdc'?tr('请使用鸿蒙独立投屏'):state==='error'?
          tr('当前视频流已结束或设备不支持，请重试或独立投屏。'):tr('正在准备投屏…')}</p>
        {play&&state==='error'&&<button className="ds-link" onClick={()=>retry(n=>n+1)}>{tr('重试')}</button>}
      </div>}
    </div>
    <div className="mt-2 ds-muted ds-row ds-between"><span className="truncate">{row.id}</span>
      {play&&state==='preview'&&<span>{tr('定时预览 · 仅查看')} {transport==='adb'&&<button className="ds-link" onClick={()=>retry(n=>n+1)}>{tr('重试视频')}</button>}</span>}
    </div>
  </div>;
}
