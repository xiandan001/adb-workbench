import {useEffect,useState} from 'react';
import {CheckCircle2, AlertCircle, X, FolderOpen} from 'lucide-react';
import {tr,useLocale} from '../shared/i18n.js';

export default function IdeBuildNotice({showToast,isDark}){
  useLocale();
  const [job,set]=useState(null);
  useEffect(()=>window.electronAPI?.onIdeFinish?.(set),[]);
  useEffect(()=>{
    if(!job)return;
    const timer=setTimeout(()=>set(null),7500);
    return ()=>clearTimeout(timer);
  },[job]);
  if(!job)return null;
  const Icon=job.failed?AlertCircle:CheckCircle2;
  return <aside style={{colorScheme:isDark?'dark':'light'}} className="fixed top-[46px] right-5 z-[150] flex max-w-[92%] items-center gap-3 rounded-xl border border-slate-400/25 bg-[Canvas] text-[CanvasText] p-4 text-sm shadow-xl" role="status">
    <Icon size={20} className={job.failed?'text-amber-500':'text-emerald-500'}/>
    <button className="text-left" onClick={()=>{
      window.dispatchEvent(new CustomEvent('workbench:ide',{detail:{buildId:job.id}}));set(null);
    }}>
      <strong>{job.failed?tr('构建需要处理'):tr('构建完成')}</strong>
      <p className="mt-1 text-xs opacity-75">{tr('成功 {0} · 失败 {1}',{0:job.completed,1:job.failed})} · {Math.ceil(job.elapsed/1000)} s</p>
    </button>
    {job.variant&&<button className="wb-icon-btn wb-ghost" title={tr('定位 APK')} onClick={async()=>{
      const result=await window.electronAPI.deskIde({action:'reveal',id:job.id,variant:job.variant});
      if(!result?.ok)showToast(tr('文件不存在'));
    }}><FolderOpen size={16}/></button>}
    <button className="wb-icon-btn wb-ghost" aria-label={tr('关闭')} onClick={()=>set(null)}><X size={16}/></button>
  </aside>;
}
