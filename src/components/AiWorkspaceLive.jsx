import { useEffect, useState, useSyncExternalStore } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { formatNumber, tr, useLocale } from '../shared/i18n';

const empty=()=>'';
const idle=()=>()=>{};
const noProgress=()=>null;

function progressLabel(progress) {
  if(progress.phase==='summarizing')return tr('正在汇总阶段结果');
  if(progress.phase==='finalizing')return tr('正在生成最终汇总');
  if(progress.phase==='validating')return tr('正在校验分析结果');
  return tr('正在分析第 {0} 批，共 {1} 批',{0:formatNumber(progress.currentBatch),1:formatNumber(progress.totalBatches)});
}

function useBatchProgress(stream) {
  return useSyncExternalStore(stream?.subscribeProgress||idle,stream?.readProgress||noProgress);
}

export function AiWorkspaceProgressLabel({stream,fallback}) {
  useLocale();
  const progress=useBatchProgress(stream);
  return progress?progressLabel(progress):fallback;
}

function LiveSection({details,theme}) {
  const {section,receivedChars,counts,nextSteps}=details;
  const [waitingAt,setWaitingAt]=useState(0);
  useEffect(()=>{
    if(section==='validating')return;
    const timer=setTimeout(()=>setWaitingAt(receivedChars),6000);
    return ()=>clearTimeout(timer);
  },[section,receivedChars]);
  const title={
    findings:tr('正在整理证据与发现'),nextSteps:tr('正在生成建议'),
    hypotheses:tr('正在整理待验证的推测'),limitations:tr('正在整理分析限制'),
    verificationChecks:tr('正在整理验证步骤'),validating:tr('正在校验分析结果'),
  }[section]||tr('正在接收分析结果');
  return <div data-ai-live-details="" className="mt-3 space-y-3">
    {nextSteps.length>0&&<section>
      <h4 className="mb-1.5 text-sm font-semibold">{tr('建议的下一步')}</h4>
      <ol className="list-decimal space-y-1 pl-5 text-sm leading-6 marker:font-medium marker:text-emerald-500">
        {nextSteps.map((item,index)=><li key={index} className="whitespace-pre-wrap pl-1">{item}</li>)}
      </ol>
    </section>}
    <div className={'flex flex-wrap items-center gap-2 text-xs leading-5 tabular-nums '+theme.textMuted}>
      <Loader2 size={14} className="animate-spin text-emerald-500" aria-hidden="true"/>
      <span role="status">{waitingAt===receivedChars?tr('正在等待模型继续响应…'):title}</span>
      {counts?.[section]>0&&<span>{formatNumber(counts[section])}</span>}
      <span>· {tr('已接收 {0} 个字符',{0:formatNumber(receivedChars)})}</span>
    </div>
  </div>;
}

export default function AiWorkspaceLive({stream,question,label,theme,active=true}) {
  useLocale();
  if(!active)stream=null;
  const text=useSyncExternalStore(stream?.subscribe||idle,stream?.read||empty);
  const details=useSyncExternalStore(stream?.subscribe||idle,stream?.readDetails||noProgress);
  const progress=useBatchProgress(stream);
  return <div className="ai-exchange ai-live">
    {question&&<div className="ai-chat-user">
      <span className={'ai-chat-author '+theme.textMuted}>{tr('你')}</span>
      <div className="ai-chat-bubble"><p data-collapsed="true">{question}</p></div>
    </div>}
    <div className="ai-chat-answer">
      <div className="ai-chat-author">
        <span className="ai-chat-emblem"><Sparkles size={15}/></span><strong>{tr('卓控台 AI')}</strong>
        {!progress&&<span className={theme.textMuted} role="status">{details?tr('正在生成分析报告'):label}</span>}
      </div>
      {progress&&<div className="wb-progress" data-ai-batch-progress data-phase={progress.phase}
        data-current-batch={progress.currentBatch} data-total-batches={progress.totalBatches}
        data-completed-batches={progress.completedBatches}>
        <span className="wb-progress-icon" aria-hidden="true"><Sparkles/></span>
        <div className="wb-progress-body">
          <div className="wb-progress-caption" role="status" aria-atomic="true">
            <strong>{progressLabel(progress)}</strong>
            <b>{tr('已完成 {0} / {1} 批',{0:formatNumber(progress.completedBatches),1:formatNumber(progress.totalBatches)})}</b>
          </div>
          <div className="wb-meter" role="progressbar" aria-label={tr('分批分析进度')}
            aria-valuemin={0} aria-valuemax={progress.totalBatches} aria-valuenow={progress.completedBatches}>
            <span style={{transform:'scaleX('+progress.completedBatches/progress.totalBatches+')'}}/>
          </div>
        </div>
      </div>}
      {text?<div data-ai-live-answer data-writing={!details} className="ai-chat-summary" aria-busy="true"><p>{text}</p></div>:
        !progress&&!details&&<Loader2 className="animate-spin text-emerald-500" size={17}/>}
      {details&&<LiveSection details={details} theme={theme}/>}
    </div>
  </div>;
}
