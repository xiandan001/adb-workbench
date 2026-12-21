'use strict';
const {parentPort,workerData}=require('node:worker_threads');
const {setLocale,normalizeLocale}=require('./localization.cjs');
const {createTaskHistoryStore}=require('./task-history-store.cjs');
const {qualityTrends}=require('./quality-trends.cjs');
const {createHash}=require('node:crypto');

function buildBinding(record,rules) {
  const ctx=record.comparisonContext;
  if(!ctx?.stationId || record.deviceRuns?.length!==1) return null;
  const run=record.deviceRuns[0],serial=run.comparisonIdentity?.roSerialno;
  if(!ctx.protocolOnly && (!serial || !run.displayBuild || !run.hardware || !run.product)) return null;
  const stable=[record.scriptId,record.scriptHash,record.inputHash,record.stressPolicyHash,ctx.policy,ctx.rules,ctx.asset,
    ctx.stationId,serial,run.product,run.hardware,rules.revision,rules.minRate,rules.minSamples];
  return {taskId:record.id,build:ctx.protocolOnly?ctx.firmware:run.displayBuild,serial,asset:ctx.asset,product:run.product,
    hardware:run.hardware,stationId:ctx.stationId,revision:ctx.revision,startedAt:Date.parse(record.startedAt),
    endedAt:Date.parse(record.endedAt),conditions:createHash('sha256').update(JSON.stringify(stable)).digest('hex')};
}

async function read({locale,directory,root,query,rules}) {
  setLocale(normalizeLocale(locale));
  const history=createTaskHistoryStore(directory);
  const records=history.load(true) || [];
  const bindings=new Map();
  const detail=row=>{
    const record=history.detail(row,true);
    if(record && query.axis==='firmware' && !query.command) bindings.set(record.id,buildBinding(record,rules));
    return record;
  };
  const anchor=detail(records.find(row=>row.id===query.taskId && row.mode==='stress'));
  if(query.scope==='product')return require('./quality-product.cjs').collectProduct({records,detail,root,anchor,rules});
  const report=await qualityTrends({root,records,anchor,rules,detail,...query});
  const trials=[];
  for(const group of report.groups) for(const run of group.runs) {
    const binding=bindings.get(run.taskId);
    if (!binding) continue;
    const verdict=run.decision==='review' ? 'unknown' : run.success && run.failed ? 'intermittent' :
      run.decision==='block' ? 'fail' : 'pass';
    trials.push({...binding,verdict});
  }
  const first=trials.find(row=>row.taskId===anchor.id);
  return {report,trials:first ? [first,...trials.filter(row=>row!==first)] : []};
}
read(workerData).then(report=>parentPort.postMessage(report),()=>parentPort.postMessage(null));
