import { useEffect, useState } from 'react';
import { BookCheck } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';

export default function AiKnowledgeMatches({ reportRef, casebook, active, onCompare, disabled, theme }) {
  useLocale();
  const [matches,setMatches]=useState(null);
  const eligible=casebook?.some(item=>item.status==='verified');
  useEffect(()=>{
    if(!active||!eligible||!reportRef||!window.electronAPI?.aiWorkspaceKnowledgeMatches)return;
    let current=true;
    void window.electronAPI.aiWorkspaceKnowledgeMatches({reportRef}).then(result=>{
      if(current&&result.ok)setMatches({ref:reportRef,casebook,items:result.items});
    }).catch(()=>{ /* The casebook remains directly accessible without suggestions. */ });
    return ()=>{current=false;};
  },[active,reportRef,eligible,casebook]);
  if(!eligible||matches?.ref!==reportRef||matches?.casebook!==casebook||!matches?.items?.length)return null;
  return <details className="mt-3 rounded-lg border border-current/10 px-3 py-2 text-xs">
    <summary className="flex cursor-pointer items-center gap-2 font-medium">
      <BookCheck size={14} className="text-emerald-500"/>{tr('相似的已验证案例')} · {matches.items.length}
    </summary>
    <p className={'mt-2 leading-5 '+theme.textMuted}>{tr('只在本机匹配。历史经验不代表本次结论，主动对照后再核对发送。')}</p>
    {matches.items.map(item=><div key={item.id} className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-current/10 pt-2">
      <span className="min-w-0 flex-1 break-words">{item.name}<span className={'mt-0.5 block break-all '+theme.textMuted}>
        {[item.packageName,item.version,...item.tags].filter(Boolean).join(' · ')}</span></span>
      <button type="button" disabled={disabled} className={'rounded-lg px-3 py-2 disabled:opacity-40 '+theme.button.secondary}
        onClick={()=>onCompare(item.id)}>{tr('与本次证据对照')}</button>
    </div>)}
  </details>;
}
