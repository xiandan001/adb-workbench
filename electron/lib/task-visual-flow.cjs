'use strict';
const {tr}=require('./localization.cjs');
const checks=new Set(['delay','waitLog','waitText','assertText','perfSnapshot','imageCompare']);
const available=new Set([...checks,'screenshot','tap','longPress','swipe','input','keyevent','launchApp']);
const parallel=new Set(['delay','waitLog','perfSnapshot']);
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=200&&!/[\p{C}]/u.test(value);
const exact=(item,allowed)=>item&&typeof item==='object'&&!Array.isArray(item)&&Object.keys(item).every(k=>allowed.includes(k));
function invalid(index){
  throw Object.assign(Error(tr('请在流程编排中核对条件来源、循环次数和并行范围。')),{code:'TASK_FLOW_INVALID',stepIndex:index});
}

// Acyclic by construction: branches may only inspect a completed earlier
// node. Parallel nodes are independent probes. No strings are evaluated.
function validateFlow(steps,mode) {
  if(!steps.some(step=>step?.flow!=null))return;
  if(mode==='stress')invalid(0);
  const seen=new Set();
  for (const [index,step] of steps.entries()){
    const flow=step?.flow??{};
    if(!validId(step?.id)||seen.has(step.id)||!available.has(step.type)||
      !exact(flow,['when','repeat','until','parallel','onError','subflow']))invalid(index);
    if(flow.when!==undefined){
      const when=flow.when;
      if(!exact(when,['id','test','value'])||!seen.has(when.id)||
        !['success','failed','contains','notContains','elapsed'].includes(when.test)||
        steps[index-1]?.flow?.parallel && steps[index-1].id===when.id)invalid(index);
      if(['contains','notContains'].includes(when.test)&&(!validId(when.value)||!when.value.trim()))invalid(index);
      if(when.test==='elapsed'&&(!Number.isSafeInteger(when.value)||when.value<1||when.value>3600000))invalid(index);
      if(['success','failed'].includes(when.test)&&when.value!==undefined)invalid(index);
    }
    if(flow.repeat!==undefined&&(!checks.has(step.type)||!Number.isInteger(flow.repeat)||flow.repeat<1||flow.repeat>20))invalid(index);
    if(flow.until!==undefined&&(!flow.repeat||!['count','success','failed'].includes(flow.until)))invalid(index);
    if(flow.onError!==undefined&&!['continue','stop'].includes(flow.onError))invalid(index);
    if(flow.parallel!==undefined){
      const next=steps[index+1];
      if(flow.parallel!==true||!parallel.has(step.type)||!parallel.has(next?.type)||next.flow?.parallel||
        next.type===step.type&&step.type!=='delay')invalid(index);
    }
    if(flow.subflow!==undefined){
      const group=flow.subflow;
      if(!exact(group,['name','key','scriptId'])||![group.name,group.key,group.scriptId].every(validId))invalid(index);
    }
    seen.add(step.id);
  }
}

function matches(when,outputs){
  if(!when)return true;
  const previous=outputs.get(when.id);
  if(!previous||!['success','failed'].includes(previous.status))return false;
  switch(when.test){
    case 'success':case 'failed':return previous.status===when.test;
    case 'elapsed':return previous.elapsed>=when.value;
    case 'contains':return previous.output.includes(when.value);
    case 'notContains':return !previous.truncated&&!previous.output.includes(when.value);
    default:return false;
  }
}

function expand(step,count) {
  if(!['waitText','assertText'].includes(step.type))return step;
  const copy={...step};
  for(const field of ['text','textContains','resourceId','contentDesc']){
    if(typeof copy[field]==='string')copy[field]=copy[field].replaceAll('{{index}}',String(count));
  }
  return copy;
}

async function runFlow({task,run,stepRecord,invoke,publish,log,trim,now=Date.now}){
  const {steps,mode}=task.script;
  validateFlow(steps,mode);
  const outputs=new Map();
  const timestamp=()=>new Date(now()).toISOString();
  async function execute(index){
    const step=steps[index],flow=step.flow||{},record=stepRecord(step,index);
    run.steps.push(record);
    if(flow.subflow)record.label=flow.subflow.name+' › '+record.label;
    const start=now();
    record.startedAt=timestamp();
    if(!matches(flow.when,outputs)){
      record.status='skipped';
      record.endedAt=timestamp();
      record.output=tr('条件未命中，已跳过');
      log(record,record.output);
      return true;
    }
    const limit=flow.repeat||1;
    let failed=false;
    record.status='running';
    log(record,tr('运行中'));publish();
    for(let pass=1;pass<=limit&&!task.cancelled;pass++){
      let result;
      try{result=await invoke(expand(step,pass));}
      catch(error){result={ok:false,error:error.message};}
      const raw=String(result.output||result.stdout||'');
      record.output=trim(raw);
      record.error=result.error||'';
      record.artifact=result.artifact||'';
      if(result.imageCompare?.currentPath)record.screenshotArtifact=result.imageCompare.currentPath;
      const accepted=!!result.ok;
      if(limit>1){
        (record.iterations||=[]).push({pass,ok:accepted});
        log(record,pass+'/'+limit+' · '+(accepted?tr('成功'):tr('失败')));
      }
      failed=flow.until==='success'?!accepted:failed||!accepted;
      outputs.set(step.id,{output:record.output,truncated:record.output!==raw});
      if(accepted&&flow.until==='success'||!accepted&&flow.until==='failed'||task.protocolStopReason||
        !accepted&&step.critical)break;
      if(pass<limit)publish();
    }
    record.endedAt=timestamp();
    record.status=task.cancelled?'cancelled':failed?'failed':'success';
    outputs.set(step.id,{...outputs.get(step.id),status:record.status,elapsed:now()-start});
    if(record.status==='success')task.completedSteps++;
    else if(failed)task.failedSteps++;
    log(record,task.cancelled?tr('已取消'):failed?record.error||tr('失败'):tr('成功'));
    const proceed=flow.onError?flow.onError==='continue':task.continueOnError||step.continueOnError;
    return !task.cancelled&&!task.protocolStopReason&&(!failed||proceed&&!step.critical);
  }
  for(let i=0;i<steps.length&&!task.cancelled;i++){
    const ok=steps[i].flow?.parallel?await Promise.all([execute(i),execute(++i)]):[await execute(i)];
    publish();
    if(!ok.every(Boolean))break;
  }
}
module.exports={validateFlow,runFlow,matches,expand};
