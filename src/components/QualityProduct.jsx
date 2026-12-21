import { useMemo, useState } from 'react';
import { Copy, RefreshCw } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { isDarkTheme } from '../shared/theme';
import './WorkbenchTabs.css';

function BaselineChange({change,source,target,button,role,send,onOpen}){
  const [reason,edit]=useState('');
  const fields={scriptHash:tr('脚本内容'),inputHash:tr('测试输入'),stressPolicyHash:tr('测试策略')};
  return <div className="space-y-1.5 py-2">
    <div className="flex flex-wrap items-center gap-2">
      <strong>{change.name} · {source.hardware}</strong>
      <span>{source.build} → {target.build} · {change.fields.map(field=>fields[field]).join(' / ')}</span>
      <span className={change.reason?'':'text-amber-600'}>{change.reason?tr('已接受替代基线，原条件未复测'):tr('条件已变化，原条件未复测')}</span>
      {source.firstFailure&&<button type="button" className={button} onClick={()=>onOpen(source.firstFailure)}>{tr('查看证据')}</button>}
    </div>
    {change.reason?<p className="break-words">{new Date(change.at).toLocaleString()} · {change.reason}</p>:
      role==='qa'&&target.decision==='pass'&&target.conditions&&<div className="flex flex-wrap gap-2">
        <input type="text" maxLength={300} value={reason} onChange={event=>edit(event.target.value)}
          className="min-w-0 flex-1 basis-52 rounded-lg border border-current/20 bg-transparent px-3 py-2"
          aria-label={tr('替代理由')} placeholder={tr('新条件通过。若不再复测原条件，请填写替代理由')}/>
        <button type="button" className={button} disabled={!reason.trim()}
          onClick={()=>send('replace',source.taskId,{targetId:target.taskId,reason:reason.trim()})}>{tr('接受替代基线')}</button>
      </div>}
  </div>;
}

