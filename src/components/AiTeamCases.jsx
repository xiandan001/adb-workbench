import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Users } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

export default function AiTeamCases({ active, local, refresh, theme, disabled }) {
  useLocale();
  const [team,setTeam]=useState(null),[error,setError]=useState('');
  const [busy,setBusy]=useState(false),[detail,setDetail]=useState(null);
  const [query,setQuery]=useState(''),[received,setReceived]=useState({});
  const latest=useRef(0),lock=useRef(false),area=useRef(null);
  const sync=useCallback(async(request={action:'status'})=>{
    if(lock.current)return;
    const token=++latest.current;
    const writing=request.action!=='status';
    if(writing){lock.current=true;setBusy(true);}
    try{
      const result=await window.electronAPI.aiWorkspaceKnowledgeTeam(request);
      if(token!==latest.current)return;
      if(!result.ok)throw Error(result.error);
      setError('');
      if(result.offline){setTeam(null);setDetail(null);return;}
      if(result.team)setTeam(result.team);
      if(result.detail)setDetail({...request,...result.detail});
      if(result.item){
        setReceived(values=>({...values,[request.id]:request.version}));
        setDetail(null);
        refresh({});
      }
    }catch(reason){
      if(token===latest.current){
        setError(reason.message||tr('共享权限或版本已变化，请刷新团队案例。'));
        setDetail(null);
        if(!writing)setTeam(null);
      }
    }finally{if(writing){lock.current=false;setBusy(false);}}
  },[refresh]);
  const syncRef=useRef(sync);
  useEffect(()=>{syncRef.current=sync;},[sync]);
  useEffect(()=>{
    if(!active)return;
    const poll=()=>{if(!document.hidden&&area.current?.getClientRects().length)void syncRef.current();};
    poll();
    const timer=setInterval(poll,8000);
    return ()=>{clearInterval(timer);latest.current=0;};
  },[active]);
  const action=(kind,row={},extra)=>()=>sync({action:kind,session:team?.session,id:row.id,version:row.revision,...extra});
  const button='rounded-lg px-2.5 py-1.5 text-xs disabled:opacity-40 '+theme.button.secondary;
  const blocked=disabled||busy;
  const items=team?.items?.filter(row=>[row.name,row.author,row.packageName,row.version,...row.tags].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))||[];
  return <div ref={area} className="min-w-0 space-y-3 text-xs">
    <div className="flex items-center gap-2"><Users size={15}/>
      <strong className="mr-auto truncate">{team?.name||tr('团队共享')}</strong>
      <button type="button" className={button} onClick={()=>sync()} disabled={blocked} aria-label={tr('刷新')}><RefreshCw size={14}/></button>
      {team&&!team.manager&&<button type="button" disabled={blocked} className={button}
        onClick={action(team.enabled||team.pending?'leave':'request')}>{team.enabled?tr('退出共享'):team.pending?tr('撤回申请'):tr('申请加入')}</button>}
    </div>
    {error&&<p role="alert" className="text-red-500">{error}</p>}
    {!team&&!error&&<p className={theme.textMuted}>{tr('请先在局域网管理中创建管理端或配对工位。')}</p>}
    {team&&<p className={'leading-5 '+theme.textMuted}>{team.pending?tr('等待管理端批准。'):tr('本次配对会话内同步已分享的案例，不含原始材料。撤销不能收回已导入的副本。')}</p>}
    {team?.members?.map(row=><div key={row.id} className="flex items-center gap-2">
      <span className="mr-auto break-all">{row.name}</span>
      {!row.enabled&&<button disabled={blocked} className={button} onClick={action('grant',row)}>{tr('批准共享')}</button>}
      <button disabled={blocked} className={button} onClick={action('revoke',row)}>{row.enabled?tr('撤销共享'):tr('拒绝')}</button>
    </div>)}
    {team?.enabled&&<>
      <details>
        <summary className="cursor-pointer py-1 font-medium">{tr('选择已验证案例分享')}</summary>
        <div className="max-h-48 space-y-2 overflow-auto py-2">
          {local.filter(row=>row.status==='verified').map(row=>{
            const prior=team.items.find(item=>item.owned&&item.sourceId===row.id);
            const shared=prior?.sourceRevision===row.revision;
            return <div key={row.id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 break-all">{row.name}</span>
              <button className={button} disabled={blocked||shared} onClick={action('publish',row,{sourceRevision:row.revision,version:prior?.revision||0})}>
                {shared?tr('已分享'):prior?tr('同步更新'):tr('分享给已授权成员')}</button>
            </div>;
          })}
          {!local.some(row=>row.status==='verified')&&<p>{tr('没有匹配的本地案例。')}</p>}
        </div>
      </details>
      <input className={'w-full rounded-lg px-3 py-2 '+theme.input} type="search" value={query} onChange={event=>setQuery(event.target.value)}
        aria-label={tr('案例关键词')} placeholder={tr('案例关键词')}/>
      <div className="max-h-72 divide-y divide-current/10 overflow-auto">
        {items.map(row=>{
          const selected=detail?.session===team.session&&detail.id===row.id&&detail.version===row.revision;
          return <article key={row.id} className="space-y-2 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <button disabled={blocked} className="min-w-0 flex-1 break-all text-left" onClick={selected?()=>setDetail(null):action('read',row)}>
                <span className="block font-medium">{row.name}</span>
                <span className={theme.textMuted}>{[row.author,row.packageName,row.version].filter(Boolean).join(' · ')}</span>
              </button>
              {(row.owned||team.manager)&&<button disabled={blocked} className={button} onClick={action('remove',row)}>{tr('取消分享')}</button>}
            </div>
            {selected&&<div className="space-y-2 rounded-lg border border-current/10 p-3">
              <div className="whitespace-pre-wrap break-all leading-5">{[detail.question,detail.review.rootCause,detail.review.solution,detail.verification].filter(Boolean).join('\n\n')}</div>
              {!row.owned&&<button disabled={blocked||received[row.id]===row.revision} className={button} onClick={action('accept',row)}>
                {received[row.id]===row.revision?tr('已导入'):tr('导入并等待本机验证')}</button>}
            </div>}
          </article>;
        })}
        {!items.length&&<p className={theme.textMuted}>{tr('暂无共享案例。')}</p>}
      </div>
    </>}
  </div>;
}
