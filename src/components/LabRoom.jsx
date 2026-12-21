import ChoiceMenu from './ChoiceMenu.jsx';
import { useEffect, useRef, useState } from 'react';
import { MessageCircle, MonitorUp, Send } from 'lucide-react';
import { connectionTarget } from '../shared/deviceDiscovery';
import { tr, useLocale } from '../shared/i18n';

async function preview(api,binding) {
  const frame=await api.studioFrame({binding});
  if (!frame?.ok || !frame.data || !frame.width || !frame.height) throw Error();
  const scale=Math.min(1,800/Math.max(frame.width,frame.height));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(frame.width*scale));canvas.height=Math.max(1,Math.round(frame.height*scale));
  const bitmap=await createImageBitmap(new Blob([frame.data],{type:'image/png'}),{resizeWidth:canvas.width,resizeHeight:canvas.height});
  try{canvas.getContext('2d').drawImage(bitmap,0,0);}finally{bitmap.close();}
  return canvas.toDataURL('image/jpeg',0.65).split(',')[1];
}

function Marker({point}) {
  return point && <span aria-hidden="true" className="pointer-events-none absolute size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-orange-500/70 shadow"
    style={{left:(point.x*100)+'%',top:(point.y*100)+'%'}}/>;
}

function SharedScreen({ id, binding, onFail,point }) {
  const [image,show]=useState('');
  useEffect(()=>{
    let active=true,timer;
    const api=window.electronAPI;
    async function refresh() {
      if (!active) return;
      if (!document.hidden) {
        try {
          const image=await preview(api,binding);
          if (!active) return;
          const result=await api.labControl('roomFrame',{image,id,binding});
          if (!active) return;
          if (!result?.ok) throw Error();
          show(image);
        } catch {
          if (active) onFail(true);
          return;
        }
      }
      timer=setTimeout(refresh,1800);
    }
    void refresh();
    return ()=>{active=false;clearTimeout(timer);};
  },[id,binding,onFail]);
  return image && <div className="relative w-fit max-w-full overflow-hidden rounded-lg">
    <img className="block max-h-56 max-w-full" src={'data:image/jpeg;base64,'+image} alt={tr('共享画面')}/>
    <Marker point={point}/>
  </div>;
}

function ScreenInput({room,busy,act}) {
  const down=useRef(null);
  const [marking,mark]=useState(false);
  const annotating=room.role==='manager' && (marking||!room.controlling);
  function coordinates(event){
    const rect=event.currentTarget.getBoundingClientRect();
    const x=(event.clientX-rect.left)/rect.width,y=(event.clientY-rect.top)/rect.height;
    return x>=0&&x<1&&y>=0&&y<1?{x,y}:null;
  }
  return <div className="flex max-w-full flex-col gap-2">
    {room.controlling&&<div className="flex items-center gap-2">
      {room.role==='manager'&&<button className="rounded-lg border border-current/15 px-3 py-2" type="button" aria-pressed={marking}
        onClick={()=>mark(!marking)}>{marking?tr('切换到触控'):tr('切换到标注')}</button>}
      {annotating?tr('点击画面标注位置'):tr('点击或拖动提议操作，执行端逐次核对。')}
    </div>}
    {!room.controlling&&annotating&&<span>{tr('点击画面标注位置')}</span>}
    <button type="button" className="relative w-fit max-w-full touch-none overflow-hidden rounded-xl enabled:cursor-crosshair"
      disabled={!annotating&&!room.controlling||!!busy||!!room.tap}
      onPointerDown={event=>{
        down.current=null;
        if(!event.isPrimary||event.button!==0)return;
        event.currentTarget.setPointerCapture(event.pointerId);
        down.current={point:coordinates(event),id:room.frame.id};
      }}
      onPointerCancel={()=>{down.current=null;}}
      onPointerUp={event=>{
        const start=down.current,finish=coordinates(event);
        down.current=null;
        if(!event.isPrimary||!start?.point||!finish||start.id!==room.frame.id)return;
        const {x,y}=start.point;
        const swipe=Math.hypot(finish.x-x,finish.y-y)>.025;
        act(annotating?'mark':'tap',{frameId:start.id,x,y,...(!annotating&&swipe&&{end:[finish.x,finish.y]})});
      }}>
      <img draggable={false} className="block max-h-80 max-w-full" alt={tr('共享画面')} src={'data:image/jpeg;base64,'+room.frame.image}/>
      <Marker point={room.tap||room.mark}/>
    </button>
  </div>;
}

