import { useState } from 'react';
import { CheckCheck, Crosshair, Repeat2, TriangleAlert } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import './TaskLoopStatus.css';

function roundLabel(position) {
  return position.count ? tr('第 {0}/{1} 轮',{0:position.round,1:position.count})
    : tr('第 {0} 轮',{0:position.round});
}

function trail(location) {
  const outer=location.outerRound ? [tr('压测轮次 ')+location.outerRound] : [];
  return [...outer,...location.path.map(roundLabel),
    tr('步骤 {0}',{0:location.stepIndex+1})+' · '+location.label,
    location.attempt>1 ? tr('第 {0} 次尝试',{0:location.attempt}):''
  ].filter(Boolean).join(' › ');
}

function RunLocation({run,compact,onLocate,showDevice}) {
  const [expanded,expand]=useState(false);
  const p=run.loopProgress;
  const failures=run.loopFailures || [];
  if (!p && (!failures.length||compact)) return null;
  const turn=p?.finished&&failures.length ? null : p?.path?.at(-1);
  const ratio=turn?.count?turn.round/turn.count:turn?.durationMs?turn.elapsedMs/turn.durationMs:0;
  const limit=expanded?failures.length:2;
  return <section className="tl-run" data-task-loop-run="">
    {showDevice&&<strong>{run.deviceId}</strong>}
    {turn&&<div role="status" className="tl-current" data-loop-current={p.stepId}>
      <Repeat2 size={15}/><span>{p.finished&&tr('最近一次循环')+' · '}{trail(p)}</span>
      {turn.durationMs>0&&<small>{Math.round(turn.elapsedMs/1000)} / {turn.durationMs/1000} s</small>}
    </div>}
    {turn&&!compact&&!p.finished&&<progress className="wb-meter" max={1} value={Math.min(1,ratio)} aria-label={tr('循环进度')}/>}
    {!compact&&failures.slice(0,limit).map((failure,i)=><div key={i} className="tl-failure" data-recovered={!!failure.recovered}>
      <div className="wf-line">
        {failure.recovered?<CheckCheck size={15}/>:<TriangleAlert size={15}/>}
        <strong>{failure.recovered?tr('重试成功'):tr('失败')}</strong>
        <span>{trail(failure)}</span>
        {onLocate&&<button type="button" data-loop-locate={failure.stepId} className="wb-btn wb-compact" onClick={()=>onLocate(failure)}>
          <Crosshair/>{tr('定位节点')}
        </button>}
      </div>
      <p>{failure.error}</p>
    </div>)}
    {!compact && (failures.length>2||run.loopFailureCount>failures.length) &&
      <div className="wf-line">
        <span>{tr('失败 {0} 次 · 保留 {1} 条定位记录',{0:run.loopFailureCount||0,1:failures.length})}</span>
        {failures.length>2&&<button type="button" className="wb-btn wb-ghost wb-compact" onClick={()=>expand(!expanded)}>
          {expanded?tr('收起'):tr('查看全部')}
        </button>}
      </div>}
  </section>;
}

export default function TaskLoopStatus({task,compact=false,onLocate}) {
  useLocale();
  return task.deviceRuns?.map((run,i)=><RunLocation key={run.deviceId||i} run={run} compact={compact}
    onLocate={onLocate} showDevice={task.deviceRuns.length>1}/>);
}
