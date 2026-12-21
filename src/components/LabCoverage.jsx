import { useState } from 'react';
import { Layers3, Send } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { isDarkTheme } from '../shared/theme';
import { planCoverage, profileKey, tagsOf } from '../shared/labCoverage';
import SelectMenu from './SelectMenu';

const storage = 'workbench.lab.coverage.v1';
function loadProfiles() {
  try {
    const parsed=JSON.parse(localStorage.getItem(storage)||'{}');
    return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:{};
  } catch { return {}; }
}

export default function LabCoverage({ rows, groups, busy, theme, submit, eligibilityLabel }) {
  useLocale();
  const [profiles,set]=useState(loadProfiles);
  const [goals,enter]=useState(''),[script,pick]=useState(''),[budget,limit]=useState('30');
  const [plan,display]=useState(null), [staged,stage]=useState(false), [error,warn]=useState('');
  const [fill,permit]=useState(false);
  const button='inline-flex items-center gap-1.5 rounded-lg px-3 py-2 disabled:opacity-40 ';
  const input='min-w-0 rounded-lg border px-3 py-2 '+theme.input;
  const stored=rows.filter(row=>profiles[profileKey(row.peer)]?.tags).length;
  const [tagsExpanded,showTags]=useState(!stored);
  function edit(peer,patch) {
    const key=profileKey(peer);
    const next={...profiles,[key]:{...profiles[key],...patch}};
    display(null);set(next);
    try { localStorage.setItem(storage,JSON.stringify(next));warn(''); }
    catch { warn(tr('工位标签仅本次有效')); }
  }
  function propose() {
    const result=planCoverage(rows,profiles,goals,script,Number(budget));
    if(!result||!tagsOf(goals).length){warn(tr('请填写 1 至 12 个覆盖标签和有效时长。'));return;}
    warn('');permit(false);display(result);
  }
  const valid=plan && [...plan.chosen,...(fill?plan.backups:[])].every(item=>rows.some(row=>row.peer.peerId===item.target.peerId &&
    row.binding===item.binding&&row.peer.online&&['idle','failed'].includes(row.peer.status)));
  const allowed=valid&&plan.chosen.length&&!plan.missing.length&&(!staged||plan.stagedMinutes<=Number(budget));
  return <details className="rounded-xl border border-current/10 p-3">
    <summary className="cursor-pointer font-medium">{tr('按目标分配工位')}</summary>
    <fieldset className="mt-3 min-w-0 space-y-3" disabled={busy}>
      <details open={tagsExpanded} onToggle={event=>showTags(event.currentTarget.open)}>
        <summary className={'cursor-pointer '+theme.textMuted}>{tr('本机工位标签')} · {stored}/{rows.length}</summary>
        <p className={'my-2 leading-5 '+theme.textMuted}>{tr('按芯片、系统、外设登记标签及预计分钟数。工位变更后须重新登记。')}</p>
        <div className="max-h-52 space-y-2 overflow-auto">
          {rows.map(({peer})=>{
            const data=profiles[profileKey(peer)]||{};
            return <div key={profileKey(peer)} className="flex flex-wrap items-center gap-2">
              <span className="w-32 truncate" title={peer.name+' · '+peer.stationName}>{peer.name}</span>
              <input type="text" className={input+' flex-1 basis-48'} aria-label={peer.name+' · '+tr('本机工位标签')}
                value={data.tags||''} maxLength={300} placeholder={tr('例如：RK3576, Android 17, USB')}
                onChange={e=>edit(peer,{tags:e.target.value})}/>
              <input type="number" className={input+' w-24'} min={1} max={1440} value={data.minutes||''}
                aria-label={peer.name+' · '+tr('预计分钟数')} placeholder={tr('分钟')} onChange={e=>edit(peer,{minutes:e.target.value})}/>
            </div>;
          })}
        </div>
      </details>
      <div className="flex flex-wrap items-end gap-2">
        <SelectMenu compact ariaLabel={tr('请选择脚本')} isDark={isDarkTheme(theme)} disabled={!!busy}
          options={[...groups.keys()].map(name=>({value:name,label:name}))} value={script}
          placeholder={tr('请选择脚本')} className="min-w-0 flex-1 basis-48" onChange={v=>{display(null);pick(v);}}/>
        <label className="grid min-w-0 flex-1 basis-56 gap-1">{tr('覆盖标签（逗号分隔）')}
          <input className={input} maxLength={300} value={goals} onChange={e=>{display(null);enter(e.target.value);}}/></label>
        <label className="grid gap-1">{tr('时限（分钟）')}
          <input className={input+' w-24'} min={1} max={1440} type="number" value={budget} onChange={e=>{display(null);limit(e.target.value);}}/></label>
        <button type="button" disabled={!goals.trim()||!script||!groups.has(script)} className={button+theme.button.secondary} onClick={propose}>
          <Layers3 size={14}/>{tr('推荐工位')}</button>
      </div>
      {!!error&&<p role="alert">{error}</p>}
      {plan&&<div className="space-y-2">
        {plan.chosen.map(item=><div key={item.target.peerId} className="flex flex-wrap gap-2 rounded-md bg-current/5 px-3 py-2">
          <strong>{item.name}</strong><span className="mr-auto break-all">{item.covers.join(' · ')}</span>
          <span>{item.minutes} {tr('分钟')} · {item.target.digest.slice(0,8)} · {eligibilityLabel(item)}</span>
        </div>)}
        {!!plan.missing.length&&<p role="alert" className="text-amber-600">{tr('未覆盖')} · {plan.missing.join(' · ')}</p>}
        {!valid&&<p role="alert" className="text-amber-600">{tr('工位或脚本目录已变更，请重新选择。')}</p>}
        {plan.chosen.length>0&&<>
          {plan.chosen.length>1&&<label className="flex gap-2 leading-5">
            <input type="checkbox" checked={staged} onChange={e=>stage(e.target.checked)}/>
            {tr('先测第一台，成功后再下发其余工位。首台失败则停止后续派发。')}
          </label>}
          {plan.backups.length>0&&<label className="flex items-start gap-2 leading-5">
            <input type="checkbox" checked={fill} onChange={e=>permit(e.target.checked)}/>
            <span>{tr('断线后自动补位，仅限未送达且同脚本、同能力的工位。')}
              <span className={'block '+theme.textMuted}>{plan.backups.map(other=>
                plan.chosen.find(row=>row.target.peerId===other.peerId).name+' → '+other.name+' · '+eligibilityLabel(other)).join(' · ')}</span>
            </span>
          </label>}
          <div className="flex flex-wrap items-center gap-2">
            <span className={'mr-auto '+theme.textMuted}>{tr('预计并行耗时 {0} 分钟，不含排队和人工确认。',{0:staged?plan.stagedMinutes:plan.minutes})}</span>
            <button type="button" className={button+theme.button.primary} disabled={!allowed}
              onClick={async()=>{
                const coverage=fill?{minutes:Number(budget),backups:plan.backups.map(({peerId,target,minutes})=>({peerId,target,minutes}))}:null;
                if(allowed&&await submit(plan.chosen.map(row=>row.target),staged&&plan.chosen.length>1,null,coverage))display(null);
              }}>
              <Send size={14}/>{tr('下发任务')} · {plan.chosen.length}
            </button>
          </div>
        </>}
      </div>}
    </fieldset>
  </details>;
}
