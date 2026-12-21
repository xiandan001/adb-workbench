'use strict';
const {tr}=require('./localization.cjs');
const {inferBatches}=require('./ai-perfetto-batches.cjs');
const {materialDir}=require('./ai-material-freeze.cjs');
const {verifyTextSpool,readTextParts}=require('./ai-material-spool.cjs');
const unavailable=()=>Object.assign(Error(tr('本次材料已不在可恢复范围内，请重新选择材料或采集。')),{code:'AI_MATERIAL_UNAVAILABLE',safe:true});

const {materialInfo}=require('./ai-material-manifest.cjs');
function materialPlan(entries) {
  if(!entries.some(e=>e.provenance?.origin==='workspace-batches'))return;
  const value={bytes:0,parts:0,lines:0};
  for(const entry of entries){
    const info=materialInfo(entry);
    value.bytes+=info?.bytes??Buffer.byteLength(entry.text);
    value.parts+=info?.parts??Number(Boolean(entry.text||entry.unavailable));
    value.lines+=info?.lines??entry.lineCount;
  }
  return value;
}

async function* requests({payload,check,signal,plan}) {
  // Validate every selected source before the first batch can be approved.
  // The reader also checks the hash chain again as each part is consumed.
  const sources=payload.evidence.map(entry=>({entry,info:materialInfo(entry)}));
  try {
    for(const {entry,info} of sources){
      check();
      if(info)await verifyTextSpool(materialDir(entry.provenance.binding),info,{signal});
    }
    for(const {entry,info} of sources){
      if(!info){
        if(entry.text||entry.unavailable)yield (await plan('map',{...payload,evidence:[entry]})).requests;
        continue;
      }
      for await(const part of readTextParts(materialDir(entry.provenance.binding),info,{signal})){
        check();
        const fragment={...entry,text:part.text,lineCount:info.lines,retainedLineCount:part.end-part.start+1,
          chunkRange:{startLine:part.start,endLine:part.end,totalFrozenLines:info.lines,
            originalStart:part.originalStart,originalEnd:part.originalEnd,
            continuedBefore:part.continuedBefore,continuedAfter:part.continuedAfter}};
        // Binding is a local capability. Only the frozen text, not a handle
        // or the on-disk manifest, belongs in a request.
        delete fragment.provenance;
        const prepared=await plan('map',{...payload,evidence:[fragment]});
        yield prepared.requests;
      }
    }
  }catch(error){
    check();
    if(error.code==='changed'||error.code==='cancelled')throw unavailable();
    throw error;
  }
}
function inferMaterials(options) {
  return inferBatches(options,requests(options));
}
async function materialPart(entry,{line,part},signal) {
  const info=materialInfo(entry);
  if(!info||!((part===undefined&&Number.isSafeInteger(line)&&line>=1&&line<=info.lines)||
    (line===undefined&&Number.isSafeInteger(part)&&part>=0&&part<info.parts)))throw unavailable();
  try {
    for await(const block of readTextParts(materialDir(entry.provenance.binding),info,{signal})){
      if(part===block.index||(line>=block.start&&line<=block.end))return {part:block,parts:info.parts,lines:info.lines};
    }
  } catch {throw unavailable();}
  throw unavailable();
}
// Refilter the already redacted snapshot, never the range directory or a
// newly read device. Join continuation fragments without adding line breaks.
async function* snapshotLines(entry,signal) {
  const info=materialInfo(entry);
  for await(const part of readTextParts(materialDir(entry.provenance.binding),info,{signal})){
    if(part.index&&!part.continuedBefore)yield '\n';
    yield part.continuedBefore?part.text.slice(('[L'+part.start+'] ').length):part.text.replace(/^\[L\d+\] /gm,'');
  }
}
async function refilterMaterial(entry,selection,now,processor,signal) {
  const {freezeMaterials}=require('./ai-material-freeze.cjs');
  const [next]=(await freezeMaterials([{kind:entry.source,label:entry.label,target:entry.target,
    capturedAt:entry.capturedAt,timeBasis:entry.timeBasis,platform:entry.platform,truncated:entry.truncated,
    textChunks:()=>snapshotLines(entry,signal)}],selection,now,{processor,signal})).entries;
  return {...next,evidenceKind:entry.evidenceKind,targetKey:entry.targetKey};
}
module.exports={materialPlan,materialInfo,inferMaterials,materialPart,refilterMaterial};
