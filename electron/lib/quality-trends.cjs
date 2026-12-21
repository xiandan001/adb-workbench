'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const { atomicWriteAsync }=require('./ai-workspace-store-async.cjs');
const { metrics }=require('./task-stress-review.cjs');
const { stressDifferences }=require('./task-run-comparison.mjs');
const { tr }=require('./localization.cjs');

const invalid=()=>Error(tr('准入规则无效或已变化，请刷新后重试。'));
const initial={revision:1,minRate:99,minSamples:500};
function valid(rule) {
  return rule && Object.keys(rule).length===3 && Number.isSafeInteger(rule.revision) && rule.revision>=1 &&
    Number.isFinite(rule.minRate) && rule.minRate>=0 && rule.minRate<=100 &&
    Number.isSafeInteger(rule.minSamples) && rule.minSamples>=1 && rule.minSamples<=10000000;
}
function createQualityPolicy(directory) {
  const file=path.join(directory,'task-quality-policy.json');
  let pending=Promise.resolve();
  async function list(){
    try{
      const stat=await fs.lstat(file);
      if(!stat.isFile() || stat.nlink!==1 || stat.size>1024*1024) throw invalid();
      const items=JSON.parse(await fs.readFile(file,'utf8'));
      if (!Array.isArray(items) || !items.length || items.some((rule,i)=>!valid(rule) || rule.revision!==i+1)) throw invalid();
      return items;
    }catch(error){
      if(error.code==='ENOENT') return [{...initial}];
      throw invalid();
    }
  }
  return {
    async read(revision){
      const items=await list();
      if (revision===undefined) return items.at(-1);
      if(!Number.isSafeInteger(revision) || !items[revision-1]) throw invalid();
      return items[revision-1];
    },
    save(rule){
      const update=pending.catch(()=>{}).then(async()=>{
        const items=await list();
        if(!valid(rule) || items.length!==rule.revision) throw invalid();
        const next={...rule,revision:rule.revision+1};
        const body=JSON.stringify([...items,next])+'\n';
        if(Buffer.byteLength(body)>1024*1024) throw invalid();
        await atomicWriteAsync(file,body);
        return next;
      });
      pending=update;
      return update;
    }
  };
}

function decide(point,rules) {
  if(!valid(rules)) throw invalid();
  const enough=point.actual>=rules.minSamples;
  const complete=!point.issues.length && !point.cancelled && !point.uncovered &&
    point.actual>0 && point.actual===point.success+point.failed;
  const rateMet=point.success*100>=rules.minRate*point.actual;
  const decision=point.hardBlock ? 'block' : !complete || !enough ? 'review' : rateMet ? 'pass' : 'block';
  return {decision,checks:{hardBlock:Boolean(point.hardBlock),complete,enough,rateMet:point.actual ? rateMet : null}};
}

const rate=(part,total)=>total ? Math.round(part*10000/total)/100 : null;
const labels=items=>[...new Set(items.filter(Boolean))].sort().join(' / ');
function metadata(record) {
  const ctx=record.comparisonContext || {};
  return {firmware:ctx.firmware || labels(record.deviceRuns.map(run=>run.firmwareBuild)),
    station:ctx.stationId || '',model:labels(record.deviceRuns.map(run=>run.model)),
    date:(record.startedAt || '').slice(0,10)};
}
function emptyGroup() {
  return {planned:0,actual:0,success:0,failed:0,cancelled:0,uncovered:0,timeoutCount:0,latencySamples:0,missingLatency:0,
    histogram:new Map(),issues:[],runs:[],flags:[],firstFailure:null,hardBlock:false};
}
function percentile(group,p) {
  let remaining=Math.ceil(group.latencySamples*p);
  for(const [ms,count] of [...group.histogram].sort((a,b)=>a[0]-b[0])) {
    remaining-=count;
    if(remaining<=0) return ms;
  }
  return null;
}
function observe(group,record,row,command,commands){
  if((row.warnings||[]).some(w=>w.fail && ['crash','anr','hardBlock'].includes(w.type))) group.hardBlock=true;
  for(const tx of row.transactions) if(tx.commandId) commands.add(tx.commandId);
  const txs=command ? row.transactions.filter(tx=>tx.commandId===command) : row.transactions;
  if(command && !txs.length) return;
  group.actual++;
  let timeout=false,failed=false;
  for(const tx of txs) {
    const timedOut=tx.transactionStatus==='timeout' || ['timeout','final-timeout'].includes(tx.status);
    timeout ||= timedOut;
    failed ||= timedOut || tx.caseStatus==='fail' || ['fail','unverified'].includes(tx.status);
    if(tx.role==='action' && !tx.rx && !timedOut) continue;
    if(!tx.rx || timedOut || !Number.isSafeInteger(tx.elapsedMs) || tx.elapsedMs<0) { group.missingLatency++; continue; }
    group.latencySamples++;
    group.histogram.set(tx.elapsedMs,(group.histogram.get(tx.elapsedMs)||0)+1);
  }
  if(timeout) group.timeoutCount++;
  const status=row.status==='cancelled' ? 'cancelled' : command ? (failed ? 'failed':'success') : row.status;
  group[status]++;
  if(status==='failed' && !group.firstFailure) {
    const stepId=command ? txs[0]?.stepId : row.steps.find(step=>step.status==='failed')?.id;
    const tx=txs.find(item=>item.stepId===stepId && item.role!=='action') || txs[0];
    group.firstFailure={taskId:record.id,round:row.index,targetIndex:row.targetIndex,stepId,commandId:tx?.commandId};
  }
}
function append(group,part) {
  for(const field of ['actual','success','failed','cancelled','uncovered','timeoutCount','latencySamples','missingLatency']) group[field]+=part[field];
  group.planned=part.planned===null || group.planned===null ? null : group.planned+part.planned;
  for(const [ms,count] of part.histogram) group.histogram.set(ms,(group.histogram.get(ms)||0)+count);
  group.firstFailure ||= part.firstFailure;
  group.hardBlock ||= part.hardBlock;
  group.runs.push(...part.runs);
}

