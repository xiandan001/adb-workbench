import { useEffect, useState } from 'react';
import {FileInput,X} from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { traceSize } from '../shared/performanceTraceView.js';

// Keep frequent byte updates local so the timeline never repaints for progress.
export default function PerformanceTraceProgress({request,task}) {
  useLocale();
  const [progress,setProgress]=useState(null);
  const [cancelling,setCancelling]=useState(false);
  const [failure,setFailure]=useState('');
  useEffect(()=>{
    let live=true;
    async function read() {
      try {
        const value=await request('progress');
        if(live&&value?.operation===task.action)setProgress(value);
      } catch { /* The original request owns completion and errors. */ }
      if(live)timer=setTimeout(read,300);
    }
    let timer=setTimeout(read,500);
    return ()=>{live=false;clearTimeout(timer);};
  },[request,task]);

  if(!progress)return null;
  const {id,stage,total,processed,bytes,cancelable}=progress;
  const label=stage==='verifying'?tr('正在校验跟踪文件'):stage==='parsing'?tr('正在解析跟踪文件'):tr('正在读取跟踪文件');
  // A highly compressed input can be fully buffered long before gunzip finishes.
  const expanding=stage==='reading'&&processed>=total&&bytes>processed;
  const ratio=total>0&&!expanding?Math.max(0,Math.min(1,processed/total)):undefined;
  async function cancel() {
    if(cancelling||!cancelable)return;
    setCancelling(true);setFailure('');
    try {
      const result=await request('cancel',{id});
      if(!result?.cancelled)setCancelling(false);
    } catch(error) {
      setFailure(tr('取消失败：{0}',{0:error.message}));setCancelling(false);
    }
  }
  return <div data-trace-progress className="wb-progress">
    <span className="wb-progress-icon" aria-hidden="true"><FileInput/></span>
    <div className="wb-progress-body">
      <div className="wb-progress-caption">
        <strong>{label}</strong>
        <span>{traceSize(processed)}{total>0&&' / '+traceSize(total)}
          {bytes>processed&&' · '+tr('已解压 {0}',{0:traceSize(bytes)})}</span>
        {ratio!==undefined&&<b>{Math.floor(ratio*100)}%</b>}
      </div>
      <progress className="wb-meter" aria-label={label} value={ratio} max={1}/>
      {failure&&<p role="alert" className="trace-amber">{failure}</p>}
    </div>
    {(cancelable||cancelling)&&<button type="button" className="wb-progress-action" data-trace-cancel
      disabled={cancelling} onClick={cancel}><X aria-hidden="true"/>{cancelling?tr('正在取消…'):tr('取消')}</button>}
  </div>;
}
