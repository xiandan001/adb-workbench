import {createWorkspaceStream} from './aiWorkspaceStream.js';
import {traceEvidenceText} from './traceAssistantEvidence.js';

export function prepareTraceQuestion(question,evidence,analysis){
  const text=traceEvidenceText(evidence,analysis);
  const count=evidence.groups.reduce((sum,group)=>sum+group.rows.length,0);
  return {question:question.trim(),evidence,text,count};
}

// Called only from the explicit preview/send button. A follow-up reuses the
// authorized workspace turn, not unverified streaming text or the raw trace.
export async function askTrace(api,{caseId,preview,prior,signal,onStream}){
  signal.throwIfAborted();
  if(!preview.count||!preview.question)throw Error('EMPTY');
  const stream=createWorkspaceStream(api,caseId,'analyze');
  const stop=()=>{
    stream.close();
    void api.aiWorkspaceCancel({caseId}).catch(()=>{});
  };
  signal.addEventListener('abort',stop,{once:true});
  try{
    onStream(stream);
    const contextRef=prior?.caseId===caseId?{caseId,turnId:prior.id}:undefined;
    const collected=await api.aiWorkspaceCollect({caseId,mode:'analysis',question:preview.question,
      ...(contextRef&&{contextRef}),...(!contextRef||prior.preview.text!==preview.text?{text:preview.text}:{})});
    signal.throwIfAborted();
    if(collected?.cancelled)return;
    if(!collected?.ok||!collected.preview?.id)throw Error(collected?.error||'AI');
    const result=await api.aiWorkspaceAnalyze({caseId,previewId:collected.preview.id,streamId:stream.id,consent:true});
    signal.throwIfAborted();
    if(result?.cancelled)return;
    if(!result?.ok||!result.turn?.result)throw Error(result?.error||'AI');
    return {caseId,id:result.turn.id,preview,result:result.turn.result,historyId:result.recentItem?.id};
  }finally{
    signal.removeEventListener('abort',stop);
    stream.close();
  }
}
