import ChoiceMenu from '../ChoiceMenu.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, CheckCheck, ChevronDown, Grip, Play, ScreenShare, Video, X } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';
import { isReadable, labelFor, stableKey, targetKey, requestReading, studioError } from '../../shared/deviceStudio.js';
import VideoTile from './VideoTile.jsx';

function download(data, name) {
  const href=URL.createObjectURL(data),link=document.createElement('a');
  link.href=href;link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(href),30000);
}

function record(view,index,onFailure) {
  const stream=view.captureStream(15);
  const chunks=[];
  let timer;
  function release() {
    clearTimeout(timer);
    stream.getTracks().forEach(track=>track.stop());
  }
  try {
    const recorder=new MediaRecorder(stream,{mimeType:'video/webm',videoBitsPerSecond:1300000});
    const stop=()=>{if(recorder.state!=='inactive')recorder.stop();};
    recorder.onerror=()=>{release();onFailure();};
    recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
    recorder.onstop=()=>{
      release();
      if(chunks.length)download(new Blob(chunks,{type:'video/webm'}),'wall-'+index+'-'+Date.now()+'.webm');
      else onFailure();
    };
    recorder.start(2000);
    timer=setTimeout(stop,120000);
    return stop;
  } catch {release();onFailure();return null;}
}
function pinnedGroup() {
  try {
    const keys=JSON.parse(localStorage.getItem('workbench.devices.wall.group')||'[]');
    return Array.isArray(keys)?keys.filter(key=>/^asset:[a-f0-9]{64}$/.test(key)):[];
  } catch {return [];}
}