export default function QualityProduct({taskId,theme,disabled,onOpen}) {
  const locale=useLocale();
  const [data,set]=useState(),[busy,lock]=useState(false),[hint,tell]=useState('');
  const [role,pick]=useState('qa'),[count,limit]=useState(20);
  const {report,review,trials,token}=data||{};
  const roles={engineering:tr('研发'),qa:tr('测试'),release:tr('交付')};
  const axes={station:tr('工位'),build:tr('固件版本'),device:tr('设备'),combined:tr('设备与工位均不同，仅做对照')};
  const status={pass:tr('通过'),review:tr('需要补验'),block:tr('存在阻断')};
  const button='inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 disabled:opacity-40 '+theme.button.secondary;
  const current=useMemo(()=>report?.cells?.filter(row=>row.build===report.build)
    .sort((a,b)=>Number(a.decision==='pass')-Number(b.decision==='pass'))||[],[report]);
  const cells=useMemo(()=>new Map(report?.cells?.map(row=>[row.taskId,row])),[report]);
  const listed=role==='engineering'?current.filter(row=>row.decision!=='pass'):current;
  const summary=row=>[row.name,row.station,row.hardware,row.device.slice(0,8),row.build].map(value=>value||'—').join(' · ');
  const latest=review?.history.at(-1);
  async function send(action,sourceId,revision){
    if(disabled||busy)return;
    lock(true);tell('');
    try{
      const next=await window.electronAPI.taskQualityPortfolio({action,token,taskId,sourceId,...revision,role:action==='replace'?'qa':review?.next||'release'});
      if(!next?.ok)throw Error(next?.error||tr('读取失败'));
      if(next.report.unavailable){set(null);tell(tr('需要带有产品、版本和设备信息的单设备压测记录。'));return;}
      set(next);limit(20);
      if(action==='accept'&&next.review.next)pick(next.review.next);
    }catch(error){tell(error.message);}
    finally{lock(false);}
  }
  function lines(){
    const {scripts,pass,blocked,review:missing}=report.counts;
    return [roles[role]+' · '+report.product+' · '+report.build,status[report.decision],
      tr('脚本 {0} · 通过 {1} · 阻断 {2} · 待核对 {3}',{0:scripts,1:pass,2:blocked,3:missing+report.ignored}),
      tr('待补测')+' · '+(report.missing.join('、')||'—'),
      ...(report.changes||[]).map(c=>[c.name,c.sourceId+' → '+c.targetId,
        c.reason?tr('已接受替代基线，原条件未复测'):tr('条件已变化，原条件未复测'),c.reason].filter(Boolean).join(' · ')),
      ...(role==='release'?[]:listed.map(row=>[summary(row),status[row.decision],row.taskId,
        ...(role==='qa'?[row.actual,row.failed,row.uncovered]:row.counterparts.map(pair=>axes[pair.axis]+' '+pair.taskId))].join(' · '))),
      ...review.history.map(item=>[roles[item.role],item.action==='accept'?tr('确认'):tr('退回'),new Date(item.at).toLocaleString(locale)].join(' · ')),
      tr('本机验收记录，仅覆盖已登记的产品压测历史。')];
  }
  const counts=report?.counts;
  return <details className="rounded-xl border border-current/10 p-3" onToggle={event=>{
    if(event.currentTarget.open&&!data)void send('load');
  }}>
    <summary className="cursor-pointer font-semibold">{tr('产品交付与交叉复测')}</summary>
    <fieldset disabled={busy||disabled} className="mt-3 min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {report&&<strong className="mr-auto break-all">{report.product} · {report.build} · {status[report.decision]}</strong>}
        <button type="button" className={button} onClick={()=>send('load')}><RefreshCw size={13}/>{busy?tr('读取中…'):tr('刷新')}</button>
      </div>
      {hint&&<p role="status">{hint}</p>}
      {report&&<>
        <div className="flex flex-wrap items-center gap-2">
          <div className="workbench-tabs" data-dark={isDarkTheme(theme)} role="group" aria-label={tr('产品交付与交叉复测')}>
            {Object.entries(roles).map(([id,label])=><button key={id} type="button" aria-pressed={role===id} onClick={()=>{pick(id);limit(20);}}>
              {label}{review.signed.includes(id)?' ✓':''}</button>)}
          </div>
          <button type="button" className={button+' ml-auto'} onClick={async()=>{
            try{await navigator.clipboard.writeText(lines().join('\n'));tell(tr('已复制'));}catch{tell(tr('复制失败'));}
          }}><Copy size={13}/>{tr('复制角色报告')}</button>
        </div>
        <p>{tr('脚本 {0} · 通过 {1} · 阻断 {2} · 待核对 {3}',{0:counts.scripts,1:counts.pass,2:counts.blocked,3:counts.review+report.ignored})}</p>
        {(report.absent||report.missing).length>0&&<p className="break-all text-amber-600">{tr('待补测')} · {(report.absent||report.missing).join('、')}</p>}
        {!!report.changes?.length&&<div className="max-h-56 divide-y divide-current/10 overflow-auto">
          {report.changes.map(change=><BaselineChange key={report.key+change.sourceId} change={change} source={cells.get(change.sourceId)}
            target={cells.get(change.targetId)} {...{button,role,send,onOpen}}/>)}
        </div>}
        {role!=='release'&&<div className="max-h-80 divide-y divide-current/10 overflow-auto">
          {listed.slice(0,count).map(row=><div key={row.taskId} className="space-y-2 py-2 leading-5">
            <div className="flex flex-wrap items-center gap-2">
              <strong className={row.decision==='block'?'text-red-500':row.decision==='pass'?'text-emerald-600':'text-amber-600'}>{status[row.decision]}</strong>
              <span className="min-w-0 flex-1 basis-48 break-words">{summary(row)}</span>
              <span>{tr('失败轮次')} {row.failed} / {row.actual}</span>
              {row.firstFailure&&<button type="button" className={button} onClick={()=>onOpen(row.firstFailure)}>{tr('查看证据')}</button>}
            </div>
            {row.decision!=='pass'&&<div className={'pl-3 '+theme.textMuted}>
              {row.counterparts.map(item=><p key={item.axis}>{axes[item.axis]} · {summary(cells.get(item.taskId))}</p>)}
              {!row.counterparts.length&&<p>{tr('没有仅一个条件不同的通过样本，暂不能定因。')}</p>}
              {row.conditions&&<details>
                <summary className="cursor-pointer py-1 font-medium text-emerald-600">{tr('交叉复测')} · {row.counterparts.length+1}</summary>
                <p>{tr('复跑当前样本及上述对照，仅运行设备、工位、固件和脚本仍匹配且预检通过的任务。不刷机。')}</p>
                <button type="button" className={button} disabled={!!trials} onClick={()=>send('retest',row.taskId)}>{tr('确认复测')}</button>
              </details>}
            </div>}
          </div>)}
          {listed.length>count&&<button className={button} type="button" onClick={()=>limit(n=>n+20)}>{tr('加载更多')}</button>}
        </div>}
        {trials?.map(item=><p key={item.id} role="status">{summary(cells.get(item.id))} · {item.started||tr('未启动，请核对工位、设备或脚本权限。')}</p>)}
        <div className="flex flex-wrap items-center gap-2 border-t border-current/10 pt-2">
          <span className={'mr-auto '+theme.textMuted}>{tr('本机验收记录，仅覆盖已登记的产品压测历史。')}</span>
          {latest&&<span>{roles[latest.role]} · {latest.action==='accept'?tr('确认'):tr('退回')} · {new Date(latest.at).toLocaleString(locale)}</span>}
          {review.settled?<strong className="text-emerald-600">{tr('已完成验收')}</strong>:<span>{tr('下一步')} · {roles[review.next]}</span>}
          {report.decision==='pass'&&role===review.next&&<button type="button" className={'rounded-lg px-3 py-2 '+theme.button.primary} onClick={()=>send('accept')}>{tr('确认此报告')}</button>}
          {(role===review.next||review.settled&&role==='release')&&latest?.action!=='return'&&<button type="button" className={button} onClick={()=>send('return')}>{tr('退回')}</button>}
        </div>
      </>}
    </fieldset>
  </details>;
}