function Session({room,device,busy,call,btn,main,input}) {
  const locale=useLocale();
  const [message,enter]=useState(''),[kind,choose]=useState('note');
  const [proof,setProof]=useState(null),[failed,warn]=useState(false);
  const [logs,setLog]=useState(false),[delegate,pick]=useState('manager');
  const {role,approved,share,frame,tap,id}=room;
  const host=role==='host',manager=role==='manager';
  const types={evidence:tr('证据片段'),step:tr('验证步骤'),note:tr('排障备注')};
  const act=(kind,payload={})=>call('room',{kind,id,...payload});
  const percent=n=>Math.round(n*100)+'%';
  useEffect(()=>{
    if (!host || !share) return;
    return ()=>{window.electronAPI.labControl('room',{kind:'share',id,enabled:false}).catch(()=>{});};
  },[host,share,id]);
  async function toggle() {
    const binding=device?connectionTarget(device):null;
    if (await act('share',{enabled:!share,binding,logs})) {
      setProof(share?null:binding);warn(false);
    }
  }
  return <>
    <div className="flex flex-wrap items-center gap-2">
      <MessageCircle size={15}/><strong>{tr('协作排障')} · {room.name}</strong>
      {room.guestCount>0 && <span>{tr('只读工位 · {0}',{0:room.guestCount})}</span>}
      <span className="mr-auto">{approved?new Date(room.expiresAt).toLocaleTimeString(locale)+' · '+tr('到期'):tr('等待接入')}</span>
      {role!=='guest' && <button type="button" className={btn} onClick={()=>act('stop')}>{tr('结束协作')}</button>}
      {manager && !approved && <button type="button" className={main} disabled={!!busy} onClick={()=>act('accept')}>{tr('加入排障')}</button>}
    </div>
    {approved && <>
      {host && <div className="flex flex-wrap items-center gap-3">
        {!share && <>
          <label className="flex items-center gap-1"><input type="checkbox" checked={logs} onChange={event=>setLog(event.target.checked)}/>{tr('共享脱敏告警（时间、级别和类别）')}</label>
        </>}
        <button type="button" className={btn} disabled={!share && (!!busy || !device || device.status!=='device' || !device.transportId || !device.serverSession)}
          onClick={toggle}><MonitorUp size={15}/>{share?tr('停止共享'):tr('共享 Android 画面')}</button>
        {!share && <span>{tr('画面不脱敏，请先关闭敏感内容。')}</span>}
        {share && proof && !failed && <SharedScreen id={id} binding={proof} onFail={warn} point={tap||room.mark}/>}
        {share && (!proof||failed) && <span role="alert">{tr('共享已暂停，请核对连接并重新开启。')}</span>}
      </div>}
      {share && <div className="flex flex-wrap items-center gap-2">
        {room.controls?<span role="status" className="font-medium text-amber-600">{tr('当前触控方')} · {room.controller==='manager'?tr('管理端'):room.controller} · {room.seconds}s</span>:<span>{tr('只读')}</span>}
        {host && room.controls && <button className={btn} type="button" onClick={()=>act('delegate',{owner:null})}>{tr('立即收回')}</button>}
        {host && proof && !failed && <>
          <ChoiceMenu className={input} aria-label={tr('当前触控方')} value={delegate} onChange={event=>pick(event.target.value)}>
            <option value="manager">{tr('管理端')}</option>
            {room.participants?.map(item=><option key={item.id} value={item.id}>{item.name} · {item.id.slice(0,6)}</option>)}
          </ChoiceMenu>
          <button className={btn} type="button" disabled={!!busy} onClick={()=>act('delegate',{owner:delegate})}>
            {tr('移交触控 60 秒 · 本机逐次核对')}
          </button>
        </>}
      </div>}
      {frame && <div className="flex flex-wrap items-center gap-3">
        <ScreenInput room={room} act={act} busy={busy}/>
        <div>
          {frame.warnings?.map((row,i)=><div key={i} className="font-mono text-amber-600">{row}</div>)}
        </div>
      </div>}
      {tap && <div className="flex flex-wrap items-center gap-2">
        {tr('待核对点击位置')} · {percent(tap.x)} / {percent(tap.y)}
        {tap.end&&<span>→ {percent(tap.end[0])} / {percent(tap.end[1])}</span>}
        {host && <>
          <button className={btn} type="button" disabled={!!busy} onClick={()=>act('reject',{tapId:tap.id})}>{tr('拒绝')}</button>
          <button className={main} type="button" disabled={!!busy||failed||!proof}
            onClick={()=>act('apply',{tapId:tap.id})}>{tap.end?tr('核对后滑动'):tr('核对后执行点击')}</button>
        </>}
      </div>}
      {room.notes.length>0 && <div className="max-h-48 space-y-2 overflow-y-auto rounded-lg bg-current/5 p-2.5">
        {room.notes.slice().reverse().map(note=><p className="break-all leading-5" key={note.id}>
          <strong>{note.from==='host'?tr('执行端'):tr('管理端')}</strong> · {new Date(note.at).toLocaleTimeString(locale)} ·
          {' '}{note.type==='tap'?(note.success?(note.end?tr('已滑动'):tr('已点击')):tr('未执行'))+' '+percent(note.x)+' / '+percent(note.y):types[note.type]+' · '+note.text}
          {note.type==='tap'&&note.end&&<span> → {percent(note.end[0])} / {percent(note.end[1])}</span>}
        </p>)}
      </div>}
      {role!=='guest' && <form className="flex flex-wrap gap-2" onSubmit={async event=>{
        event.preventDefault();
        if(!busy && message.trim() && await act('note',{type:kind,text:message}))enter('');
      }}>
        <ChoiceMenu className={input} aria-label={tr('排障备注')} value={kind} onChange={event=>choose(event.target.value)}>
          {Object.entries(types).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </ChoiceMenu>
        <input className={input+' flex-1'} disabled={!!busy} maxLength={600} value={message}
          onChange={event=>enter(event.target.value)} placeholder={tr('仅本次协作可见，勿填敏感内容')}/>
        <button className={main} disabled={!!busy||!message.trim()}><Send size={14}/>{tr('发送')}</button>
      </form>}
    </>}
  </>;
}

export default function LabRoom({status,devices=[],theme,call,busy,btn,base}) {
  useLocale();
  const [guests,allow]=useState(false);
  const {room,mode}=status;
  const main=base+theme.button.primary;
  const input='min-w-0 rounded-lg border px-2 py-1.5 '+theme.input;
  if (!room && mode!=='station') return null;
  return <div className="space-y-3 rounded-xl border border-current/10 p-3">
    {room?<Session key={room.id} {...{room,busy,call,btn,main,input}} device={devices.find(row=>row.id===status.localDevice)}/>:
      <div className="flex flex-wrap items-center gap-3">
        <button className={btn} type="button" disabled={!!busy} onClick={()=>call('room',{kind:'invite',guests})}><MessageCircle size={15}/>{tr('邀请管理端协作 · 10 分钟')}</button>
        <label className="flex items-center gap-1"><input type="checkbox" checked={guests} onChange={event=>allow(event.target.checked)}/>{tr('同时允许当前已配对的其他工位只读观看')}</label>
      </div>}
  </div>;
}