export default function DeviceWall({ devices, row, names, run, busy, apply, setError, onClose, mirrorSettings }) {
  useLocale();
  const [selected,setSelected]=useState(()=>row&&isReadable(row)?[targetKey(row)]:[]);
  const [pinned,setPinned]=useState('');
  const [saved,setSaved]=useState(pinnedGroup);
  const [focus,zoom]=useState('');
  const [mode,setMode]=useState('home');
  const [value,update]=useState('');
  const [touch,allowTouch]=useState(false);
  const [enabled,play]=useState(true);
  const [result,setResult]=useState(null);
  const [recording,setRecording]=useState(false);
  const [cols,columns]=useState(0);
  const stop=useRef(null),wall=useRef(null);
  const current=useMemo(()=>new Map(devices.filter(isReadable).map(item=>[targetKey(item),item])),[devices]);
  const rows=selected.map(id=>current.get(id)).filter(Boolean);
  const stale=rows.length!==selected.length;
  const limit=6;
  const keys=rows.map(d=>stableKey(d)||d.proof?.boot||d.id);
  const duplicate=new Set(keys).size!==keys.length;
  const blocked=stale||!rows.length||duplicate||busy;
  const modes={home:tr('回到桌面'),back:tr('返回'),menu:tr('菜单'),volumeUp:tr('音量加'),volumeDown:tr('音量减'),
    text:tr('输入文本'),control:tr('按控件标识点击'),launch:tr('启动应用'),install:tr('安装 APK'),push:tr('分发测试文件')};
  const acceptsText=['launch','text','control'].includes(mode);
  const settingsLabel=mode==='control'?tr('控件资源 ID'):mode==='text'?tr('仅输入英文、数字和常用符号，勿输入密码'):tr('包名');
  useEffect(()=>{
    const hidden=()=>{if(document.hidden)stop.current?.();};
    document.addEventListener('visibilitychange',hidden);
    return ()=>{document.removeEventListener('visibilitychange',hidden);stop.current?.();};
  },[]);
  const choose=ids=>{setSelected(ids);setPinned('');zoom('');allowTouch(false);setResult(null);};
  const control=action=>run(async()=>{
    if(blocked)return;
    setResult(null);
    const response=await apply(rows,action);
    if(response)setResult(response);
  });
  const send=()=>control(mode==='text'?{type:mode,text:value}:mode==='control'?{type:mode,resourceId:value.trim()}:
    mode==='launch'?{type:mode,packageName:value.trim()}:{type:mode});
  const capture=()=>run(async()=>{
    if (blocked)return;
    setResult(null);
    const results=await Promise.all(rows.map(async device=>{
      const frame=await requestReading(device,'frame');
      if (frame.ok)download(new Blob([frame.data],{type:'image/png'}),device.id.replace(/[^\w-]/g,'_')+'-'+Date.now()+'.png');
      return {id:device.id,ok:frame.ok,code:frame.code};
    }));
    setResult({results});
  });
  const video=()=>{
    if (stop.current) {stop.current();return;}
    const views=[...wall.current.querySelectorAll('canvas:not([hidden])[data-preview=false]')];
    if (!views.length||views.length!==rows.length) return setError(tr('请先确保选中设备的实时画面全部可见。'));
    const fail=()=>setError(tr('录制失败，请检查视频编码支持。'));
    const stops=views.map((canvas,i)=>record(canvas,i+1,fail)).filter(Boolean);
    if(!stops.length)return;
    setRecording(true);
    const timer=setTimeout(()=>stop.current?.(),120000);
    stop.current=()=>{clearTimeout(timer);stops.forEach(end=>end());stop.current=null;setRecording(false);};
  };
  const readOnly=busy||recording;
  const visible=focus&&current.has(focus)?[current.get(focus)]:[...rows].sort((a,b)=>Number(targetKey(b)===pinned)-Number(targetKey(a)===pinned));
  return <div className="ds-stack">
    <div className="ds-row ds-between">
      <div className="ds-row">
        <button className="wb-btn" disabled={readOnly} onClick={()=>choose([...current.keys()].slice(0,limit))}><CheckCheck size={14}/>{tr('选择在线设备')}</button>
        <button className="ds-link" disabled={readOnly} onClick={()=>choose([])}>{tr('清空选择')}</button>
        <strong>{selected.length}/{limit}</strong>
      </div>
      <div className="ds-row">
        {!!saved.length&&<button className="ds-link" disabled={readOnly} onClick={()=>{
          const found=devices.filter(d=>isReadable(d)&&saved.includes(stableKey(d))).map(targetKey);
          if(found.length!==saved.length)return setError(tr('设备组不完整，请核对连接后重试。'));
          choose(found);
        }}>{tr('恢复设备组')}</button>}
        <button className="ds-link" disabled={blocked||recording||!rows.every(stableKey)} onClick={()=>{
          try {localStorage.setItem('workbench.devices.wall.group',JSON.stringify(keys));setSaved(keys);}
          catch {setError(tr('无法写入设备履历，请检查本机剩余空间。'));}
        }}>{tr('记住设备组')}</button>
        <ChoiceMenu compact={false} disabled={readOnly} value={cols} aria-label={tr('画面排列')} onChange={e=>columns(Number(e.target.value))}>
          <option value="0">{tr('自动排列')}</option>{[1,2,3].map(n=><option key={n} value={n}>{tr('{0} 列',{0:n})}</option>)}
        </ChoiceMenu>
      </div>
    </div>
    <div className="ds-row">{[...current].map(([key, device])=><button key={key} className="wb-btn" disabled={readOnly||(!selected.includes(key)&&selected.length>=limit)}
      aria-pressed={selected.includes(key)} onClick={()=>choose(selected.includes(key)?selected.filter(k=>k!==key):[...selected,key])}>
      {labelFor(device,names)} · {device.id}</button>)}</div>
    {stale&&<p role="alert" className="ds-alert">{studioError('CHANGED')} <button disabled={readOnly} onClick={()=>choose(rows.map(targetKey))}>{tr('移除失效目标')}</button></p>}
    {duplicate&&<p className="ds-alert">{tr('同一设备存在重复通道，请只选择其中一个。')}</p>}
    {rows.length>0&&<>
      <section className="ds-stack ds-panel">
        <div className="ds-row">
          <ChoiceMenu compact={false} aria-label={tr('同步操作')} value={mode} disabled={busy} onChange={e=>{setMode(e.target.value);update('');}}>
            {Object.entries(modes).map(([key,label])=><option key={key} value={key}>{label}</option>)}
          </ChoiceMenu>
          {acceptsText&&<input className="wb-field" type="text" maxLength={120} value={value} disabled={busy} onChange={e=>update(e.target.value)} aria-label={settingsLabel} placeholder={settingsLabel}/>}
          <button className="wb-btn wb-primary" disabled={blocked||acceptsText&&!value.trim()} onClick={send}><Play size={14}/>{tr('同步操作')}</button>
          <button className="wb-btn" disabled={blocked} onClick={capture}><Camera size={14}/>{tr('截图')}</button>
          <button className="wb-btn" disabled={!recording&&(blocked||!enabled||!!focus)} aria-pressed={recording} onClick={video}><Video size={14}/>{recording?tr('停止录制'):tr('录制画面')}</button>
          <button className="wb-btn" disabled={blocked||recording} onClick={()=>{
            window.dispatchEvent(new CustomEvent('workbench:studio-task',{detail:{ deviceIds:rows.map(item=>item.id) }}));onClose();
          }}><Grip size={14}/>{tr('带入测试中心')}</button>
        </div>
        {result&&<div className="ds-row">{result.results.map(r=><span key={r.id} className={r.ok?'ds-good':'ds-bad'}>
          {r.id} · {r.ok?tr('已执行'):studioError(r.code)}
        </span>)}{result.remote&&<code>{result.remote}</code>}</div>}
      </section>
      <div className="ds-row ds-between">
        <div className="ds-row">
          <button className="wb-btn" disabled={readOnly} aria-pressed={enabled} onClick={()=>play(!enabled)}><ScreenShare size={15}/>{enabled?tr('暂停画面'):tr('恢复画面')}</button>
          {focus&&<button className="wb-btn" onClick={()=>zoom('')}><X size={14}/>{tr('退出放大')}</button>}
        </div>
        <label><input type="checkbox" disabled={blocked} checked={touch} onChange={e=>allowTouch(e.target.checked)}/>{tr('同步点击与滑动')}</label>
      </div>
      <div className="ds-wall" ref={wall} style={{'--studio-cols':focus?1:cols||Math.min(rows.length,2)}}>
        {visible.map(device=>{
          const key=targetKey(device);
          return <VideoTile key={key} row={device} title={labelFor(device,names)} active={enabled} mirrorSettings={mirrorSettings}
            focused={key===focus} pinned={key===pinned} onPin={()=>setPinned(key===pinned?'':key)}
            onZoom={()=>{if(!recording)zoom(key===focus?'':key);}}
            onGesture={!blocked&&touch?control:null}/>;
        })}
      </div>
      <details>
        <summary className="ds-row"><ChevronDown size={13}/>{tr('投屏与同步说明')}</summary>
        <p className="ds-muted mt-2">{tr('仅对所选目标生效。优先用控件标识精确点击；画面手势按相对位置映射。请确认页面一致，放大不改变目标。')}</p>
        <p className="ds-muted mt-1">{tr('Android 使用设备 H.264 流；画面不可见时释放解码。墙面录制仅保存可见画面，最长 120 秒；关闭或隐藏后自动结束。')}</p>
      </details>
    </>}
  </div>;
}
