'use strict';
const {tr}=require('./localization.cjs');
const {traceManifest}=require('./performance-trace-manifest.cjs');
const {materialParts}=require('./performance-trace-material.cjs');

const BATCH=8;
const GROUP=32;
const fail=()=>Object.assign(new Error(tr('Perfetto 全量材料已变化或不可用，请从跟踪记录重新带入。')),{code:'AI_MATERIAL_UNAVAILABLE',safe:true});
const incomplete=()=>Object.assign(new Error(tr('分批分析未全部完成，没有生成完整结论。')),{code:'AI_CONTEXT_INCOMPLETE',safe:true});
function perfettoPlan(entries) {
  if(!entries.some(e=>e.provenance?.origin==='perfetto-batches'))return;
  if(entries.length!==1)throw Object.assign(new Error(tr('请单独分析一份 Perfetto 全量材料，其他材料已保留。')),{code:'AI_CONTEXT',safe:true});
  const spool=traceManifest(entries[0]);
  if(!spool)throw fail();
  return spool;
}

// Compact only adjacent ranges of the same source. A group can straddle two
// sources, and citations across a gap must never become valid on reduction.
function coverage(items) {
  const ranges=[];
  for(const {mapping} of items)for(const range of mapping){
    const last=ranges.at(-1);
    if(last?.evidenceId===range.evidenceId&&range.lineStart>=last.lineStart&&range.lineStart<=last.lineEnd+1)
      last.lineEnd=Math.max(last.lineEnd,range.lineEnd);
    else ranges.push({...range});
  }
  return ranges;
}

async function inferBatches({payload,plan,send,check,progress},requests) {
  const levels=[];
  let parts=0,completed=0;
  async function reduce(items,final){
    if(items.length>1)progress(final?'finalizing':'summarizing',Math.ceil(parts/BATCH),completed);
    while(items.length>1){
      check();
      const prepared=await plan('reduce',{question:payload.question,partialResults:items});
      const requests=prepared.requests;
      if(!requests.length||requests.length>=items.length)throw incomplete();
      if(requests.length===1)requests[0].mapping=coverage(items);
      const merged=[];
      for(let i=0;i<requests.length;i+=BATCH){
        const answers=await send(requests.slice(i,i+BATCH),final&&requests.length===1);
        for(const item of answers)merged.push({...item,mapping:coverage([item])});
      }
      items=merged;
    }
    return items[0];
  }
  // Bounded fan-in: finish a group before accepting more records. Each
  // level retains at most GROUP validated results regardless of input size.
  async function push(answer,level=0){
    const group=levels[level]??=[];
    // Delay folding until the next result so an exactly full last group
    // still uses the final (streaming) reduction.
    if(group.length===GROUP)await push(await reduce(group.splice(0),false),level+1);
    group.push(answer);
  }
  const pending=[];
  async function flush(endOfBatch){
    const current=Math.ceil(parts/BATCH);
    progress('analyzing',current,completed);
    const result=await send(pending.splice(0),false);
    if(endOfBatch)completed=current;
    for(const answer of result)await push(answer);
  }
  // A source part can require several model requests. Bound the wire batch
  // independently; progress counts the original groups of eight parts.
  for await(const group of requests){
    check();
    parts++;
    for(const request of group){
      if(pending.length===BATCH)await flush(false);
      pending.push(request);
    }
    if(parts%BATCH===0)await flush(true);
  }
  if(pending.length)await flush(true);
  const combined=await reduce(levels.reverse().flat(),true);
  if(!combined)throw incomplete();
  return combined.result;
}
async function* traceRequests({spool,payload,signal,plan,check}) {
  const entry=payload.evidence[0];
  const lines=entry.text.split('\n');
  let next=1,parts=0;
  try {
    for await(const part of materialParts(entry,spool,signal)){
      check();
      const line=2+Math.floor(part.index/spool.span);
      if(part.index!==parts||part.start!==next||!lines[line-1]?.startsWith('[L'+line+'] '))throw fail();
      const fragment={id:entry.id,label:entry.label,source:entry.source,capturedAt:entry.capturedAt,
        timeBasis:entry.timeBasis,numbered:true,truncated:entry.truncated,
        chunkRange:{startLine:line,endLine:line,totalFrozenLines:entry.lineCount},
        text:'[L'+line+'] '+part.text};
      const body={question:payload.question,context:payload.context,evidence:[fragment],
        perfetto:{scope:'all-anomalies',total:spool.total,part:parts+1,parts:spool.parts,first:next,last:part.end}};
      const prepared=await plan('map',body);
      if(prepared.requests.length!==1)throw incomplete();
      yield prepared.requests;
      parts++;
      next=part.end+1;
    }
  } catch(error) {
    check();
    if(error.code==='changed'||error.code==='cancelled')throw fail();
    throw error;
  }
  if(next!==spool.total+1||parts!==spool.parts)throw incomplete();
}
const inferPerfetto=options=>inferBatches(options,traceRequests(options));
module.exports={inferPerfetto,inferBatches,perfettoPlan,BATCH};
