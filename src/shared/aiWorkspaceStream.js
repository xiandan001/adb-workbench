function nextProgress(previous, { phase, currentBatch, totalBatches, completedBatches }) {
  if (![currentBatch, totalBatches, completedBatches].every(Number.isSafeInteger)
    || currentBatch < 1 || currentBatch > totalBatches
    || completedBatches < currentBatch - 1 || completedBatches > currentBatch) return null;
  if (phase === 'analyzing') {
    if (completedBatches !== currentBatch - 1) return null;
  } else if (phase === 'finalizing' || phase === 'validating') {
    if (completedBatches !== totalBatches) return null;
  } else if (phase !== 'summarizing') return null;
  if (previous && (previous.totalBatches !== totalBatches || currentBatch < previous.currentBatch
    || completedBatches < previous.completedBatches || previous.phase === 'validating'
    || (previous.phase === 'finalizing' && phase !== 'validating')
    || (previous.phase === phase && previous.currentBatch === currentBatch && previous.completedBatches === completedBatches))) return null;
  return { phase, currentBatch, totalBatches, completedBatches };
}

// Keep provisional text and batch progress out of drafts, reports and React's page state.
export function createWorkspaceStream(api,caseId,operation) {
  const id=crypto.randomUUID();
  const listeners=new Set(),progressListeners=new Set();
  let text='',closed=false,progress=null,details=null;
  const matches=packet=>!closed&&packet?.streamId===id&&packet.caseId===caseId&&packet.operation===operation;
  const off=api.onAiWorkspaceStream(packet=>{
    if(!matches(packet)||typeof packet.text!=='string'||packet.text.length>65536)return;
    const data=operation==='analyze'&&packet.details;
    if (data && Number.isSafeInteger(data.receivedChars) && data.receivedChars > (details?.receivedChars || 0)
      && data.receivedChars<=65536 && Array.isArray(data.nextSteps) && data.nextSteps.length<=2
      && data.nextSteps.every(item=>typeof item==='string'&&item.length<=1500)) details=data;
    else if(text===packet.text)return;
    text=packet.text;
    for(const notify of listeners)notify();
  });
  const offProgress=operation==='analyze'?api.onAiWorkspaceProgress?.(packet=>{
    if(!matches(packet))return;
    const next=nextProgress(progress,packet);
    if(!next)return;
    progress=next;
    for(const notify of progressListeners)notify();
  }):null;
  return {
    id,operation,reading:{current:null},read:()=>text,readDetails:()=>details,
    subscribe(notify){listeners.add(notify);return ()=>listeners.delete(notify);},
    readProgress:()=>progress,
    subscribeProgress(notify){progressListeners.add(notify);return ()=>progressListeners.delete(notify);},
    close(){
      if(closed)return;
      closed=true;off?.();offProgress?.();text='';progress=null;details=null;
      listeners.clear();progressListeners.clear();
    }
  };
}
