import { useRef, useEffect, useState } from 'react';
import { Camera, ImagePlus, ScanText } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';
import { studioError } from '../../shared/deviceStudio.js';
import { connectionTarget } from '../../shared/deviceDiscovery.js';
import { compareLayout } from '../../shared/deviceVision.js';

const isImage = file => /\.(?:png|jpe?g|webp|bmp)$/i.test(file.name);
const imageInfo = file => ({ file, label: file.name });
const percent = n => (n * 100).toFixed(2) + '%';
function BlobImage({blob,alt}) {
  const image=useRef(null);
  useEffect(() => {
    const next = URL.createObjectURL(blob);
    image.current.src=next;
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return <img ref={image} alt={alt} draggable={false}/>;
}
function region(event) {
  const rect = event.currentTarget.getBoundingClientRect();
  const norm = n => Math.max(0, Math.min(1, n));
  return { x: norm((event.clientX-rect.left)/rect.width), y: norm((event.clientY-rect.top)/rect.height) };
}

async function readText(file){
  const bitmap=await createImageBitmap(file);
  try{
    const ratio=Math.min(1,3200/Math.max(bitmap.width,bitmap.height));
    const canvas=new OffscreenCanvas(Math.max(1,Math.round(bitmap.width*ratio)),Math.max(1,Math.round(bitmap.height*ratio)));
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const blob=await canvas.convertToBlob({type:'image/png'});
    const result=await window.electronAPI.studioOcr(new Uint8Array(await blob.arrayBuffer()));
    if(!result.ok)throw Error();
    return result.text;
  }finally{bitmap.close();}
}

function Recognize({file}){
  const [output,setOutput]=useState(null);
  const result=output?.file===file?output:null;
  const run=async()=>{
    setOutput({file,busy:true});
    try{setOutput({file,text:await readText(file)});}
    catch{setOutput({file,error:true});}
  };
  return <div className="text-left mt-2">
    <div className="ds-row ds-between">
      <button className="ds-link" onClick={run} disabled={result?.busy}><ScanText size={15}/>{result?.busy?tr('读取中…'):tr('本机识别文字')}</button>
      {result?.text&&<button className="ds-link" onClick={async()=>{
        try {await navigator.clipboard.writeText(result.text);setOutput({...result,copied:true});}
        catch {setOutput({...result,failed:true});}
      }}>{result.failed?tr('复制失败'):result.copied?tr('已复制'):tr('复制')}</button>}
    </div>
    {result&&!result.busy&&<div className="ds-card mt-2 whitespace-pre-wrap select-text max-h-48 overflow-auto">
      {result.error?tr('识别不可用，请检查 Windows 语言包和图片尺寸后重试。'):result.text||tr('未识别到文字。')}
    </div>}
  </div>;
}

function Preview({ label, frame, heat, masks, add }) {
  const anchor=useRef(null);
  const [selection,setSelection]=useState(null);
  const box=e=>{
    const p=region(e), a=anchor.current;
    return {left:Math.min(p.x,a.x),right:Math.max(p.x,a.x),top:Math.min(p.y,a.y),bottom:Math.max(p.y,a.y)};
  };
  return <div className="text-center">
    <div className="ds-image" onPointerDown={e=>{
      if(e.button!==0)return;
      e.currentTarget.setPointerCapture(e.pointerId);anchor.current=region(e);
    }} onPointerMove={e=>{if(anchor.current)setSelection(box(e));}}
    onPointerUp={e=>{
      if(!anchor.current)return;
      const rect=box(e);
      anchor.current=null;setSelection(null);
      if(rect.right-rect.left>.006&&rect.bottom-rect.top>.006)add(rect);
    }} onPointerCancel={()=>{anchor.current=null;setSelection(null);}}>
      <BlobImage alt={label} blob={frame.file}/>
      {heat&&<BlobImage alt="" blob={heat}/>}
      {[...masks,selection].map((mask,i)=>mask&&<span key={i} style={{left:percent(mask.left),top:percent(mask.top),
        width:percent(mask.right-mask.left),height:percent(mask.bottom-mask.top)}}/>)}
    </div>
    <p className="ds-muted">{frame.label}</p>
    <Recognize file={frame.file}/>
  </div>;
}

async function grab(row,layout) {
  const result=await window.electronAPI.studioFrame({binding:connectionTarget(row),layout});
  if(!result.ok)throw Object.assign(Error(),{studioMessage:studioError(result.code)});
  return {file:new Blob([result.data],{type:'image/png'}),layout:result.layout,label:row.id};
}

export default function Vision({files=[],row,live,run,busy}) {
  useLocale();
  const [images,setImages]=useState(()=>files.filter(isImage).slice(0,2).map(imageInfo));
  const [masks,setMasks]=useState([]);
  const [heat,setHeat]=useState(true);
  const [tolerance,setTolerance]=useState(28);
  const [analysis,setAnalysis]=useState(null);
  const [flashes,setFlashes]=useState(null);
  const [layout,setLayout]=useState(false);
  const first=images[0], last=images[1];
  useEffect(()=>{
    if(!first||!last)return;
    let worker;
    const timer=setTimeout(()=>{
      worker=new Worker(new URL('./vision.worker.js',import.meta.url),{type:'module'});
      const done=result=>{
        setAnalysis({first,last,tolerance,masks,result});
        worker.terminate();
      };
      worker.onmessage=e=>done(e.data);
      worker.onerror=()=>done({failed:true});
      worker.postMessage({images:[first.file,last.file],tolerance,masks});
    },100);
    return ()=>{clearTimeout(timer);worker?.terminate();};
  },[first,last,tolerance,masks]);
  const result=analysis?.first===first&&analysis?.last===last&&analysis?.tolerance===tolerance&&analysis?.masks===masks?analysis.result:null;
  const semantics=compareLayout(first?.layout,last?.layout);
  const notes={missing:tr('控件缺失'),moved:tr('位置变化'),empty:tr('文本为空'),truncated:tr('可能被截断')};
  function replace(index, image) {
    setImages(old=>index?[old[0],image]:[image,old[1]]);
    setMasks([]);
  }
  const detect = ()=>run(async()=>{
    setFlashes(null);
    const readings=[], canvas=document.createElement('canvas');
    canvas.width=64;canvas.height=36;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    for(let i=0;i<6;i++){
      const {file}=await grab(row,false);
      const bmp=await createImageBitmap(file,{resizeWidth:64,resizeHeight:36});
      ctx.drawImage(bmp,0,0);bmp.close();
      const data=ctx.getImageData(0,0,64,36).data;
      let sum=0;
      for(let p=0;p<data.length;p+=4)sum+=data[p]*.21+data[p+1]*.72+data[p+2]*.07;
      readings.push(Math.round(sum/(64*36)));
    }
    const jumps=readings.filter((n,i)=>i&&Math.abs(n-readings[i-1])>70);
    setFlashes({id:row.id,readings,suspect:jumps.length>1});
  });
  return <div className="ds-stack">
    <div className="ds-row ds-between">
      <label><input type="checkbox" checked={layout} disabled={busy} onChange={e=>setLayout(e.target.checked)}/>{tr('同时检查 Android 控件位置')}</label>
      <button className="wb-btn" disabled={busy||!live} onClick={detect}>{tr('检测亮度波动')}</button>
    </div>
    {flashes&&<div className="ds-card">{flashes.id} · {flashes.readings.join(' → ')}
      <p className={flashes.suspect?'ds-bad':'ds-muted'}>{flashes.suspect?tr('短时间多次明显亮度变化，请复查录屏。'):tr('六帧采样未发现反复跳变，无法排除高频闪烁。')}</p></div>}
    <div className="ds-grid">{[tr('基准图'),tr('待测图')].map((label,i)=><div className="ds-panel ds-stack" key={i}>
      <div className="ds-row ds-between"><h3>{label}</h3><div className="ds-row">
        <button className="wb-btn" disabled={!live||busy} onClick={()=>run(async()=>replace(i,await grab(row,layout)))}><Camera size={14}/>{tr('截图')}</button>
        <label className="ds-file wb-btn"><ImagePlus size={14}/>{tr('选图')}<input type="file" className="sr-only" accept="image/png,image/jpeg,image/webp,image/bmp"
          disabled={busy} onChange={e=>{const f=e.target.files[0];if(f&&isImage(f))replace(i,imageInfo(f));e.target.value='';}}/></label>
      </div></div>
      {images[i]?<Preview frame={images[i]} label={label} masks={masks} add={m=>setMasks(old=>[...old,m])} heat={i===1&&heat&&result?.heat}/>:
        <p className="ds-card ds-muted text-center">{tr('从当前设备截图或选择本机图片')}</p>}
    </div>)}</div>
    {first&&last&&<>
      <div className="ds-row ds-between">
        <label>{tr('色差容忍度')} · {tolerance}<input type="range" min={0} max={140} value={tolerance} onChange={e=>setTolerance(Number(e.target.value))}/></label>
        <label><input type="checkbox" checked={heat} onChange={e=>setHeat(e.target.checked)}/>{tr('标红差异')}</label>
        <button className="ds-link" disabled={!masks.length} onClick={()=>setMasks([])}>{tr('清除忽略区')} · {masks.length}</button>
      </div>
      <p className="ds-muted">{tr('在任一图上拖动可忽略动态区域。按待测图比例归一化比较，最长边 1080 像素。')}</p>
      {!result?<p role="status">{tr('处理中…')}</p>:result.failed?<div className="ds-alert">{tr('无法读取图片，请检查文件格式和尺寸。')}</div>:<>
        <div className="ds-card ds-row ds-between"><strong className={result.count?'ds-bad':'ds-good'}>{tr('像素变化')} · {result.total?percent(result.count/result.total):'—'}</strong>
          <span className="ds-muted">{result.sizes.map(size=>size.join(' × ')).join(' → ')}</span>
          <span>{result.count} / {result.total}</span></div>
        {result.black&&<p className="ds-alert">{tr('待测图超过 98% 接近纯黑，请确认是否为受保护画面。')}</p>}
        {result.noise&&<p className="ds-alert">{tr('高反差边缘显著增多，可能存在画面噪点。')}</p>}
        {layout&&<div className="ds-panel"><h3>{tr('控件差异')} · {semantics?.length??'—'}</h3>
          {semantics?<div className="ds-list max-h-60 overflow-auto">{semantics.map(item=><div className="ds-row ds-between" key={item.code+item.id}>
            <span>{item.id}</span><span className="ds-bad">{notes[item.code]}</span></div>)}</div>:
            <p className="ds-muted">{tr('需要两张开启控件检查的 Android 截图，且界面可读取。')}</p>}</div>}
      </>}
    </>}
  </div>;
}
