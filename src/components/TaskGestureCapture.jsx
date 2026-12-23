import { createElement, useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, ScanLine, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { taskPlatformMismatch } from '../shared/taskPlatform.js';
import { privateNode, validSize } from '../../electron/lib/task-recording-guard.mjs';
import SelectMenu from './SelectMenu';
import './TaskGestureCapture.css';

function hint(type) {
  if (type==='longPress') return tr('在目标位置按住至少 0.6 秒，然后松开。');
  if (type==='swipe') return tr('在设备画面上拖动，松开后记录路径和时长。');
  return tr('在设备画面上点击要操作的位置。');
}

function CaptureSession({device, step, onSave, busy, onBusy, Recorder, isDark}) {
  const {id:deviceId,generation,transportId,serverSession}=device;
  const [snapshot,setSnapshot]=useState(null);
  const [error,warn]=useState('');

  const [version,refresh]=useState(0);
  const live=useRef(false);
  const sending=useRef(false);
  const [loading,setLoading]=useState(true);

  function reload() {
    setSnapshot(null);
    setLoading(true);
    refresh(n=>n+1);
  }

  useEffect(()=>{
    live.current=true;
    let disposed=false;
    const timer=setTimeout(async()=>{
      try {
        const data=await window.electronAPI.taskStressUiSnapshot({deviceId});
        if (disposed) return;
        if (!data?.ok || data.protectedInput || !data.screenshotDataUrl ||
            !validSize({width:data.screenshotWidth,height:data.screenshotHeight})) {
          warn(data?.screenshotError || data?.error || tr('未获取到有效设备画面'));
          return;
        }
        setSnapshot({deviceId,nodes:data.nodes||[],screenshotDataUrl:data.screenshotDataUrl,
          screenshotWidth:data.screenshotWidth,screenshotHeight:data.screenshotHeight});
      } catch (e) { if (!disposed) warn(e.message||tr('未获取到有效设备画面')); }
      finally { if (!disposed) setLoading(false); }
    },0);
    return ()=>{disposed=true;live.current=false;clearTimeout(timer);};
  },[deviceId,version]);

  async function record(action,args) {
    if (busy || sending.current || !snapshot || !live.current) return;
    if (action!==step.type) { warn(tr('手势与当前步骤不符，未执行。'));return; }
    if (privateNode(args.node)) { warn(tr('输入控件无法核验或内容敏感，未输入。请在设备上完成此操作。'));return; }
    sending.current=true;
    onBusy(true);
    warn('');
    try {
      const result=await window.electronAPI.taskStressRecordAction({
        deviceId,action,...args,binding:{id:deviceId,generation,transportId,serverSession},
        gestureSource:{width:snapshot.screenshotWidth,height:snapshot.screenshotHeight}
      });
      if (!live.current) return;
      if (result?.ok && result.step?.type===step.type) {
        onSave(result.step);
        return;
      }
      warn(tr('录制失败：{0}',{0:result?.error||tr('未知错误')}));
      // A refused gesture never ran. Refresh the preview, never the gesture.
      if (result?.refreshScreen) reload();
      else setSnapshot(null);
    } catch (e) {
      if (live.current) { warn(tr('录制失败：{0}',{0:e.message})); setSnapshot(null); }
    } finally {
      sending.current=false;
      onBusy(false);
    }
  }

  return <>
    <div className="wf-capture-surface" data-workflow-surface="">
      {snapshot ? createElement(Recorder, {
        surfaceOnly:true, recorder:{...snapshot,recording:busy}, isDark, selectedStep:step,
        onChange:patch=>{if(patch.error)warn(patch.error);}, onRecord:record,
      })
        : loading ? <span className="wf-line"><Loader2 className="animate-spin" size={16}/>{tr('正在读取设备画面...')}</span> : <ScanLine size={36}/>}
    </div>
    <footer>
      <div className="min-w-0">
        {error && <p role="alert" className="wf-capture-error">{error}</p>}
        <span>{tr('录制会在设备上执行一次，只更新当前步骤。')}</span>
      </div>
      <button type="button" className="wb-btn" disabled={loading||busy} onClick={()=>{
        warn('');reload();
      }}><RefreshCw/>{tr('读取界面')}</button>
    </footer>
  </>;
}

function GestureDialog({context, step, onClose, onRecord, Recorder, isDark}) {
  const {devices,selectedIds,activeId,platform,aiTargetDeviceId}=context;
  const available=devices.filter(device=>!taskPlatformMismatch({targetPlatform:platform},[device.id]) &&
    (!aiTargetDeviceId || device.id===aiTargetDeviceId));
  const [id,choose]=useState(()=>{
    const targets=available.filter(device=>selectedIds.includes(device.id));
    if (targets.length===1) return targets[0].id;
    const eligible=selectedIds.length?targets:available;
    return eligible.find(device=>device.id===activeId)?.id || (eligible.length===1?eligible[0].id:'');
  });
  const device=available.find(item=>item.id===id);
  const [busy,setBusy]=useState(false);
  const dialog=useRef(null);
  useEffect(()=>{
    const el=dialog.current;
    el.showModal();
    return ()=>el.close();
  },[]);
  return <dialog ref={dialog} data-workflow-recorder="" data-dark={isDark} className="wf-capture"
    aria-label={tr('在屏幕上录制')} onCancel={event=>{event.preventDefault();if (!busy) onClose();}}>
    <header>
      <div className="min-w-0">
        <strong><ScanLine size={17}/>{step.label || tr('在屏幕上录制')}</strong>
        <p>{hint(step.type)}</p>
      </div>
      <SelectMenu className="wf-capture-device" value={device?.id||''} ariaLabel={tr('选择设备')}
        isDark={isDark} disabled={busy||!available.length} onChange={choose} placeholder={tr('请选择录制设备')}
        options={available.map(row=>({value:row.id,label:[row.model||row.name,row.id].filter(Boolean).join(' · ')}))}/>
      <button type="button" disabled={busy} className="wb-icon-btn wb-ghost" aria-label={tr('关闭')} onClick={onClose}><X/></button>
    </header>
    {device ? <CaptureSession key={JSON.stringify([device.id,device.generation,device.transportId,device.serverSession])}
      {...{device,step,Recorder,isDark,busy}} onBusy={setBusy} onSave={recorded=>{
        onRecord(recorded);
        onClose();
      }}/> : <p className="wf-capture-empty">
        {id ? tr('录制设备已离线，请重新连接或主动选择另一台设备') :
          available.length ? tr('请选择录制设备') : tr('暂无可用于此任务的在线设备。')}
      </p>}
  </dialog>;
}

export default function TaskGestureCapture(props) {
  useLocale();
  const [open,setOpen]=useState(false);
  return <>
    <button type="button" className="wb-btn wf-capture-open" data-workflow-record="" onClick={()=>setOpen(true)}>
      <ScanLine/>{tr('在屏幕上录制')}
    </button>
    {open && <GestureDialog {...props} onClose={()=>setOpen(false)}/>}
  </>;
}