// Only a validated, homogeneous cohort contributes to the denominator.
// Reading and aggregating runs is sequential to bound memory to one journal.
async function qualityTrends({root,records,anchor,rules,axis='firmware',command='',from='',to='',model='',detail=row=>row}) {
  if(!anchor || !valid(rules) || !['firmware','station','date'].includes(axis)) throw invalid();
  const groups=new Map(),excluded=[],commands=new Set(),base=metadata(anchor);
  const rows=records.filter(row=>row.mode==='stress' && row.scriptId===anchor.scriptId && row.stressSummary)
    .sort((a,b)=>Date.parse(a.startedAt)-Date.parse(b.startedAt));
  for(const row of rows) {
    if (from && row.startedAt?.slice(0,10)<from || to && row.startedAt?.slice(0,10)>to) continue;
    const facts={taskId:row.id,actual:row.stressSummary.totalRounds,success:row.stressSummary.successRounds,
      failed:row.stressSummary.failedRounds,cancelled:row.stressSummary.cancelledRounds || 0};
    try {
      const record=detail(row),info=metadata(record);
      if (model && !info.model.toLowerCase().includes(model.toLowerCase())) continue;
      const issues=stressDifferences(anchor,record,{tr,firmwareOnly:axis!=='station'});
      if(axis==='station' ? !info.station : info.station!==base.station) issues.push(tr('工位不在所选对照范围内'));
      const planned=record.comparisonContext?.planned;
      facts.planned=planned ? planned*record.deviceRuns.length : null;
      facts.uncovered=facts.planned ? Math.max(0,facts.planned-facts.actual) : 0;
      if(issues.length) {excluded.push({...facts,...info,issues});continue;}
      const part=emptyGroup();
      const result=await metrics(root,record,observed=>observe(part,record,observed,command,commands));
      if(result.baselineIssues.length) {excluded.push({...facts,...info,issues:result.baselineIssues});continue;}
      part.hardBlock ||= record.hardBlock===true || record.stressSummary.hardBlock===true;
      part.planned=facts.planned;
      part.uncovered=Math.max(0,(part.planned ?? facts.actual)-part.actual);
      const key=axis==='date' ? info.date+' · '+info.firmware : info[axis];
      if(!groups.has(key)) groups.set(key,{...emptyGroup(),key,firmware:info.firmware,station:info.station});
      part.runs.push({...facts,...info,decision:decide(part,rules).decision,actual:part.actual,success:part.success,failed:part.failed,
        cancelled:part.cancelled,uncovered:part.uncovered,firstFailure:part.firstFailure});
      append(groups.get(key),part);
    }catch {excluded.push({...facts,issues:[tr('逐轮证据不完整')]});}
  }
  let previous=null,firstBreach=null;
  const points=[...groups.values()].map(group=>{
    const decision=decide(group,rules);
    if(group.uncovered) group.flags.push('uncovered');
    if(decision.decision!=='review'){
      if(group.failed && group.success) group.flags.push('intermittent');
      if(previous && axis!=='station') {
        if(group.failed) group.flags.push(previous.failed?'persistent':'new');
        else if(previous.failed) group.flags.push('recovered');
      }
      previous=group;
    } else previous=null;
    if(decision.decision==='block') firstBreach ||= group.firstFailure;
    const {histogram:_histogram,...summary}=group;
    return {...summary,...decision,rate:rate(group.success,group.actual),timeoutRate:rate(group.timeoutCount,group.actual),
      p50:percentile(group,0.5),p95:percentile(group,0.95)};
  });
  return {rules,axis,command,from,to,model,anchorId:anchor.id,scriptName:anchor.scriptName,firstBreach,
    groups:points,excluded,commands:[...commands].sort()};
}

module.exports={qualityTrends,createQualityPolicy,decide};
