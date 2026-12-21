'use strict';
const {traceAnomaly,durationLimits,ioWindowMs,ioBurstCount,rssGrowthKiB}=require('./performance-trace-anomaly.mjs');
const {scanAnomalies}=require('./performance-trace-index.cjs');
const {recentLines}=require('./ai-workspace-limits.cjs');
const {createSpoolWriter}=require('./performance-trace-spool.cjs');
const INLINE_BYTES=1536*1024;

const kinds=['drop','io','memory',...Object.keys(durationLimits)];
const fail=code=>{throw Object.assign(Error(code),{code});};
const number=n=>Number.isFinite(n)?n:null;

// Worker only. A model request may be split at any frozen line. Keep each
// observation atomic and repeat the column legend via the entry's timeBasis.
function createAnomalyEvidence({total,startMs,counts,spoolDir},check) {
  if(!Number.isSafeInteger(total)||total<=0||!Number.isFinite(startMs))fail('changed');
  const width=Math.ceil(total/(recentLines-1));
  const lines=[],group=[],seen={};
  let bytes=0,included=0,writer;
  function spill(){
    writer=createSpoolWriter(spoolDir,check);
    for(const line of lines)for(const record of line.split(';'))writer.add(record);
    for(const record of group)writer.add(record);
    group.length=lines.length=0;
  }
  function add(event) {
    const {kind,durationMs,pid,offset}=event;
    if(!kinds.includes(kind)||!Number.isFinite(event.startMs)||!Number.isFinite(durationMs)||
       !Number.isSafeInteger(pid)||!Number.isSafeInteger(offset))fail('changed');
    const reason=traceAnomaly(kind,durationMs,event);
    if(!reason||++included>total)fail('changed');
    seen[kind]=(seen[kind]||0)+1;
    const row=['A'+included,kind,Number((event.startMs-startMs).toFixed(3)),durationMs,pid,offset,reason];
    if(kind==='memory')row.push(number(event.deltaKiB),number(event.count));
    if(kind==='io')row.push(number(event.count));
    const record=row.join(',');
    bytes+=record.length+1;
    if(!writer&&bytes>INLINE_BYTES)spill();
    if(writer)return writer.add(record);
    group.push(record);
    if(group.length===width){lines.push(group.join(';'));group.length=0;}
  }
  function finish(summary) {
    if(included!==total||kinds.some(kind=>(seen[kind]||0)!==(counts[kind]||0)))fail('changed');
    const header={scope:'all-anomalies',anomalyCount:total,included,byKind:seen,eventCount:number(summary.eventCount),
      startMs,endMs:number(summary.endMs),clock:summary.clock==='device-boot'?'device-boot':'unknown',
      alignedToHost:false,offsetUnit:'byte',clipped:!!summary.clipped,unverified:kinds.filter(k=>summary.unverified?.includes(k)),
      thresholds:{durationMs:durationLimits,rssGrowthKiB,ioWindowMs,ioBurstCount}};
    if(!writer){
      if(group.length)lines.push(group.join(';'));
      return [JSON.stringify(header),...lines].join('\n');
    }
    const {lines:ranges,spool}=writer.finish();
    return {text:[JSON.stringify({...header,scope:'perfetto-batches',...spool}),...ranges].join('\n'),spool};
  }
  return {add,finish,close:()=>writer?.close()};
}
async function indexedEvidence(dir,summary,options,check,progress) {
  const evidence=createAnomalyEvidence(options,check);
  try {
    for await(const rows of scanAnomalies(dir)){
      check();
      for(const row of rows)evidence.add(row);
      progress();
    }
    return evidence.finish(summary);
  }finally{evidence.close();}
}
module.exports={createAnomalyEvidence,indexedEvidence};
