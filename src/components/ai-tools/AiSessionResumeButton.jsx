import { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';
import AiToolsDialog from './AiToolsDialog';

export default function AiSessionResumeButton({session,onRequest,theme,can}) {
  useLocale();
  const [preview,setPreview]=useState(null);
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const request=useRef(null);
  const id=session?.id;
  useEffect(()=>()=>{request.current=null;},[id]);
  if(!id || session.archived || !session.cwd || !['codex','claude','gemini'].includes(session.toolId)
    || !can?.('projects_launch_preview') || !can('projects_launch')) return null;
  const execute=async launch=>{
    if (request.current) return;
    const ticket={};
    request.current=ticket; setBusy(launch?'launch':'preview'); setError('');
    try {
      const result=launch ? await onRequest('projects_launch',{token:preview.token}) :
        await onRequest('projects_launch_preview',{sessionId:id});
      if (request.current!==ticket) return;
      if (launch) {
        setPreview(null);
        if (!result.launched) throw Error(tr('未能确认外部终端已启动'));
      } else {
        if (!result?.token || result.sessionId!==id || result.toolId!==session.toolId || !result.executable || !result.cwd)
          throw Error(tr('启动预览与当前项目不一致，请重新预览'));
        setPreview(result);
      }
    } catch(failure) {
      if (request.current===ticket) { setPreview(null);setError(failure.message); }
    } finally { if (request.current===ticket) { request.current=null;setBusy(''); } }
  };
  return <>
    <button type="button" disabled={!!busy} className="wb-btn wb-compact" onClick={()=>execute(false)}>
      <ExternalLink/>{busy==='preview'?tr('正在准备预览…'):tr('在 CLI 继续')}</button>
    {error&&<span role="alert" className="text-xs text-red-500">{error}</span>}
    {preview?.sessionId===id&&<AiToolsDialog title={tr('在 CLI 继续')} theme={theme} busy={busy==='launch'} onClose={()=>setPreview(null)}>
      <div className="space-y-3 text-sm break-all">
        <strong>{session.title}</strong>
        <p>{tr('工作目录')} · {preview.cwd}</p>
        <p>{tr('将执行的已安装程序')} · {preview.executable}</p>
        <p>{tr('将使用该工具当前的登录和模型配置继续会话。CLI 可访问此项目并可能产生费用。')}</p>
        <div className="wb-actions justify-end">
          <button type="button" className="wb-btn" disabled={!!busy} onClick={()=>setPreview(null)}>{tr('取消')}</button>
          <button type="button" className="wb-btn wb-primary" disabled={!!busy} onClick={()=>execute(true)}>{tr('确认启动外部终端')}</button>
        </div>
      </div>
    </AiToolsDialog>}
  </>;
}
